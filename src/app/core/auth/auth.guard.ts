import { createHash, timingSafeEqual } from "node:crypto";
import { ApiError } from "#app/core/errors";

const digest = (value: string) => createHash("sha256").update(value).digest();

export function parseTokens(raw: string | undefined): string[] {
	return (raw ?? "")
		.split(",")
		.map((token) => token.trim())
		.filter(Boolean);
}

/** Returns why the request must be rejected, or null when the token is valid. */
export function checkToken(request: Request, tokens: string[]): ApiError | null {
	// Fail closed: a public URL without a token would be an open proxy.
	if (tokens.length === 0) {
		return new ApiError(503, "API_TOKEN is not configured on the server", "api_error");
	}

	const header = request.headers.get("authorization") ?? "";
	const given = header.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
	if (given) {
		const hash = digest(given);
		if (tokens.some((token) => timingSafeEqual(hash, digest(token)))) return null;
	}

	return new ApiError(
		401,
		"invalid or missing token (Authorization: Bearer <token>)",
		"authentication_error",
		"invalid_api_key",
	);
}
