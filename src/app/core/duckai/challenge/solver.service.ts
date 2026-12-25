import { createHash } from "node:crypto";
import { FALLBACK_STACK, ORIGIN, USER_AGENT } from "../duckai.constants";
import { createBrowserMock } from "./browser-mock";

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("base64");

const base64 = (value: string) => Buffer.from(value, "utf8").toString("base64");

/**
 * `(function(){return this})()` yields the real global here instead of the mock
 * window, so the idiom is rewritten to what it means in a browser.
 */
const bindGlobalToWindow = (script: string) =>
	script
		.replace(
			/(?:\(\s*|[!+~-]\s*)?function\s*\(\s*\)\s*\{\s*return\s+this\s*;?\s*\}(?:\s*\))?\s*\(\s*\)\s*\)?/g,
			"(function(){return window;})()",
		)
		.replace(/\(\s*\(\s*\)\s*=>\s*this\s*\)\s*\(\s*\)/g, "(function(){return window;})()");

/** Runs the x-vqd-hash-1 script and builds the token duck.ai expects back. */
export async function solveChallenge(challenge: string, { stack = FALLBACK_STACK } = {}) {
	const script = bindGlobalToWindow(Buffer.from(challenge, "base64").toString("utf8"));
	const started = Date.now();

	try {
		const { window, params } = createBrowserMock(USER_AGENT);
		const run = new Function(...Object.keys(params), `return (${script});`);
		const result = await run.apply(window, Object.values(params));
		if (!Array.isArray(result?.client_hashes))
			throw new Error("challenge returned no client_hashes");

		const { client_hashes, meta, ...rest } = result;
		// A zero duration looks synthetic.
		const duration = Math.max(Date.now() - started, 3 + Math.floor(Math.random() * 30));
		const token = base64(
			JSON.stringify({
				...rest,
				client_hashes: client_hashes.map((value: unknown) => sha256(String(value))),
				meta: { ...meta, origin: ORIGIN, stack, duration: String(duration) },
			}),
		);
		return { token, fallback: false };
	} catch (error) {
		// The same shape the real frontend reports when the script throws.
		const reason = error instanceof Error ? error.message : String(error);
		return { token: base64(`${script}::${reason}::${stack}::${ORIGIN}`), fallback: true };
	}
}
