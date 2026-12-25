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

export interface ChatParams {
	model: string;
	messages: DuckMessage[];
	effort?: string;
	webSearch?: boolean;
	signal?: AbortSignal;
	onDelta?: (delta: string) => void;
}
