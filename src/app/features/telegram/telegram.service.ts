import { Bot, InlineKeyboard } from "gramio";
import { type DuckModel, upstreamError } from "#app/core";
import type { ChatFn } from "#app/features/chat";
import { resolveEffort, resolveModel } from "#app/features/models";
import { createConversations, trim } from "./conversation.service";

const MESSAGE_LIMIT = 4096;
const TYPING_MS = 4000;

export interface TelegramBotOptions {
	token: string;
	/** Telegram user ids allowed to talk to the bot; nobody when empty. */
	allowedIds: number[];
	chat: ChatFn;
	models: () => Promise<DuckModel[]>;
	defaultModel: string;
}

export const COMMANDS = [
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

export function createTelegramBot(options: TelegramBotOptions) {
	const { chat, models, defaultModel, allowedIds } = options;
	const conversations = createConversations(defaultModel);
	const bot = new Bot(options.token);

	const denial = (id: number) =>
		`Нет доступа. Ваш Telegram ID: ${id}\nДобавьте его в TG_ALLOWED_IDS на сервере.`;

	const modelKeyboard = async (current: string) => {
		const keyboard = new InlineKeyboard();
		for (const model of await models()) {
			const mark = model.id === current ? "✅ " : "";
			keyboard.text(mark + model.name, `model:${model.id}`).row();
		}
		return keyboard;
	};

	async function answer(chatId: number, text: string): Promise<string> {
		const conversation = conversations.get(chatId);
		const messages = trim([...conversation.messages, { role: "user", content: text }]);
		const model = resolveModel(conversation.model, await models());
		const reply = await chat({
			model: model.id,
			messages,
			effort: resolveEffort(undefined, model),
			webSearch: conversation.webSearch,
		});
		conversation.messages = [...messages, { role: "assistant", content: reply }];
		return reply;
	}

	// The first matching step wins, so strangers never reach the commands.
	bot.use((context, next) => {
		const from = "from" in context ? (context.from as { id: number } | undefined) : undefined;
		if (from && allowedIds.includes(from.id)) return next();
		if (from && context.is("message")) return context.send(denial(from.id));
	});

	bot.command("start", (context) =>
		context.send("Напишите сообщение. /model — выбрать модель, /web — поиск, /reset — сброс."),
	);

	bot.command("model", async (context) => {
		const conversation = conversations.get(context.chat.id);
		const wanted = context.args?.trim();
		if (!wanted) {
			return context.send("Выберите модель:", {
				reply_markup: await modelKeyboard(conversation.model),
			});
		}
		try {
			conversation.model = resolveModel(wanted, await models()).id;
			return context.send(`Модель: ${conversation.model}`);
		} catch (error) {
			return context.send((error as Error).message);
		}
	});

	bot.callbackQuery(/^model:(.+)$/, async (context) => {
		const chatId = context.message?.chat.id;
		const id = context.queryData[1];
		if (chatId === undefined || !(await models()).some((model) => model.id === id)) {
			return context.answer("Модель недоступна");
		}
		conversations.get(chatId).model = id;
		await context.answer(`Модель: ${id}`);
		return context.editText(`Модель: ${id}`);
	});

	bot.command("web", (context) => {
		const conversation = conversations.get(context.chat.id);
		conversation.webSearch = !conversation.webSearch;
		return context.send(`Поиск в интернете: ${conversation.webSearch ? "включён" : "выключен"}`);
	});

	bot.command("reset", (context) => {
		conversations.get(context.chat.id).messages = [];
		return context.send("История очищена.");
	});

	bot.on("message", async (context) => {
		if (!context.text) return context.send("Пока понимаю только текст.");

		const typing = () => context.sendChatAction("typing").catch(() => {});
		await typing();
		const timer = setInterval(typing, TYPING_MS);
		try {
			const reply = await answer(context.chat.id, context.text);
			for (const part of splitMessage(reply || "(пустой ответ)")) await context.send(part);
		} catch (error) {
			const failure = upstreamError(error);
			console.error("[telegram]", failure.message);
			await context.send(
				failure.status === 429
					? "duck.ai ограничил запросы, попробуйте чуть позже."
					: failure.code === "context_length_exceeded"
						? "Сообщение слишком длинное для duck.ai."
						: `Ошибка: ${failure.message}`,
			);
		} finally {
			clearInterval(timer);
		}
	});

	return bot;
}
