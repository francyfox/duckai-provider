import { ApiError, type DuckModel } from "../../core";

const CACHE_TTL_MS = 10 * 60 * 1000;

// duck.ai lists flagships that anonymous users cannot call, so order matters.
const PREFERRED = [
	"gpt-5.4-mini",
	"gpt-6-luna",
	"claude-haiku-5-5",
	"mistral-small-2603",
	"tinfoil/gemma4-31b",
	"tinfoil/gpt-oss-120b",
];

const FAMILIES: [family: string, pattern: RegExp][] = [
	["gpt-oss", /oss/],
	["gpt", /gpt|openai|^o\d/],
	["claude", /claude|anthropic/],
	["mistral", /mistral/],
	["gemma", /gemma/],
];

const familyOf = (id: string) => FAMILIES.find(([, pattern]) => pattern.test(id))?.[0];

const rank = (model: DuckModel) => {
	const index = PREFERRED.indexOf(model.id);
	return index === -1 ? PREFERRED.length : index;
};

/** Live list of free models, cached per warm instance. */
export function createModelCache(load: () => Promise<DuckModel[]>) {
	let cached: DuckModel[] = [];
	let loadedAt = 0;

	return async (): Promise<DuckModel[]> => {
		if (cached.length > 0 && Date.now() - loadedAt < CACHE_TTL_MS) return cached;

		try {
			const models = (await load()).filter((model) => model.free);
			if (models.length === 0) throw new Error("duck.ai returned no free models");
			cached = models.sort((a, b) => rank(a) - rank(b));
			loadedAt = Date.now();
		} catch (error) {
			// A stale list is better than none.
			if (cached.length === 0) throw error;
		}
		return cached;
	};
}

/** Exact id first, then the best model of the same family (gpt-4o-mini -> a current GPT). */
export function resolveModel(requested: string, models: DuckModel[]): DuckModel {
	const query = requested.trim().toLowerCase();
	const family = familyOf(query);
	const model =
		models.find((item) => item.id.toLowerCase() === query) ??
		(family ? models.find((item) => familyOf(item.id) === family) : undefined);

	if (!model) {
		const available = models.map((item) => item.id).join(", ");
		throw new ApiError(
			404,
			`model not found: ${requested}. Available: ${available}`,
			"invalid_request_error",
			"model_not_found",
		);
	}
	return model;
}

/** Clamps the requested reasoning effort to what the model supports. */
export function resolveEffort(requested: string | null | undefined, model: DuckModel): string {
	const { efforts } = model;
	const fallback = efforts.includes("none") ? "none" : (efforts[0] ?? "none");
	if (!requested) return fallback;
	if (efforts.includes(requested)) return requested;
	if (["minimal", "none", "low"].includes(requested)) return efforts[0] ?? fallback;
	if (["medium", "high", "xhigh"].includes(requested)) return efforts.at(-1) ?? fallback;
	throw new ApiError(400, `unsupported reasoning_effort: ${requested}`);
}
