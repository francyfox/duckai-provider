import { ApiError, type DuckContentPart, type DuckMessage } from "../../core";
import { jpegToPngDataUrl } from "../../shared";

export interface InputMessage {
	role: string;
	content?: unknown;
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

/** duck.ai rejects role "system", so system prompts go into the first user turn. */
export function toDuckMessages(input: InputMessage[]): DuckMessage[] {
	const system: string[] = [];
	const messages: DuckMessage[] = [];

	for (const { role, content } of input) {
		if (role === "system" || role === "developer") {
			for (const part of asParts(convertContent(content))) {
				if (part.type === "text") system.push(part.text);
			}
		} else if (role === "user" || role === "assistant") {
			messages.push({ role, content: convertContent(content ?? "") });
		} else {
			throw new ApiError(400, `unsupported role: ${role}`);
		}
	}

	if (system.length > 0) {
		const prompt = system.join("\n\n");
		const first = messages.find((message) => message.role === "user");
		if (!first) messages.unshift({ role: "user", content: prompt });
		else if (typeof first.content === "string") first.content = `${prompt}\n\n${first.content}`;
		else first.content.unshift({ type: "text", text: prompt });
	}

	if (messages.length === 0) throw new ApiError(400, "messages must not be empty");
	return messages;
}
