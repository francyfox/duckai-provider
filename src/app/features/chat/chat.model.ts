import { t } from "elysia";

export const completionBody = t.Object({
	model: t.Optional(t.String()),
	messages: t.Array(
		t.Object({
			role: t.String(),
			content: t.Optional(t.Unknown()),
			tool_calls: t.Optional(
				t.Union([
					t.Array(
						t.Object({
							id: t.Optional(t.String()),
							function: t.Optional(
								t.Object({ name: t.Optional(t.String()), arguments: t.Optional(t.String()) }),
							),
						}),
					),
					t.Null(),
				]),
			),
			tool_call_id: t.Optional(t.String()),
		}),
		{ minItems: 1 },
	),
	tools: t.Optional(
		t.Array(
			t.Object({
				type: t.String(),
				function: t.Object({
					name: t.String(),
					description: t.Optional(t.String()),
					parameters: t.Optional(t.Unknown()),
				}),
			}),
		),
	),
	tool_choice: t.Optional(t.Unknown()),
	stream: t.Optional(t.Boolean()),
	stream_options: t.Optional(t.Object({ include_usage: t.Optional(t.Boolean()) })),
	reasoning_effort: t.Optional(t.Union([t.String(), t.Null()])),
	web_search: t.Optional(t.Boolean()),
});
