import type { DuckMessage } from "#app/core";

// duck.ai refuses more than about 16k characters; leave room for the reply turn.
const MAX_CHARS = 12_000;
const MAX_CHATS = 500;

export interface Conversation {
	model: string;
	webSearch: boolean;
	messages: DuckMessage[];
}

const size = (messages: DuckMessage[]) =>
	messages.reduce((total, message) => total + message.content.length, 0);

/** Drops the oldest turns until the history fits, keeping a user turn first. */
export function trim(messages: DuckMessage[], limit = MAX_CHARS): DuckMessage[] {
	let start = 0;
	while (start < messages.length - 1 && size(messages.slice(start)) > limit) start += 2;
	return messages.slice(start);
}

/**
 * Held in memory: a serverless instance keeps it only while it stays warm, so a
 * cold start forgets the history and the chosen model.
 */
export function createConversations(defaultModel: string) {
	const chats = new Map<number, Conversation>();

	return {
		get(chatId: number): Conversation {
			let chat = chats.get(chatId);
			if (!chat) {
				chat = { model: defaultModel, webSearch: false, messages: [] };
				chats.set(chatId, chat);
				if (chats.size > MAX_CHATS) chats.delete(chats.keys().next().value as number);
			}
			return chat;
		},
	};
}
