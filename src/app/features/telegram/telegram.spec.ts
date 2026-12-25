import { describe, expect, test } from "bun:test";
import { createApp } from "#app";
import { trim } from "./conversation.service";
import { webhookSecret } from "./telegram.controller";
import { splitMessage } from "./telegram.service";

const token = "1:test";
const app = createApp({ tokens: ["t"], telegram: { token, allowedIds: [] } });

const post = (secret?: string) =>
	app.fetch(
		new Request("http://test/telegram", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...(secret && { "x-telegram-bot-api-secret-token": secret }),
			},
			body: JSON.stringify({ update_id: 1 }),
		}),
	);

test("the webhook needs the secret derived from the bot token", async () => {
	expect((await post()).status).toBe(401);
	expect((await post(webhookSecret("2:other"))).status).toBe(401);
});

test("there is no webhook without a bot", async () => {
	const bare = createApp({ tokens: ["t"], telegram: undefined });
	const response = await bare.fetch(new Request("http://test/telegram", { method: "POST" }));
	expect(response.status).toBe(404);
});

describe("history", () => {
	const turn = (role: "user" | "assistant", content: string) => ({ role, content });

	test("drops the oldest turns and still starts with the user", () => {
		const messages = [
			turn("user", "a".repeat(10)),
			turn("assistant", "b".repeat(10)),
			turn("user", "c"),
		];
		expect(trim(messages, 15)).toEqual([messages[2]]);
		expect(trim(messages, 100)).toEqual(messages);
	});

	test("splits a long reply at a line break", () => {
		expect(splitMessage("aaaaaa\nbbbbbb", 10)).toEqual(["aaaaaa", "bbbbbb"]);
		expect(splitMessage("x".repeat(25), 10).map((part) => part.length)).toEqual([10, 10, 5]);
	});
});
