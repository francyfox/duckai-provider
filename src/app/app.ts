import { Elysia, NotFound, ParseError, ValidationError } from "elysia";
import {
	ApiError,
	checkToken,
	type DuckModel,
	chat as duckChat,
	errorResponse,
	getModels,
	parseTokens,
	upstreamError,
} from "./core";
import {
	type ChatFn,
	chatController,
	createModelCache,
	createTelegramBot,
	modelsController,
	telegramController,
} from "./features";

export interface AppOptions {
	tokens?: string[];
	defaultModel?: string;
	chat?: ChatFn;
	listModels?: () => Promise<DuckModel[]>;
	/** Without a token the Telegram webhook is not served. */
	telegram?: { token: string; allowedIds: number[]; redisUrl?: string };
}

function telegramFromEnv() {
	const token = process.env.TG_TOKEN?.trim();
	if (!token) return undefined;
	const allowedIds = (process.env.TG_ALLOWED_IDS ?? "").split(",").map(Number).filter(Boolean);
	return { token, allowedIds, redisUrl: process.env.REDIS_URL ?? process.env.KV_URL };
}

const CORS = {
	"access-control-allow-origin": "*",
	"access-control-allow-headers": "authorization, content-type",
	"access-control-allow-methods": "GET, POST, OPTIONS",
};

function toErrorResponse(error: unknown): Response {
	if (error instanceof ApiError) return errorResponse(error);
	if (error instanceof ValidationError) {
		return errorResponse(new ApiError(400, "invalid request body"));
	}
	if (error instanceof ParseError) return errorResponse(new ApiError(400, "invalid JSON"));
	if (error instanceof NotFound) return errorResponse(new ApiError(404, "unknown endpoint"));
	console.error(error);
	return errorResponse(new ApiError(500, "internal error", "api_error"));
}

export function createApp({
	tokens = parseTokens(process.env.API_TOKEN),
	defaultModel = process.env.DEFAULT_MODEL || "gpt-5.4-mini",
	chat = duckChat,
	listModels = getModels,
	telegram = telegramFromEnv(),
}: AppOptions = {}) {
	const loadModels = createModelCache(listModels);
	const models = () =>
		loadModels().catch((error) => {
			throw upstreamError(error);
		});

	const app = new Elysia()
		// Runs before parsing, so anonymous request bodies are never read.
		.onRequest(({ request }) => {
			if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
			if (!new URL(request.url).pathname.startsWith("/v1/")) return;
			const denied = checkToken(request, tokens);
			if (denied) return errorResponse(denied);
		})
		.onError(({ error }) => toErrorResponse(error))
		.get("/", () => ({ ok: true, service: "duckai-provider" }))
		.use(modelsController(models))
		.use(chatController({ chat, models, defaultModel }));

	if (telegram) {
		const bot = createTelegramBot({ ...telegram, chat, models, defaultModel });
		app.use(telegramController(bot, telegram.token));
	}
	return app;
}
