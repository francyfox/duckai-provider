import { describe, expect, test } from "bun:test";
import { type AppOptions, createApp } from "./app";
import type { ChatParams, DuckModel } from "./core";

const model = (id: string, provider: string, extra: Partial<DuckModel> = {}): DuckModel => ({
	id,
	name: id,
	provider,
	free: true,
	image: true,
	efforts: ["none", "low"],
	...extra,
});

const MODELS = [
	model("gpt-6-luna", "openai"),
	model("gpt-5.4-mini", "openai"),
	model("claude-haiku-5-5", "anthropic"),
	model("tinfoil/gpt-oss-120b", "tinfoil", { efforts: ["low"] }),
	model("gpt-locked", "openai", { free: false }),
];

function setup(options: AppOptions = {}) {
	const calls: ChatParams[] = [];
	const app = createApp({
		tokens: ["secret"],
		listModels: async () => [...MODELS],
		chat: async (params) => {
			calls.push(params);
			params.onDelta?.("po");
			params.onDelta?.("ng");
			return "pong";
		},
		...options,
	});

	const call = (path: string, body?: unknown, token: string | null = "secret") =>
		app.fetch(
			new Request(`http://test${path}`, {
				method: body === undefined ? "GET" : "POST",
				headers: {
					"content-type": "application/json",
					...(token && { authorization: `Bearer ${token}` }),
				},
				body: typeof body === "string" ? body : JSON.stringify(body),
			}),
		);

	const ask = (extra: object = {}) =>
		call("/v1/chat/completions", { messages: [{ role: "user", content: "ping" }], ...extra });

	return { app, call, ask, calls };
}

describe("auth", () => {
	test("rejects a missing or wrong token on every /v1 route", async () => {
		const { call } = setup();
		for (const token of [null, "wrong"]) {
			expect((await call("/v1/models", undefined, token)).status).toBe(401);
			expect((await call("/v1/chat/completions", "{broken", token)).status).toBe(401);
		}
	});

	test("fails closed when no token is configured", async () => {
		const { call } = setup({ tokens: [] });
		expect((await call("/v1/models")).status).toBe(503);
	});

	test("leaves health check and preflight public", async () => {
		const { app, call } = setup();
		expect((await call("/", undefined, null)).status).toBe(200);
		const preflight = new Request("http://test/v1/chat/completions", { method: "OPTIONS" });
		expect((await app.fetch(preflight)).status).toBe(204);
	});
});

describe("models", () => {
	test("lists free models only", async () => {
		const { call } = setup();
		const { data } = await (await call("/v1/models")).json();
		expect(data.map((item: { id: string }) => item.id)).not.toContain("gpt-locked");
		expect(data).toHaveLength(4);
	});

	test("returns a model whose id has a slash", async () => {
		const { call } = setup();
		expect((await call("/v1/models/tinfoil/gpt-oss-120b")).status).toBe(200);
	});

	test.each([
		[undefined, "gpt-5.4-mini"],
		["claude-haiku-5-5", "claude-haiku-5-5"],
		["gpt-4o-mini", "gpt-5.4-mini"],
		["tinfoil/gpt-oss-120b", "tinfoil/gpt-oss-120b"],
	])("model %p resolves to %p", async (requested, used) => {
		const { ask, calls } = setup();
		const body = await (await ask({ model: requested })).json();
		expect(body.model).toBe(used);
		expect(calls[0]?.model).toBe(used);
	});

	test("unknown model is a 404", async () => {
		const { ask } = setup();
		expect((await ask({ model: "llama-9" })).status).toBe(404);
	});

	test("falls back when duck.ai restricts a model", async () => {
		const { ask } = setup({
			chat: async ({ model }) => {
				if (model === "gpt-5.4-mini") throw new Error("ERR_MODEL_RESTRICTED");
				return "ok";
			},
		});
		expect((await (await ask()).json()).model).toBe("gpt-6-luna");
	});
});

describe("chat", () => {
	test("moves the system prompt into the first user turn", async () => {
		const { call, calls } = setup();
		await call("/v1/chat/completions", {
			messages: [
				{ role: "system", content: "be brief" },
				{ role: "user", content: "hi" },
			],
		});
		expect(calls[0]?.messages).toEqual([{ role: "user", content: "be brief\n\nhi" }]);
	});

	test("streams OpenAI chunks", async () => {
		const { ask } = setup();
		const response = await ask({ stream: true });
		expect(response.headers.get("content-type")).toStartWith("text/event-stream");

		const events = (await response.text()).trim().split("\n\n");
		expect(events.at(-1)).toBe("data: [DONE]");
		const chunks = events.slice(0, -1).map((event) => JSON.parse(event.slice(6)));
		expect(chunks.map((chunk) => chunk.choices[0].delta.content ?? "").join("")).toBe("pong");
		expect(chunks.at(-1).choices[0].finish_reason).toBe("stop");
	});

	test("reports an oversized input as such, not as a rate limit", async () => {
		const { ask } = setup({
			chat: async () => {
				throw Object.assign(new Error("HTTP 429 ERR_INPUT_LIMIT"), { status: 429 });
			},
		});
		const response = await ask();
		expect(response.status).toBe(400);
		expect((await response.json()).error.code).toBe("context_length_exceeded");
	});

	test.each([false, true])("keeps the 429 status (stream: %p)", async (stream) => {
		const { ask } = setup({
			chat: async () => {
				throw Object.assign(new Error("HTTP 429"), { status: 429, retryAfter: 30 });
			},
		});
		const response = await ask({ stream });
		expect(response.status).toBe(429);
		expect(response.headers.get("retry-after")).toBe("30");
	});

	test.each([
		["{broken"],
		[{ messages: [] }],
		[{ messages: [{ role: "function", content: "x" }] }],
		[
			{
				messages: [
					{ role: "user", content: [{ type: "image_url", image_url: { url: "http://x/a.png" } }] },
				],
			},
		],
	])("rejects bad input %p", async (body) => {
		const { call } = setup();
		expect((await call("/v1/chat/completions", body)).status).toBe(400);
	});
});
