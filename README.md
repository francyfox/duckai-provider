# duckai-provider

Serverless OpenAI-compatible API over the free [duck.ai](https://duck.ai) models.
Elysia 2 (release candidate), Biome, Vercel Functions on the Bun runtime.

## Deploy to Vercel

```bash
bun install
vercel link
openssl rand -hex 32            # your token
vercel env add API_TOKEN production
vercel deploy --prod
```

Several tokens can be given, separated by commas. Without `API_TOKEN` every `/v1`
request is refused with 503. If Vercel Deployment Protection covers the URL, API
clients are stopped before they reach the service.

## Use

Base URL `https://<project>.vercel.app/v1`, API key = your token.

```bash
curl https://<project>.vercel.app/v1/chat/completions \
  -H "authorization: Bearer $API_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"model":"claude-haiku-5-5","stream":true,"messages":[{"role":"user","content":"Hi"}]}'
```

| Endpoint                    |                                 |
| --------------------------- | ------------------------------- |
| `GET /`                     | health check, no token          |
| `GET /v1/models`            | free models available right now |
| `GET /v1/models/:id`        | one model                       |
| `POST /v1/chat/completions` | chat, with or without `stream`  |

Model selection: an exact id from `/v1/models`, or a similar name (`gpt-4o-mini`
resolves to a current GPT). Without `model`, `DEFAULT_MODEL` is used.

Extra fields: `reasoning_effort`, `web_search: true`. Images are accepted as
base64 `data:` URLs only.

## Telegram bot

Set `TG_TOKEN` and `TG_ALLOWED_IDS` (comma-separated user ids) on the server,
deploy, then point the bot at it:

```bash
bun --env-file=.env.production.local src/webhook.ts https://<project>.vercel.app
```

A user who is not listed gets their id in reply. Text and photos are answered,
with the markdown rendered and the answer streamed. `/img` (or "нарисуй …")
draws. `/model`, `/web` and `/reset` are also buttons under the input field.

Set `REDIS_URL` (or `KV_URL`) to keep the history and the chosen model. Without
it they live in the memory of the function instance and are lost when it
restarts.

## Limits

- `temperature`, `max_tokens` and other unlisted fields are ignored.
- About 16,000 characters of conversation fit; more is refused with
  `context_length_exceeded`. Coding agents usually send more than that.
- `tools` are emulated through the prompt: duck.ai has no function calling, and
  a model may answer in text instead of calling.
- `usage` is an estimate.
- No rate limiting: caches and counters would be per instance.
- Vercel caps a request body at 4.5 MB and a response at 300 s by default.
- duck.ai limits by IP and blocks some regions. A 429 or 451 on Vercel while
  local runs work points there; try another function region.
- No proxy support.

## Develop

```bash
cp .env.example .env    # set API_TOKEN
bun run dev             # http://localhost:3000
bun run verify          # lint, types (bun check), tests
```

## Layout

Angular-style: files are named by role (`*.controller.ts`, `*.service.ts`,
`*.guard.ts`), tests sit next to them as `*.spec.ts`, and each folder exports
through its `index.ts`.

```text
src/index.ts          Vercel entrypoint
src/app/app.ts        composition: auth, errors, controllers
src/app/core/         duck.ai client and challenge solver, auth, errors
src/app/features/     chat, models
src/app/shared/       image conversion
```

The client is a TypeScript rewrite of the one in headless-duckapi (commit
`7c06fc3`). The browser mock in `core/duckai/challenge` is fingerprinted by
duck.ai: after changing it, run the tests and then a real request. How the
protocol works and what usually breaks: [docs/duckapi.md](docs/duckapi.md).

`#app` and `#app/*` (the `imports` field of `package.json`) point at the
`index.ts` files under `src/app`. Vercel does not follow them while packing the
function, so every module must also be reachable by a relative import.

## License

[Unlicense](LICENSE). Code ported from headless-duckapi keeps its MIT notice, see
[NOTICE](NOTICE).
