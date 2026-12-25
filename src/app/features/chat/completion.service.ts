import { ApiError, type ChatParams, type DuckModel, errorResponse, upstreamError } from "#app/core";
import { resolveEffort } from "#app/features/models";
import { parseToolCalls, safeLength } from "./tools.mapper";

export type ChatFn = (params: ChatParams) => Promise<string>;

export interface CompletionRequest {
	chat: ChatFn;
	/** Models to try, in order; the next one is used when duck.ai rejects a model. */
	candidates: DuckModel[];
	effort: string | null | undefined;
	params: Omit<ChatParams, "model" | "effort" | "onDelta">;
	/** Functions the answer may call; unset when the request has no tools. */
	toolNames?: Set<string>;
}

const RESTRICTED = /ERR_MODEL_(RESTRICTED|UNAVAILABLE)/;

async function run(
	{ chat, candidates, effort, params }: CompletionRequest,
	onDelta?: (delta: string, model: string) => void,
) {
	let failure: unknown = new ApiError(502, "no model available", "api_error");

	for (const model of candidates) {
		try {
			const result = await chat({
				...params,
				model: model.id,
				effort: resolveEffort(effort, model),
				onDelta: onDelta && ((delta) => onDelta(delta, model.id)),
			});
			return { model: model.id, text: result };
		} catch (error) {
			if (!RESTRICTED.test((error as Error).message)) throw error;
			failure = error;
		}
	}
	throw failure;
}

const header = (id: string, object: string) => ({
	id,
	object,
	created: Math.floor(Date.now() / 1000),
});

// duck.ai reports no token counts, so this is an estimate.
const usage = (prompt: unknown, completion: string) => {
	const prompt_tokens = Math.ceil(JSON.stringify(prompt).length / 4);
	const completion_tokens = Math.ceil(completion.length / 4);
	return { prompt_tokens, completion_tokens, total_tokens: prompt_tokens + completion_tokens };
};

export async function complete(request: CompletionRequest) {
	const id = `chatcmpl-${crypto.randomUUID()}`;
	try {
		const { model, text } = await run(request);
		const { toolNames } = request;
		const { content, calls } = toolNames
			? parseToolCalls(text, toolNames)
			: { content: text, calls: [] };
		const message = calls.length
			? { role: "assistant", content: content || null, tool_calls: calls }
			: { role: "assistant", content: text };
		return Response.json(
			{
				...header(id, "chat.completion"),
				model,
				choices: [{ index: 0, message, finish_reason: calls.length ? "tool_calls" : "stop" }],
				usage: usage(request.params.messages, text),
			},
			{ headers: { "access-control-allow-origin": "*" } },
		);
	} catch (error) {
		return errorResponse(upstreamError(error));
	}
}

/**
 * SSE in the OpenAI chunk format. The response is returned only after the first
 * delta, so earlier failures keep their real HTTP status.
 */
export function completeStream(
	request: CompletionRequest,
	clientSignal: AbortSignal,
	includeUsage: boolean,
): Promise<Response> {
	const id = `chatcmpl-${crypto.randomUUID()}`;
	const encoder = new TextEncoder();
	const upstream = new AbortController();
	clientSignal.addEventListener("abort", () => upstream.abort(), { once: true });

	const { promise: response, resolve } = Promise.withResolvers<Response>();
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	const body = new ReadableStream<Uint8Array>({
		start(value) {
			controller = value;
		},
		cancel() {
			upstream.abort();
		},
	});

	let model = request.candidates[0]?.id ?? "";
	let started = false;

	// After the client disconnects the stream is closed and writes would throw.
	const write = (data: string) => {
		if (!upstream.signal.aborted) controller.enqueue(encoder.encode(`data: ${data}\n\n`));
	};
	const send = (payload: object) =>
		write(JSON.stringify({ ...header(id, "chat.completion.chunk"), model, ...payload }));
	const choice = (delta: object, finish_reason: string | null = null) =>
		send({ choices: [{ index: 0, delta, finish_reason }] });
	const start = () => {
		if (started) return;
		started = true;
		choice({ role: "assistant", content: "" });
		resolve(
			new Response(body, {
				headers: {
					"content-type": "text/event-stream; charset=utf-8",
					"cache-control": "no-cache, no-transform",
					"access-control-allow-origin": "*",
				},
			}),
		);
	};
	const finish = () => {
		write("[DONE]");
		if (!upstream.signal.aborted) controller.close();
	};

	// With tools, text is held back from the point where a call block may begin.
	const { toolNames } = request;
	let received = "";
	let sent = 0;
	const stream = (end: number) => {
		if (end <= sent) return;
		start();
		choice({ content: received.slice(sent, end) });
		sent = end;
	};

	const params = { ...request.params, signal: upstream.signal };
	run({ ...request, params }, (delta, used) => {
		model = used;
		received += delta;
		stream(toolNames ? safeLength(received) : received.length);
	})
		.then((result) => {
			model = result.model;
			const calls = toolNames ? parseToolCalls(result.text, toolNames).calls : [];
			received = result.text;
			if (calls.length === 0) stream(received.length);
			start();
			if (calls.length > 0) {
				choice({ tool_calls: calls.map((call, index) => ({ index, ...call })) });
			}
			choice({}, calls.length > 0 ? "tool_calls" : "stop");
			if (includeUsage) send({ choices: [], usage: usage(params.messages, result.text) });
			finish();
		})
		.catch((error) => {
			const failure = upstreamError(error);
			if (!started) return resolve(errorResponse(failure));
			const { message, type, code } = failure;
			write(JSON.stringify({ error: { message, type, code } }));
			finish();
		});

	return response;
}
