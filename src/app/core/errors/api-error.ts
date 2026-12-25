export class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
		readonly type = "invalid_request_error",
		readonly code: string | null = null,
		readonly retryAfter?: number,
	) {
		super(message);
	}
}

export function errorResponse(error: ApiError): Response {
	const headers: Record<string, string> = { "access-control-allow-origin": "*" };
	if (error.retryAfter !== undefined) headers["retry-after"] = String(error.retryAfter);

	const { message, type, code } = error;
	return Response.json({ error: { message, type, code } }, { status: error.status, headers });
}

/** Maps a failure of the duck.ai client to an OpenAI-style error. */
export function upstreamError(cause: unknown): ApiError {
	if (cause instanceof ApiError) return cause;

	const { message, status, retryAfter } = cause as {
		message?: string;
		status?: number;
		retryAfter?: number;
	};
	const text = message ?? String(cause);

	if (status === 418 || status === 429 || /HTTP (418|429)/.test(text)) {
		return new ApiError(
			429,
			`duck.ai is rate-limiting this server (${text})`,
			"rate_limit_error",
			null,
			retryAfter,
		);
	}
	if (status === 400 || /HTTP 400/.test(text)) {
		return new ApiError(400, `duck.ai rejected the request: ${text}`);
	}
	return new ApiError(502, `duck.ai request failed: ${text}`, "api_error");
}
