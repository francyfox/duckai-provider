import { afterAll, describe, expect, test } from "bun:test";
import jpeg from "jpeg-js";
import type { ChatParams } from "#app/core";
import { createTelegramBot } from "./telegram.service";

// A fake Bot API: records what the bot sends.
const sent: {
	method: string;
	body: {
		text?: string;
		entities?: { type: string }[];
		rich_message?: { markdown: string };
	};
}[] = [];
const realFetch = globalThis.fetch;
const JPEG = jpeg.encode({ data: Buffer.alloc(16, 255), width: 2, height: 2 }, 90).data;
let rejectRich = false;
globalThis.fetch = (async (input: Request | string | URL, init?: RequestInit) => {
	const request = new Request(input, init);
	const method = new URL(request.url).pathname.split("/").at(-1) ?? "";
	const form = request.headers.get("content-type")?.startsWith("multipart");
	const body = form ? {} : JSON.parse((await request.text()) || "{}");
	sent.push({ method, body });
	if (request.url.includes("/file/")) return new Response(new Uint8Array(JPEG));
	const chat = { id: 1, type: "private" };
	const result =
		method === "getMe"
			? { id: 1, is_bot: true, first_name: "b", username: "b_bot" }
			: method === "getFile"
				? { file_id: "f", file_unique_id: "u", file_path: "photos/f.jpg" }
				: method === "sendRichMessage" && rejectRich
					? undefined
					: { message_id: 1, date: 0, chat };
	if (!result) return Response.json({ ok: false, error_code: 400, description: "bad markdown" });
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
			params.onDelta?.("po");
			params.onImage?.({ data: "aGk=", format: "jpeg" });
			return "pong";
		},
	});
	await bot.init();

	let updateId = 0;
	const say = async (text: string, userId = 7, photo = false) => {
		sent.length = 0;
		const command = text.match(/^\/\w+/)?.[0];
		await bot.updates.handleUpdate({
			update_id: ++updateId,
			message: {
				message_id: updateId,
				date: 0,
				chat: { id: userId, type: "private" },
				from: { id: userId, is_bot: false, first_name: "u" },
				...(photo
					? { caption: text, photo: [{ file_id: "f", file_unique_id: "u", width: 2, height: 2 }] }
					: { text }),
				...(command && {
					entities: [{ type: "bot_command", offset: 0, length: command.length }],
				}),
			},
		});
		return sent.flatMap((call) =>
			call.method === "sendMessage"
				? [call.body.text]
				: call.method === "sendRichMessage"
					? [call.body.rich_message?.markdown]
					: [],
		);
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

	test.each(["/img a cat", "Нарисуй кота"])("draws for %p behind a spoiler", async (text) => {
		const { say, calls } = await setup();
		await say(text);
		expect(sent.find((call) => call.method === "sendMessage")?.body.entities?.[0]?.type).toBe(
			"spoiler",
		);
		expect(sent.map((call) => call.method)).toContain("sendPhoto");
		expect(sent.at(-1)?.method).toBe("deleteMessage");
		expect(calls[0]?.onImage).toBeDefined();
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

	test("sends a photo to the model as PNG, and again with the next question", async () => {
		const { say, calls } = await setup();
		await say("что тут?", 7, true);
		await say("а фон?");
		for (const call of calls) {
			expect(call.messages[0]?.content).toEqual([
				{ type: "text", text: "что тут?" },
				expect.objectContaining({ type: "image", mimeType: "image/png" }),
			]);
		}
		expect(calls[1]?.messages).toHaveLength(3);
	});

	test("falls back to plain text when Telegram rejects the markdown", async () => {
		const { say } = await setup();
		rejectRich = true;
		expect((await say("one")).at(-1)).toBe("pong");
		expect(sent.at(-1)?.method).toBe("sendMessage");
		rejectRich = false;
	});

	test("buttons act instead of asking the model", async () => {
		const { say, calls } = await setup();
		await say("🌐 Поиск");
		await say("news");
		await say("🎨 Картинка");
		await say("a cat");
		expect(calls[0]?.webSearch).toBe(true);
		expect(calls[1]?.onImage).toBeDefined();
		expect(calls).toHaveLength(2);
	});
});
