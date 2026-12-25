import { describe, expect, test } from "bun:test";
import cases from "./solver.fixture.json";
import { solveChallenge } from "./solver.service";

const decode = (token: string) => JSON.parse(Buffer.from(token, "base64").toString("utf8"));

// Real duck.ai challenges with answers recorded from the client that passed live.
describe("solveChallenge", () => {
	test.each(cases.map((item, i) => [i, item] as const))(
		"case %p",
		async (_, { challenge, solved }) => {
			const { token, fallback } = await solveChallenge(challenge);
			expect(fallback).toBe(false);

			const answer = decode(token);
			delete answer.meta.duration;
			expect(answer).toEqual({ ...solved, meta: { ...solved.meta, stack: answer.meta.stack } });
		},
	);

	test("reports a script that throws", async () => {
		const challenge = Buffer.from("(function(){ throw new Error('boom') })()").toString("base64");
		const { token, fallback } = await solveChallenge(challenge);
		expect(fallback).toBe(true);
		expect(Buffer.from(token, "base64").toString()).toContain("::boom::");
	});
});
