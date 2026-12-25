import { describe, expect, test } from "bun:test";
import { createApp } from "#app";
import type { ChatParams } from "#app/core";
import { parseToolCalls, safeLength } from "./tools.mapper";

const names = new Set(["read_file", "write_file"]);
const block = (json: string) => `<tool_call>\n${json}\n</tool_call>`;

describe("parseToolCalls", () => {
	test("extracts several calls and keeps the text around them", () => {
		const answer = `Looking.\n${block('{"name":"read_file","arguments":{"path":"a"}}')}\n${block('{"name":"read_file","arguments":{"path":"b"}}')}`;
		const { content, calls } = parseToolCalls(answer, names);
		expect(content).toBe("Looking.");
		expect(calls.map((call) => call.function.arguments)).toEqual(['{"path":"a"}', '{"path":"b"}']);
	});

	test("survives braces, a closing tag and raw newlines inside a string", () => {
		const answer = block(
			'```json\n{"name":"write_file","arguments":{"text":"if (a) {\n</tool_call>"}}\n```',
		);
		const { content, calls } = parseToolCalls(answer, names);
		expect(content).toBe("");
		expect(JSON.parse(calls[0].function.arguments)).toEqual({ text: "if (a) {\n</tool_call>" });
	});

	test.each([
		[block('{"name":"rm_rf","arguments":{}}')],
		[block("not json")],
		["The <tool_call> tag is used for calls."],
	])("leaves %p as text", (answer) => {
		expect(parseToolCalls(answer, names)).toEqual({ content: answer, calls: [] });
	});
});

test("safeLength holds back a partial marker", () => {
	expect(safeLength("hi <tool")).toBe(3);
	expect(safeLength("hi <tool_call>{")).toBe(3);
	expect(safeLength("a < b")).toBe(5);
});

describe("tool calling over the API", () => {
	const tools = [{ type: "function", function: { name: "read_file", parameters: {} } }];
	const reply = `Sure. ${block('{"name":"read_file","arguments":{"path":"a"}}')}`;

	function setup() {
		const calls: ChatParams[] = [];
		const app = createApp({
			tokens: ["t"],
			listModels: async () => [
				{ id: "gpt-5.4-mini", name: "m", free: true, image: true, efforts: [] },
			],
			chat: async (params) => {
				calls.push(params);
				for (const char of reply) params.onDelta?.(char);
				return reply;
			},
		});
		const ask = (body: object) =>
			app.fetch(
				new Request("http://test/v1/chat/completions", {
					method: "POST",
					headers: { authorization: "Bearer t", "content-type": "application/json" },
					body: JSON.stringify({ messages: [{ role: "user", content: "read a" }], ...body }),
				}),
			);
		return { ask, calls };
	}

	test("returns tool_calls and describes the tools to the model", async () => {
		const { ask, calls } = setup();
		const { choices } = await (await ask({ tools })).json();
		expect(choices[0].finish_reason).toBe("tool_calls");
		expect(choices[0].message.content).toBe("Sure.");
		expect(choices[0].message.tool_calls[0].function.name).toBe("read_file");
		expect(calls[0].messages[0].content).toContain('"name":"read_file"');
		expect(calls[0].keepHistory).toBe(true);
	});

	test("streams the text, then the calls, never the raw block", async () => {
		const { ask } = setup();
		const events = (await (await ask({ tools, stream: true })).text()).trim().split("\n\n");
		const choices = events.slice(0, -1).map((event) => JSON.parse(event.slice(6)).choices[0]);
		expect(choices.map((choice) => choice.delta.content ?? "").join("")).toBe("Sure. ");
		expect(choices.at(-2).delta.tool_calls[0]).toMatchObject({ index: 0, type: "function" });
		expect(choices.at(-1).finish_reason).toBe("tool_calls");
	});

	test("leaves the answer alone without tools", async () => {
		const { ask } = setup();
		const { choices } = await (await ask({ tools, tool_choice: "none" })).json();
		expect(choices[0].message.content).toBe(reply);
	});

	test("turns tool history into prompt text", async () => {
		const { ask, calls } = setup();
		const call = { id: "c1", type: "function", function: { name: "read_file", arguments: "{}" } };
		await ask({
			tools,
			messages: [
				{ role: "user", content: "read both" },
				{ role: "assistant", content: null, tool_calls: [call, { ...call, id: "c2" }] },
				{ role: "tool", tool_call_id: "c1", content: "one" },
				{ role: "tool", tool_call_id: "c2", content: "two" },
			],
		});
		const [, assistant, results] = calls[0].messages;
		expect(calls[0].messages).toHaveLength(3);
		expect(assistant.content).toContain('"name": "read_file"');
		expect(results).toEqual({
			role: "user",
			content:
				'<tool_result name="read_file">\none\n</tool_result>\n\n<tool_result name="read_file">\ntwo\n</tool_result>',
		});
	});
});
