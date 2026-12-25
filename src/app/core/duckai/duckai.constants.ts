export const ORIGIN = "https://duck.ai";

const CHROME_MAJOR = "149";

export const USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`;

/** Used when the live bundle cannot be inspected; duck.ai may reject it. */
export const FALLBACK_STACK =
	"Error\nat c (https://duck.ai/dist/duckai-dist/entry.duckai.f14d37dec14426c07b3a.js:2:2349692)\nat async https://duck.ai/dist/duckai-dist/entry.duckai.f14d37dec14426c07b3a.js:2:1974202";

export const BASE_HEADERS = {
	"accept-language": "en-US,en;q=0.9",
	"content-type": "application/json",
	origin: ORIGIN,
	referer: `${ORIGIN}/`,
	"sec-ch-ua": `"Google Chrome";v="${CHROME_MAJOR}", "Chromium";v="${CHROME_MAJOR}", "Not)A;Brand";v="24"`,
	"sec-ch-ua-mobile": "?0",
	"sec-ch-ua-platform": '"Windows"',
	"sec-fetch-dest": "empty",
	"sec-fetch-mode": "cors",
	"sec-fetch-site": "same-origin",
	"user-agent": USER_AGENT,
	"cache-control": "no-store",
	cookie: "dcm=3",
};
