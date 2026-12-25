import { Elysia } from "elysia";
import type { DuckModel } from "../../core";
import { resolveModel } from "../models";
import { completionBody } from "./chat.model";
import { type ChatFn, complete, completeStream } from "./completion.service";
import { toDuckMessages } from "./messages.mapper";

export interface ChatControllerOptions {
	chat: ChatFn;
	models: () => Promise<DuckModel[]>;
	defaultModel: string;
}

const sameVendor = (a: DuckModel, b: DuckModel) => !!a.provider && a.provider === b.provider;

export const chatController = ({ chat, models, defaultModel }: ChatControllerOptions) =>
	new Elysia().post("/v1/chat/completions", { body: completionBody }, async ({ body, request }) => {
		const messages = toDuckMessages(body.messages);
		const available = await models();
		const model = resolveModel(body.model || defaultModel, available);
		const siblings = available.filter((item) => item !== model && sameVendor(item, model));
		const completion = {
			chat,
			candidates: [model, ...siblings],
			effort: body.reasoning_effort,
			params: { messages, webSearch: body.web_search, signal: request.signal },
		};

		return body.stream
			? completeStream(completion, request.signal, !!body.stream_options?.include_usage)
			: complete(completion);
	});
