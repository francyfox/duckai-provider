import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { createCache } from "./cache";
import { solveChallenge } from "./challenge";
import { BASE_HEADERS, FALLBACK_STACK, ORIGIN } from "./duckai.constants";
import { DuckError, parseRetryAfter } from "./duckai.error";
import type { ChatParams, DuckImage, DuckModel } from "./duckai.model";
import { type FrontendMeta, loadFrontendMeta } from "./frontend-meta.service";
import { http2Transport, type Transport, type TransportResponse } from "./transport.service";

const TOKEN_TTL_MS = 9 * 60 * 1000;
const META_TTL_MS = 25 * 60 * 1000;
const KEY_TTL_MS = 10 * 60 * 1000;
const MAX_RETRIES = 3;

/** Statuses that another attempt cannot fix. A 429 is an IP limit: retrying extends it. */
const FATAL = new Set([401, 403, 404, 429, 451]);

export interface DuckClientOptions {
	request?: Transport;
	delay?: (ms: number) => Promise<unknown>;
}

/** Mimics the event log a real duck.ai session records. */
function frontendSignals(): string {
	const between = (min: number, span: number) => min + Math.floor(Math.random() * span);
	const impression = between(50, 100);
	const action = impression + between(5000, 25_000);
	const finish = action + between(1000, 9000);
	const startChat = finish + between(10, 90);
	const end = startChat + between(0, 10);

	return Buffer.from(
		JSON.stringify({
			start: Date.now() - end,
			events: [
				{ name: "onboarding_impression", delta: impression },
				{ name: "action", delta: action, trusted: true },
				{ name: "onboarding_finish", delta: finish },
				{ name: "startNewChat_free", delta: startChat },
			],
			end,
		}),
	).toString("base64");
}

/** The public key duck.ai asks for to keep a "durable" stream. */
const publicKey = createCache(KEY_TTL_MS, async () => {
	const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
	const { kty, e, n } = publicKey.export({ format: "jwk" });
	return { kty, alg: "RSA-OAEP-256", e, n, use: "enc", ext: true, key_ops: ["encrypt"] };
});

async function readAnswer(
	body: AsyncIterable<string>,
	{ onDelta, onImage }: Pick<ChatParams, "onDelta" | "onImage">,
) {
	let answer = "";
	let image: (DuckImage & { final: boolean }) | undefined;
	let buffer = "";

	const consume = (line: string) => {
		if (!line.startsWith("data:")) return;
		const data = line.slice(5).trim();
		if (!data || data === "[DONE]") return;

		let event: {
			action?: string;
			error?: string | { message?: string };
			type?: string;
			status?: number;
			message?: unknown;
			name?: string;
			data?: { type?: string; status?: string; b64Image?: string; format?: string };
		};
		try {
			event = JSON.parse(data);
		} catch {
			return;
		}

		if (event.action === "error" || event.error) {
			const detail = typeof event.error === "string" ? event.error : event.error?.message;
			throw new DuckError(`duck.ai stream error: ${detail ?? event.type ?? data}`, event.status);
		}
		// A draft may precede the picture; keep it in case no final one arrives.
		if (event.name === "generate-image" && event.data?.b64Image) {
			const { b64Image, format = "jpeg", status, type } = event.data;
			const final = status === "success";
			if (final || (type === "image-partial" && !image?.final)) {
				image = { data: b64Image, format, final };
			}
		}
		if (typeof event.message === "string" && event.message) {
			answer += event.message;
			onDelta?.(event.message);
		}
	};

	for await (const chunk of body) {
		const lines = (buffer + chunk).split("\n");
		buffer = lines.pop() ?? "";
		lines.forEach(consume);
	}
	consume(buffer);
	if (image) onImage?.({ data: image.data, format: image.format });
	return answer;
}

async function errorDetail(response: TransportResponse): Promise<string> {
	const text = await response.text().catch(() => "");
	try {
		const { error, type, message } = JSON.parse(text);
		const detail = typeof error === "string" ? error : (error?.message ?? type ?? message);
		if (detail) return String(detail).slice(0, 180);
	} catch {
		// Not JSON.
	}
	return text.slice(0, 180);
}

export function createDuckClient({
	request = http2Transport,
	delay = sleep,
}: DuckClientOptions = {}) {
	const meta = createCache(META_TTL_MS, () => loadFrontendMeta(request));

	const token = createCache(TOKEN_TTL_MS, async (stack: string) => {
		const headers = { ...BASE_HEADERS, accept: "*/*", "x-vqd-accept": "1" };
		const response = await request(`${ORIGIN}/duckchat/v1/status`, { headers });
		const challenge = response.header("x-vqd-hash-1");
		if (!challenge) {
			throw new DuckError(
				`status: no x-vqd-hash-1 header (HTTP ${response.status})`,
				response.status,
				parseRetryAfter(response.header("retry-after")),
			);
		}
		const solved = await solveChallenge(challenge, { stack });
		// A fallback token means the browser mock lags behind the challenge.
		console.log(`[duckai] challenge solved, fallback=${solved.fallback}`);
		return solved.token;
	});

	async function frontendMeta(): Promise<FrontendMeta | undefined> {
		try {
			return await meta.get();
		} catch (error) {
			const stale = meta.stale();
			if (stale) return stale;
			const { status } = error as DuckError;
			if (status === 429 || status === 451) throw error;
			return undefined;
		}
	}

	async function getModels(): Promise<DuckModel[]> {
		const headers = { ...BASE_HEADERS, accept: "application/json" };
		const response = await request(`${ORIGIN}/duckchat/v1/models`, { headers });
		if (response.status !== 200) {
			throw new DuckError(`models: HTTP ${response.status}`, response.status);
		}

		const { models = [] } = JSON.parse(await response.text());
		return models.map((model: Record<string, unknown>) => ({
			id: model.id,
			name: model.name || model.id,
			provider: model.provider,
			free: model.entityHasAccess === true,
			image: model.supportsImageUpload === true,
			efforts: model.supportedReasoningEffort ?? [],
		}));
	}

	async function chat(params: ChatParams): Promise<string> {
		const { model, signal, onDelta, onImage, effort = "none", webSearch = false } = params;
		const body = {
			model,
			metadata: {
				toolChoice: {
					GenerateImage: !!onImage,
					WebSearch: webSearch,
					NewsSearch: false,
					VideosSearch: false,
					LocalSearch: false,
					WeatherForecast: false,
				},
			},
			messages: params.messages.map(({ role, content }) => ({
				role,
				content:
					role === "user" && typeof content === "string"
						? [{ type: "text", text: content }]
						: content,
			})),
			canUseTools: true,
			reasoningEffort: effort,
			canUseApproxLocation: null,
			canDelegateImageGeneration: onImage ? true : null,
			replySuggestionsVersion: 1,
			canShowGreeting: false,
			durableStream: {
				messageId: randomUUID(),
				conversationId: randomUUID(),
				publicKey: await publicKey.get(),
			},
		};

		let historyDropped = false;
		let failure: unknown = new DuckError("duck.ai chat failed");

		for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
			signal?.throwIfAborted();
			const frontend = await frontendMeta();

			let vqd: string;
			try {
				vqd = await token.get(frontend?.stack ?? FALLBACK_STACK);
			} catch (error) {
				if (FATAL.has((error as DuckError).status ?? 0)) throw error;
				failure = error;
				if (attempt <= MAX_RETRIES) await delay(700 * attempt);
				continue;
			}
			signal?.throwIfAborted();

			const headers: Record<string, string> = {
				...BASE_HEADERS,
				accept: "text/event-stream",
				priority: "u=1, i",
				"x-ddg-journey-id": randomBytes(16).toString("hex"),
				"x-fe-signals": frontendSignals(),
				"x-vqd-hash-1": vqd,
				// Without these duck.ai answers 418 even to a solved challenge.
				"x-duckai-response-id": randomUUID(),
				"x-duckai-continuation": "resubmit-context",
				"x-duckai-tool-approval": "web-search",
				"x-duckai-consent-purposes": "user-location,image-generation,web-search",
			};
			if (frontend) headers["x-fe-version"] = frontend.version;

			let response: TransportResponse;
			try {
				response = await request(`${ORIGIN}/duckchat/v1/chat`, {
					method: "POST",
					headers,
					body: JSON.stringify(body),
					signal,
				});
			} catch (error) {
				signal?.throwIfAborted();
				failure = error;
				token.reset();
				continue;
			}

			const { status } = response;
			if (status === 200) {
				const answer = await readAnswer(response.body, { onDelta, onImage });
				signal?.throwIfAborted();
				return answer;
			}

			const detail = await errorDetail(response);
			if (status === 418 || status === 429) {
				const retryAfter = parseRetryAfter(response.header("retry-after"));
				failure = new DuckError(`HTTP ${status} ${detail}`, status, retryAfter);
				if (status === 429) throw failure;
				token.reset();
				if (attempt <= MAX_RETRIES) await delay(500 * attempt);
				continue;
			}

			failure = new DuckError(`duck.ai chat HTTP ${status}: ${detail}`, status);
			if (status !== 400) throw failure;
			// A 400 is often an unsupported effort or a history duck.ai dislikes.
			if (body.reasoningEffort === "medium") body.reasoningEffort = "low";
			else if (body.reasoningEffort === "low") body.reasoningEffort = "none";
			else if (!historyDropped && !params.keepHistory && body.messages.length > 1) {
				historyDropped = true;
				body.messages = body.messages.filter(({ role }) => role === "user").slice(-1);
			} else throw failure;
		}
		throw failure;
	}

	return { chat, getModels };
}

export const { chat, getModels } = createDuckClient();
