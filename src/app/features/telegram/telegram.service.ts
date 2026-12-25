import { session } from "@gramio/session";
import type { Storage } from "@gramio/storage";
import { Bot, format, InlineKeyboard, Keyboard, MediaUpload, spoiler } from "gramio";
import { type DuckImage, type DuckMessage, type DuckModel, upstreamError } from "#app/core";
import type { ChatFn } from "#app/features/chat";
import { resolveEffort, resolveModel } from "#app/features/models";
// Relative on purpose, as in messages.mapper.
import { jpegToPngDataUrl } from "../../shared";
import {
	type Conversation,
	createStorage,
	type Turn,
	trackWrites,
	trim,
} from "./conversation.service";

const MESSAGE_LIMIT = 4096;
const TYPING_MS = 4000;
// duck.ai draws only when asked through a GPT model.
const IMAGE_MODEL = "gpt-6-luna";
const DRAW_REQUEST =
	/^\s*(нарисуй|(сгенерируй|создай|сделай)\s+(мне\s+)?(картинк|изображени|арт|фото)|draw\b|generate\s+(an?\s+)?(image|picture))/i;
/** Hidden under a spoiler, Telegram shimmers over it until the picture is ready. */
const SKELETON = Array(9).fill("⣿".repeat(18)).join("\n");
const BUTTONS = {
	model: "🤖 Модель",
	web: "🌐 Поиск",
	draw: "🎨 Картинка",
	reset: "🧹 Сброс",
};
const menu = () =>
	new Keyboard()
		.text(BUTTONS.model)
		.text(BUTTONS.web)
		.row()
		.text(BUTTONS.draw)
		.text(BUTTONS.reset)
		.resized()
		.persistent();

/** What drawing needs from a message context. */
interface PictureContext {
	chat: { id: number };
	send: (text: string | { toString(): string }) => Promise<{ delete: () => Promise<unknown> }>;
	sendPhoto: (photo: File, params: { caption: string }) => Promise<unknown>;
	sendChatAction: (action: "typing" | "upload_photo") => Promise<unknown>;
}

interface ReplyContext {
	send: (text: string) => Promise<unknown>;
	sendChatAction: (action: "typing" | "upload_photo") => Promise<unknown>;
	streamRichMessage: () => { set: (markdown: string) => unknown; finalize: () => Promise<unknown> };
}

/** Shared by commands and the buttons that do the same. */
interface CommandContext {
	session: Conversation;
	send: (text: string, params?: { reply_markup: Keyboard | InlineKeyboard }) => Promise<unknown>;
}

export interface TelegramBotOptions {
	token: string;
	/** Telegram user ids allowed to talk to the bot; nobody when empty. */
	allowedIds: number[];
	chat: ChatFn;
	models: () => Promise<DuckModel[]>;
	defaultModel: string;
	/** Where sessions live; memory of the instance when unset. */
	redisUrl?: string;
	storage?: Storage;
}

export const COMMANDS = [
	{ command: "img", description: "Нарисовать картинку" },
	{ command: "model", description: "Выбрать модель" },
	{ command: "web", description: "Поиск в интернете: вкл/выкл" },
	{ command: "reset", description: "Забыть историю" },
];

export function splitMessage(text: string, limit = MESSAGE_LIMIT): string[] {
	const parts: string[] = [];
	let rest = text;
	while (rest.length > limit) {
		const newline = rest.lastIndexOf("\n", limit);
		const cut = newline > limit / 2 ? newline : limit;
		parts.push(rest.slice(0, cut));
		rest = rest.slice(cut).replace(/^\n/, "");
	}
	if (rest) parts.push(rest);
	return parts;
}

function describeFailure(error: unknown): string {
	const failure = upstreamError(error);
	console.error("[telegram]", failure.message);
	if (failure.status === 429) return "duck.ai ограничил запросы, попробуйте чуть позже.";
	if (failure.code === "context_length_exceeded") return "Сообщение слишком длинное для duck.ai.";
	return `Ошибка: ${failure.message}`;
}

/** duck.ai marks search sources with tags Telegram does not know. */
const clean = (text: string) => text.replace(/<\/?citation[^>]*>/g, "");

export function createTelegramBot(options: TelegramBotOptions) {
	const { chat, models, defaultModel, allowedIds } = options;
	const sessions = trackWrites(options.storage ?? createStorage(options.redisUrl));

	const denial = (id: number) =>
		`Нет доступа. Ваш Telegram ID: ${id}\nДобавьте его в TG_ALLOWED_IDS на сервере.`;

	// The first matching step wins, so strangers never reach the session or commands.
	const bot = new Bot(options.token)
		.use(async (context, next) => {
			const from = "from" in context ? (context.from as { id: number } | undefined) : undefined;
			if (from && allowedIds.includes(from.id)) {
				await next();
				await sessions.flush();
				return;
			}
			if (from && context.is("message")) await context.send(denial(from.id));
		})
		.extend(
			session({
				storage: sessions.storage,
				getSessionKey: (context) => `tg:${context.senderId}`,
				initial: (): Conversation => ({
					model: defaultModel,
					webSearch: false,
					drawing: false,
					messages: [],
				}),
			}),
		);

	const modelKeyboard = async (current: string) => {
		const keyboard = new InlineKeyboard();
		for (const model of await models()) {
			const mark = model.id === current ? "✅ " : "";
			keyboard.text(mark + model.name, `model:${model.id}`).row();
		}
		return keyboard;
	};

	/** Only the latest photo is sent again: each one costs a download and space. */
	async function toDuckMessages(turns: Turn[]): Promise<DuckMessage[]> {
		const latest = turns.findLastIndex((turn) => turn.photo);
		return Promise.all(
			turns.map(async ({ role, content, photo }, index) => {
				if (!photo || index !== latest) return { role, content };
				const bytes = await bot.downloadFile({ file_id: photo }).arrayBuffer();
				// Telegram photos are JPEG, which duck.ai rejects.
				const image = jpegToPngDataUrl(new Uint8Array(bytes));
				return {
					role,
					content: [
						{ type: "text" as const, text: content },
						{ type: "image" as const, image, mimeType: "image/png" },
					],
				};
			}),
		);
	}

	/** Runs `work` while the chat shows that the bot is busy. */
	async function busy<T>(
		context: { sendChatAction: (action: "typing" | "upload_photo") => Promise<unknown> },
		action: "typing" | "upload_photo",
		work: () => Promise<T>,
	) {
		const show = () => context.sendChatAction(action).catch(() => {});
		await show();
		const timer = setInterval(show, TYPING_MS);
		try {
			return await work();
		} finally {
			clearInterval(timer);
		}
	}

	async function sendPicture(context: PictureContext, state: Conversation, prompt: string) {
		const placeholder = await context.send(format`🎨 Рисую…\n${spoiler(SKELETON)}`);
		try {
			const available = await models();
			const model = available.some(({ id }) => id === IMAGE_MODEL) ? IMAGE_MODEL : state.model;
			let image: DuckImage | undefined;
			const text = await busy(context, "upload_photo", () =>
				chat({
					model: resolveModel(model, available).id,
					messages: [{ role: "user", content: prompt }],
					onImage: (result) => {
						image = result;
					},
				}),
			);
			state.messages = trim([
				...state.messages,
				{ role: "user", content: prompt },
				{ role: "assistant", content: image ? "(нарисовал картинку)" : text },
			]);
			if (image) {
				const file = MediaUpload.buffer(Buffer.from(image.data, "base64"), `image.${image.format}`);
				await context.sendPhoto(file, { caption: prompt.slice(0, 1000) });
			} else {
				await context.send(text.slice(0, MESSAGE_LIMIT) || "Не получилось нарисовать.");
			}
		} catch (error) {
			await context.send(describeFailure(error));
		} finally {
			await placeholder.delete().catch(() => {});
		}
	}

	/** Streams the answer as a draft, then sends it as a formatted message. */
	async function reply(context: ReplyContext, state: Conversation, turn: Turn) {
		const draft = context.streamRichMessage();
		let answer: string;
		let turns: Turn[];
		try {
			const model = resolveModel(state.model, await models());
			if (turn.photo && !model.image) {
				await context.send(`${model.name} не принимает фото, выберите другую модель.`);
				return;
			}
			turns = trim([...state.messages, turn]);
			let received = "";
			answer = await busy(context, "typing", async () =>
				chat({
					model: model.id,
					messages: await toDuckMessages(turns),
					effort: resolveEffort(undefined, model),
					webSearch: state.webSearch,
					onDelta: (delta) => {
						received += delta;
						draft.set(clean(received));
					},
				}),
			);
		} catch (error) {
			await context.send(describeFailure(error));
			return;
		}
		state.messages = [...turns, { role: "assistant", content: answer }];

		const text = clean(answer) || "(пустой ответ)";
		draft.set(text);
		try {
			await draft.finalize();
		} catch (error) {
			// Telegram rejects some markdown; the plain text still has to arrive.
			console.error("[telegram] rich message rejected:", (error as Error).message);
			for (const part of splitMessage(text)) await context.send(part);
		}
	}

	bot.command("start", (context) =>
		context.send("Напишите сообщение или пришлите фото. Кнопки — под полем ввода.", {
			reply_markup: menu(),
		}),
	);

	bot.command("img", (context) => {
		const prompt = context.args?.trim();
		if (!prompt) {
			context.session.drawing = true;
			return context.send("Что нарисовать?");
		}
		return sendPicture(context, context.session, prompt);
	});

	const chooseModel = async (context: CommandContext, wanted?: string) => {
		const state = context.session;
		if (!wanted) {
			return context.send("Выберите модель:", {
				reply_markup: await modelKeyboard(state.model),
			});
		}
		try {
			state.model = resolveModel(wanted, await models()).id;
			return context.send(`Модель: ${state.model}`);
		} catch (error) {
			return context.send((error as Error).message);
		}
	};
	bot.command("model", (context) => chooseModel(context, context.args?.trim()));

	bot.callbackQuery(/^model:(.+)$/, async (context) => {
		const id = context.queryData[1];
		if (!id || !(await models()).some((model) => model.id === id)) {
			return context.answer("Модель недоступна");
		}
		context.session.model = id;
		await context.answer(`Модель: ${id}`);
		return context.editText(`Модель: ${id}`);
	});

	const toggleWeb = (context: CommandContext) => {
		const state = context.session;
		state.webSearch = !state.webSearch;
		return context.send(`Поиск в интернете: ${state.webSearch ? "включён" : "выключен"}`);
	};
	bot.command("web", toggleWeb);

	const reset = (context: CommandContext) => {
		context.session.messages = [];
		return context.send("История очищена.", { reply_markup: menu() });
	};
	bot.command("reset", reset);

	bot.on("message", async (context) => {
		const state = context.session;
		const photo = context.photo?.at(-1)?.fileId;
		const text = context.text ?? context.caption;
		const drawing = state.drawing;
		if (drawing) state.drawing = false;

		if (photo) {
			return reply(context, state, { role: "user", content: text || "Что на фото?", photo });
		}
		if (!text) return context.send("Понимаю только текст и фото.");
		if (text === BUTTONS.model) return chooseModel(context);
		if (text === BUTTONS.web) return toggleWeb(context);
		if (text === BUTTONS.reset) return reset(context);
		if (text === BUTTONS.draw) {
			state.drawing = true;
			return context.send("Что нарисовать?");
		}
		if (drawing || DRAW_REQUEST.test(text)) return sendPicture(context, state, text);
		return reply(context, state, { role: "user", content: text });
	});

	return bot;
}
