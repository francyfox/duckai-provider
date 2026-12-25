import { once } from "node:events";
import http2 from "node:http2";
import { ORIGIN } from "./duckai.constants";

const RESPONSE_TIMEOUT_MS = 20_000;
const IDLE_SESSION_MS = 15_000;

export interface TransportRequest {
	method?: "GET" | "POST";
	headers: Record<string, string>;
	body?: string;
	signal?: AbortSignal;
}

export interface TransportResponse {
	status: number;
	header(name: string): string | undefined;
	text(): Promise<string>;
	body: AsyncIterable<string>;
}

export type Transport = (url: string, request: TransportRequest) => Promise<TransportResponse>;

let session: http2.ClientHttp2Session | undefined;

function dropSession() {
	session?.close();
	session = undefined;
}

function connect() {
	if (!session || session.closed || session.destroyed) {
		session = http2.connect(ORIGIN);
		session.on("error", dropSession);
		session.setTimeout(IDLE_SESSION_MS, dropSession);
	}
	return session;
}

/** duck.ai answers 418 to HTTP/1.1, so everything goes over one HTTP/2 session. */
export const http2Transport: Transport = async (url, { method = "GET", headers, body, signal }) => {
	signal?.throwIfAborted();
	const { pathname, search } = new URL(url, ORIGIN);
	const stream = connect().request({ ":method": method, ":path": pathname + search, ...headers });
	// Failures surface through the response wait or the body iterator.
	stream.on("error", () => {});

	const abort = () => stream.close(http2.constants.NGHTTP2_CANCEL);
	signal?.addEventListener("abort", abort, { once: true });
	stream.once("close", () => signal?.removeEventListener("abort", abort));
	stream.end(body);

	let head: http2.IncomingHttpHeaders;
	try {
		[head] = await once(stream, "response", {
			signal: AbortSignal.timeout(RESPONSE_TIMEOUT_MS),
		});
	} catch (error) {
		stream.close(http2.constants.NGHTTP2_CANCEL);
		dropSession();
		signal?.throwIfAborted();
		throw error;
	}

	stream.setEncoding("utf8");
	return {
		status: Number(head[":status"]),
		header: (name) => head[name]?.toString(),
		body: stream,
		async text() {
			let text = "";
			for await (const chunk of stream) text += chunk;
			return text;
		},
	};
};
