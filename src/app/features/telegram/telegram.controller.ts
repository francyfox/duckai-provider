import { createHash, timingSafeEqual } from "node:crypto";
import { waitUntil } from "@vercel/functions";
import { Elysia, t } from "elysia";

export const WEBHOOK_PATH = "/telegram";

/** Telegram echoes this in a header; derived so there is no second secret. */
export const webhookSecret = (token: string) =>
	createHash("sha256").update(`webhook:${token}`).digest("hex");

/** The part of a bot the webhook needs, whatever plugins it was built with. */
interface WebhookBot {
	init: () => Promise<unknown>;
	updates: { handleUpdate: (update: never) => Promise<unknown> };
}

export function telegramController(bot: WebhookBot, token: string) {
	const expected = Buffer.from(webhookSecret(token));
	let ready: Promise<unknown> | undefined;

	return new Elysia().post(WEBHOOK_PATH, { body: t.Unknown() }, ({ body, request, set }) => {
		const given = Buffer.from(request.headers.get("x-telegram-bot-api-secret-token") ?? "");
		if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
			set.status = 401;
			return "unauthorized";
		}

		ready ??= bot.init().catch((error) => {
			ready = undefined;
			throw error;
		});
		// Telegram is answered at once, so a slow model does not cause redelivery.
		waitUntil(
			ready
				.then(() => bot.updates.handleUpdate(body as never))
				.catch((error) => console.error("[telegram]", error)),
		);
		return "ok";
	});
}
