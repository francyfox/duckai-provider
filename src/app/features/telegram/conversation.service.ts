import { inMemoryStorage, type Storage } from "@gramio/storage";
import { redisStorage } from "@gramio/storage-redis";
import { Redis } from "ioredis";
import type { DuckMessage } from "#app/core";

// duck.ai refuses more than about 16k characters; leave room for the reply turn.
const MAX_CHARS = 12_000;

/** A turn as stored: a photo is kept as its Telegram file id, not as bytes. */
export interface Turn {
	role: DuckMessage["role"];
	content: string;
	photo?: string;
}

export interface Conversation {
	model: string;
	webSearch: boolean;
	/** The next message is a picture description. */
	drawing: boolean;
	messages: Turn[];
}

const size = (messages: Turn[]) =>
	messages.reduce((total, message) => total + message.content.length, 0);

/** Drops the oldest turns until the history fits, keeping a user turn first. */
export function trim(messages: Turn[], limit = MAX_CHARS): Turn[] {
	let start = 0;
	while (start < messages.length - 1 && size(messages.slice(start)) > limit) start += 2;
	return messages.slice(start);
}

/**
 * Without Redis the history lives in one function instance and is lost when it
 * restarts.
 */
export function createStorage(redisUrl?: string): Storage {
	if (!redisUrl) return inMemoryStorage();
	return redisStorage(new Redis(redisUrl, { maxRetriesPerRequest: 2 }));
}

/**
 * The session plugin does not await its writes, and a serverless instance may be
 * frozen as soon as an update is handled; `flush` waits for them.
 */
export function trackWrites(storage: Storage) {
	const pending = new Set<Promise<unknown>>();
	const tracked: Storage = {
		...storage,
		set(key, value) {
			const write = Promise.resolve(storage.set(key, value))
				.catch((error) => console.error("[telegram] session not saved:", error))
				.finally(() => pending.delete(write));
			pending.add(write);
		},
	};
	return { storage: tracked, flush: () => Promise.all(pending) };
}
