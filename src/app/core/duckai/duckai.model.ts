export interface DuckModel {
	id: string;
	name: string;
	provider?: string;
	free: boolean;
	image: boolean;
	efforts: string[];
}

export type DuckContentPart =
	{ type: "text"; text: string } | { type: "image"; image: string; mimeType: string };

export interface DuckMessage {
	role: "user" | "assistant";
	content: string | DuckContentPart[];
}

export interface DuckImage {
	/** Base64 file contents. */
	data: string;
	format: string;
}

export interface ChatParams {
	model: string;
	messages: DuckMessage[];
	effort?: string;
	webSearch?: boolean;
	/** Fail on a 400 instead of retrying with only the last user message. */
	keepHistory?: boolean;
	signal?: AbortSignal;
	onDelta?: (delta: string) => void;
	/** Setting it lets the model draw; called once with the picture, if any. */
	onImage?: (image: DuckImage) => void;
}
