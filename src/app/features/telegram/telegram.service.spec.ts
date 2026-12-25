import { afterAll, describe, expect, test } from "bun:test";
import type { ChatParams } from "#app/core";
import { createTelegramBot } from "./telegram.service";

// A fake Bot API: records what the bot sends.
const sent: { method: string; body: { text?: string } }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Request | string | URL, init?: RequestInit) => {
	const request = new Request(input, init);
	const method = new URL(request.url).pathname.split("/").at(-1) ?? "";
	const body = JSON.parse((await request.text()) || "{}");
	sent.push({ method, body });
	const chat = { id: 1, type: "private" };
	const result =
		method === "getMe"
			? { id: 1, is_bot: true, first_name: "b", username: "b_bot" }
			: { message_id: 1, date: 0, chat };
	return Response.json({ ok: true, result });
}) as typeof fetch;
afterAll(() => {
	globalThis.fetch = realFetch;
});

async function setup() {
	const calls: ChatParams[] = [];
	const bot = createTelegramBot({
		token: "1:test",
		allowedIds: [7],
		defaultModel: "gpt-5.4-mini",
		models: async () =>
			["gpt-5.4-mini", "claude-haiku-5-5"].map((id) => ({
				id,
				name: id,
				free: true,
				image: true,
				efforts: [],
			})),
		chat: async (params) => {
			calls.push(params);
			return "pong";
		},
	});
	await bot.init();

	let updateId = 0;
	const say = async (text: string, userId = 7) => {
		sent.length = 0;
		const command = text.match(/^\/\w+/)?.[0];
		await bot.updates.handleUpdate({
			update_id: ++updateId,
			message: {
				message_id: updateId,
				date: 0,
				chat: { id: userId, type: "private" },
				from: { id: userId, is_bot: false, first_name: "u" },
				text,
				...(command && {
					entities: [{ type: "bot_command", offset: 0, length: command.length }],
				}),
			},
		});
		return sent.filter((call) => call.method === "sendMessage").map((call) => call.body.text);
	};
	return { say, calls };
}

describe("telegram bot", () => {
	test("tells a stranger their id and does not call the model", async () => {
		const { say, calls } = await setup();
		for (const text of ["hi", "/model claude-haiku-5-5"]) {
			expect((await say(text, 99)).join()).toContain("99");
		}
		expect(calls).toHaveLength(0);
	});

	test("answers and remembers the conversation", async () => {
		const { say, calls } = await setup();
		expect(await say("one")).toEqual(["pong"]);
		await say("two");
		expect(calls[1]?.messages.map((message) => message.content)).toEqual(["one", "pong", "two"]);
	});

	test("switches the model and forgets on reset", async () => {
		const { say, calls } = await setup();
		await say("one");
		await say("/model claude-haiku-5-5");
		await say("/reset");
		await say("two");
		expect(calls[1]?.model).toBe("claude-haiku-5-5");
		expect(calls[1]?.messages).toHaveLength(1);
		expect(calls).toHaveLength(2);
	});
});
