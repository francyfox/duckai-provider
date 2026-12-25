import { ApiError, type DuckContentPart, type DuckMessage } from "#app/core";
// Relative on purpose: Vercel packs only files reachable without "#app".
import { jpegToPngDataUrl } from "../../shared";
import { formatCall, formatResult } from "./tools.mapper";

export interface InputMessage {
	role: string;
	content?: unknown;
	tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] | null;
	tool_call_id?: string;
}

interface InputPart {
	type?: string;
	text?: unknown;
	image_url?: { url?: unknown };
}

const IMAGE_DATA_URL = /^data:(image\/(?:png|webp|jpe?g));base64,(.+)$/s;

function imagePart(url: string): DuckContentPart {
	// Only inline images: fetching client URLs from the server would open SSRF.
	const match = url.match(IMAGE_DATA_URL);
	if (!match) throw new ApiError(400, "image_url must be a base64 data: URL (PNG, WebP or JPEG)");

	const [, mimeType, base64] = match;
	if (mimeType === "image/png" || mimeType === "image/webp") {
		return { type: "image", image: url, mimeType };
	}
	// duck.ai rejects JPEG.
	try {
		const image = jpegToPngDataUrl(Buffer.from(base64, "base64"));
		return { type: "image", image, mimeType: "image/png" };
	} catch {
		throw new ApiError(400, "cannot decode the JPEG image");
	}
}

function convertContent(content: unknown): string | DuckContentPart[] {
	if (typeof content === "string") return content;
	if (!Array.isArray(content) || content.length === 0) {
		throw new ApiError(400, "message content must be a string or a non-empty array of parts");
	}

	return content.map((part: InputPart) => {
		if (part?.type === "text" && typeof part.text === "string") {
			return { type: "text", text: part.text };
		}
		if (part?.type === "image_url" && typeof part.image_url?.url === "string") {
			return imagePart(part.image_url.url);
		}
		throw new ApiError(400, `unsupported content part: ${part?.type}`);
	});
}

const asParts = (content: string | DuckContentPart[]): DuckContentPart[] =>
	typeof content === "string" ? [{ type: "text", text: content }] : content;

const textOf = (content: unknown): string =>
	asParts(convertContent(content || ""))
		.map((part) => (part.type === "text" ? part.text : ""))
		.join("");

/** Parallel tool results arrive as separate messages; duck.ai wants one turn. */
function append(messages: DuckMessage[], next: DuckMessage) {
	const last = messages.at(-1);
	if (last?.role !== next.role) messages.push(next);
	else if (typeof last.content === "string" && typeof next.content === "string") {
		last.content = `${last.content}\n\n${next.content}`;
	} else last.content = [...asParts(last.content), ...asParts(next.content)];
}

/** duck.ai rejects role "system", so system prompts go into the first user turn. */
export function toDuckMessages(input: InputMessage[], toolPrompt?: string): DuckMessage[] {
	const system: string[] = [];
	const messages: DuckMessage[] = [];
	const toolNames = new Map<string, string>();

	for (const { role, content, tool_calls, tool_call_id } of input) {
		if (role === "system" || role === "developer") {
			system.push(textOf(content));
		} else if (role === "tool") {
			const name = toolNames.get(tool_call_id ?? "") ?? "unknown";
			append(messages, { role: "user", content: formatResult(name, textOf(content)) });
		} else if (role === "assistant" && tool_calls?.length) {
			const blocks = tool_calls.map((call) => {
				const name = call.function?.name ?? "unknown";
				if (call.id) toolNames.set(call.id, name);
				return formatCall(name, call.function?.arguments ?? "");
			});
			const text = textOf(content);
			append(messages, { role, content: [text, ...blocks].filter(Boolean).join("\n") });
		} else if (role === "user" || role === "assistant") {
			append(messages, { role, content: convertContent(content ?? "") });
		} else {
			throw new ApiError(400, `unsupported role: ${role}`);
		}
	}

	if (toolPrompt) system.push(toolPrompt);
	const prompt = system.filter(Boolean).join("\n\n");
	if (prompt) {
		const first = messages.find((message) => message.role === "user");
		if (!first) messages.unshift({ role: "user", content: prompt });
		else if (typeof first.content === "string") first.content = `${prompt}\n\n${first.content}`;
		else first.content.unshift({ type: "text", text: prompt });
	}

	if (messages.length === 0) throw new ApiError(400, "messages must not be empty");
	return messages;
}
