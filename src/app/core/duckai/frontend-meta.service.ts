import { BASE_HEADERS, FALLBACK_STACK, ORIGIN } from "./duckai.constants";
import { DuckError, parseRetryAfter } from "./duckai.error";
import type { Transport } from "./transport.service";

export interface FrontendMeta {
	version: string;
	stack: string;
}

const ENTRY_BUNDLE = /(?:https:\/\/duck\.ai)?\/dist\/duckai-dist\/entry\.duckai\.[a-z0-9]+\.js/i;

const buildStack = (url: string, first: number, second: number) =>
	`Error\nat c (${url}:2:${first})\nat async ${url}:2:${second}`;

/**
 * The backend checks `meta.stack` against the live bundle, which is redeployed
 * every few hours, so the two call sites are located in the current one.
 */
export function stackFromBundle(url: string, source: string): string | undefined {
	const line = source.split("\n")[1] ?? "";
	const call = line.match(/stack:([A-Za-z_$][\w$]*)\(new Error\)/);
	const timeout = line.indexOf('new Error("jsa_evaluation_timeout")');
	if (call?.index === undefined || timeout < 0) return undefined;
	return buildStack(url, call.index + call[1].length + 12, timeout + 51);
}

export async function loadFrontendMeta(request: Transport): Promise<FrontendMeta> {
	const headers = { ...BASE_HEADERS, accept: "text/html" };
	const page = await request(`${ORIGIN}/`, { headers });
	if (page.status !== 200) {
		throw new DuckError(
			`fe-version: HTTP ${page.status}`,
			page.status,
			parseRetryAfter(page.header("retry-after")),
		);
	}

	const html = await page.text();
	const tag = html.match(/data-version-tag="([^"]+)"/)?.[1];
	const sha = html.match(/data-version-sha="([^"]+)"/)?.[1];
	if (!tag || !sha) throw new DuckError("fe-version: metadata not found");

	const version = `${tag}-${sha}`;
	const entry = html.match(ENTRY_BUNDLE)?.[0];
	if (!entry) return { version, stack: FALLBACK_STACK };

	const url = entry.startsWith("http") ? entry : ORIGIN + entry;
	let stack = buildStack(url, 2148124, 1772632);
	try {
		const bundle = await request(url, { headers });
		if (bundle.status === 200) stack = stackFromBundle(url, await bundle.text()) ?? stack;
	} catch {
		// The approximate stack is still worth a try.
	}
	return { version, stack };
}
