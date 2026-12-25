import { Elysia } from "elysia";
import { ApiError, type DuckModel } from "../../core";

const toResponse = (model: DuckModel) => ({
	id: model.id,
	object: "model",
	created: 0,
	owned_by: model.provider ?? "duck.ai",
	name: model.name,
	supports_image: model.image,
	reasoning_efforts: model.efforts,
});

export const modelsController = (models: () => Promise<DuckModel[]>) =>
	new Elysia()
		.get("/v1/models", async ({ set }) => {
			set.headers["access-control-allow-origin"] = "*";
			return { object: "list", data: (await models()).map(toResponse) };
		})
		// Wildcard because ids may contain a slash (tinfoil/gpt-oss-120b).
		.get("/v1/models/*", async ({ params, set }) => {
			set.headers["access-control-allow-origin"] = "*";
			const id = decodeURIComponent(params["*"]);
			const model = (await models()).find((item) => item.id === id);
			if (!model) {
				throw new ApiError(
					404,
					`model not found: ${id}`,
					"invalid_request_error",
					"model_not_found",
				);
			}
			return toResponse(model);
		});
