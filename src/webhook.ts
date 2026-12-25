// Points the bot at a deployment:
//   bun --env-file=.env.production.local src/webhook.ts https://<project>.vercel.app

import { Bot } from "gramio";
import { COMMANDS, WEBHOOK_PATH, webhookSecret } from "#app/features";

const token = process.env.TG_TOKEN?.trim();
const origin = process.argv[2];
if (!token || !origin) {
	console.error("usage: TG_TOKEN=… bun src/webhook.ts https://<deployment>");
	process.exit(1);
}

const bot = new Bot(token);
await bot.api.setWebhook({
	url: new URL(WEBHOOK_PATH, origin).href,
	secret_token: webhookSecret(token),
	allowed_updates: ["message", "callback_query"],
	drop_pending_updates: true,
});
await bot.api.setMyCommands({ commands: COMMANDS });

const info = await bot.api.getWebhookInfo();
console.log("webhook:", info.url);
