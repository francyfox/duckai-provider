// duck.ai has no function calling, so it is emulated: the functions are described
// in the prompt and the model answers with marked blocks that are parsed back.
import { ApiError } from "#app/core";

export interface Tool {
	type: string;
	function: { name: string; description?: string; parameters?: unknown };
}

export interface ToolCall {
	id: string;
	type: "function";
	function: { name: string; arguments: string };
}

const OPEN = "<tool_call>";
const CLOSE = "</tool_call>";

export interface ToolSetup {
	prompt: string;
	names: Set<string>;
}

/** Returns undefined when the request has nothing the model may call. */
export function setupTools(tools: Tool[] = [], choice?: unknown): ToolSetup | undefined {
	if (tools.length === 0 || choice === "none") return undefined;

	const forced = (choice as { function?: { name?: string } } | undefined)?.function?.name;
	const allowed = forced ? tools.filter((tool) => tool.function.name === forced) : tools;
	if (allowed.length === 0) throw new ApiError(400, `tool_choice names an unknown tool: ${forced}`);

	const demand = forced
		? `\nYou must call ${forced} in this reply.`
		: choice === "required"
			? "\nYou must call at least one function in this reply."
			: "";
	const functions = allowed.map((tool) => JSON.stringify(tool.function)).join("\n");

	return {
		names: new Set(allowed.map((tool) => tool.function.name)),
		prompt: `You are connected to an application that runs functions for you. To call one, reply with a block in exactly this format and then stop:
${OPEN}
{"name": "<function name>", "arguments": {<arguments as JSON>}}
${CLOSE}
The application runs it and sends the output back in a <tool_result> block. Never invent a result, and never say you lack access to something a function provides. You may send several blocks in one reply. If no function is needed, answer normally.${demand}
Available functions, one JSON definition per line:
${functions}`,
	};
}

export const formatCall = (name: string, args: string) =>
	`${OPEN}\n{"name": ${JSON.stringify(name)}, "arguments": ${args || "{}"}}\n${CLOSE}`;

export const formatResult = (name: string, output: string) =>
	`<tool_result name=${JSON.stringify(name)}>\n${output}\n</tool_result>`;

/**
 * Reads the JSON object starting at `from`. Raw line breaks inside strings are
 * escaped, as models often leave them in file contents.
 */
function readObject(text: string, from: number) {
	let json = "";
	let depth = 0;
	let inString = false;

	for (let i = from; i < text.length; i++) {
		let char = text[i];
		if (inString) {
			if (char === "\\") {
				json += char + (text[++i] ?? "");
				continue;
			}
			if (char === '"') inString = false;
			else if (char < " ") char = JSON.stringify(char).slice(1, -1);
		} else if (char === '"') inString = true;
		else if (char === "{") depth++;
		else if (char === "}") depth--;

		json += char;
		if (depth === 0) {
			try {
				return { value: JSON.parse(json), end: i + 1 };
			} catch {
				return undefined;
			}
		}
	}
	return undefined;
}

/** Splits an answer into plain text and calls of known functions. */
export function parseToolCalls(answer: string, names: Set<string>) {
	const calls: ToolCall[] = [];
	let content = "";
	let copied = 0;

	for (let at = answer.indexOf(OPEN); at !== -1; at = answer.indexOf(OPEN, at + 1)) {
		if (at < copied) continue;
		// Models sometimes wrap the object in a code fence.
		const lead = answer.slice(at + OPEN.length).match(/^\s*(?:```(?:json)?\s*)?/)?.[0] ?? "";
		const start = at + OPEN.length + lead.length;
		if (answer[start] !== "{") continue;

		const object = readObject(answer, start);
		const name = object?.value?.name;
		if (!object || !names.has(name)) continue;

		const args = object.value.arguments ?? {};
		calls.push({
			id: `call_${crypto.randomUUID().replaceAll("-", "")}`,
			type: "function",
			function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) },
		});

		const tail = answer.slice(object.end).match(/^\s*(?:```\s*)?(?:<\/tool_call>)?/)?.[0] ?? "";
		content += answer.slice(copied, at);
		copied = object.end + tail.length;
	}

	content += answer.slice(copied);
	return { content: content.trim(), calls };
}

/** How much of a partial answer can be streamed without leaking a call block. */
export function safeLength(partial: string): number {
	const at = partial.indexOf(OPEN);
	if (at !== -1) return at;
	for (let size = OPEN.length - 1; size > 0; size--) {
		if (partial.endsWith(OPEN.slice(0, size))) return partial.length - size;
	}
	return partial.length;
}
