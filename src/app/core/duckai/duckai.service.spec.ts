import { describe, expect, test } from "bun:test";
import { createDuckClient } from "./duckai.service";
import { stackFromBundle } from "./frontend-meta.service";
import type { Transport, TransportResponse } from "./transport.service";

const reply = (
	status: number,
	chunks: string[] = [],
	headers: Record<string, string> = {},
): TransportResponse => ({
	status,
	header: (name) => headers[name],
	text: async () => chunks.join(""),
	body: (async function* () {
		yield* chunks;
	})(),
});

const CHALLENGE = Buffer.from("({client_hashes: ['a'], meta: {}})").toString("base64");

/** A duck.ai whose chat endpoint answers with the given replies in turn. */
function setup(...replies: TransportResponse[]) {
	const sent: { reasoningEffort?: string; messages?: unknown[] }[] = [];
	let solved = 0;
	const request: Transport = async (url, { body }) => {
		if (url.endsWith("/chat")) {
			sent.push(JSON.parse(body ?? "{}"));
			return replies.shift() ?? reply(500);
		}
		if (url.endsWith("/status")) {
			solved++;
			return reply(200, [], { "x-vqd-hash-1": CHALLENGE });
		}
		return reply(200, ['<html data-version-tag="t" data-version-sha="s">']);
	};
	const client = createDuckClient({ request, delay: async () => {} });
	return { client, sent, solved: () => solved };
}

const ask = { model: "m", messages: [{ role: "user" as const, content: "hi" }] };
const answer = reply.bind(null, 200, ['data: {"message":"po"}\n\nda', 'ta: {"message":"ng"}\n\n']);

describe("chat", () => {
	test("joins an answer split across chunks", async () => {
		const deltas: string[] = [];
		const { client } = setup(answer());
		const text = await client.chat({ ...ask, onDelta: (delta) => deltas.push(delta) });
		expect(text).toBe("pong");
		expect(deltas).toEqual(["po", "ng"]);
	});

	test("reuses the solved token", async () => {
		const { client, solved } = setup(answer(), answer());
		await client.chat(ask);
		await client.chat(ask);
		expect(solved()).toBe(1);
	});

	test("solves a new challenge after 418", async () => {
		const { client, solved } = setup(reply(418), answer());
		expect(await client.chat(ask)).toBe("pong");
		expect(solved()).toBe(2);
	});

	test("does not retry 429", async () => {
		const { client, sent } = setup(reply(429, [], { "retry-after": "30" }), answer());
		await expect(client.chat(ask)).rejects.toMatchObject({ status: 429, retryAfter: 30 });
		expect(sent).toHaveLength(1);
	});

	test("lowers the effort, then drops the history on 400", async () => {
		const { client, sent } = setup(reply(400), reply(400), reply(400), answer());
		const messages = [
			{ role: "user" as const, content: "first" },
			{ role: "assistant" as const, content: "ok" },
			{ role: "user" as const, content: "second" },
		];
		await client.chat({ model: "m", messages, effort: "medium" });
		expect(sent.map((body) => body.reasoningEffort)).toEqual(["medium", "low", "none", "none"]);
		expect(sent.at(-1)?.messages).toEqual([
			{ role: "user", content: [{ type: "text", text: "second" }] },
		]);
	});

	test("throws an error sent inside the stream", async () => {
		const { client } = setup(reply(200, ['data: {"action":"error","type":"ERR_X"}\n']));
		await expect(client.chat(ask)).rejects.toThrow("ERR_X");
	});
});

test("stack offsets point at the two call sites of the bundle", () => {
	const line = 'x;stack:ab(new Error);y;new Error("jsa_evaluation_timeout")';
	const stack = stackFromBundle("u", `head\n${line}`);
	expect(stack).toBe("Error\nat c (u:2:16)\nat async u:2:75");
	expect(stackFromBundle("u", "nothing")).toBeUndefined();
});
