import { t } from "elysia";

export const completionBody = t.Object({
	model: t.Optional(t.String()),
	messages: t.Array(t.Object({ role: t.String(), content: t.Optional(t.Unknown()) }), {
		minItems: 1,
	}),
	stream: t.Optional(t.Boolean()),
	stream_options: t.Optional(t.Object({ include_usage: t.Optional(t.Boolean()) })),
	reasoning_effort: t.Optional(t.Union([t.String(), t.Null()])),
	web_search: t.Optional(t.Boolean()),
});
