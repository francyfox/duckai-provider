# headless-duckapi: архитектура и ключевые моменты

Документ описывает проект в состоянии коммита `7c06fc3` (версия 1.4.3, DuckWatch 0.15), после которого код удалён из рабочего дерева. Вернуть файл или всё дерево можно из git:

```bash
git show 7c06fc3:bot/lib/duckai.js      # посмотреть файл
git checkout 7c06fc3 -- .               # восстановить всё (docs/ не затрагивается)
```

Репозиторий: <https://github.com/golaso024/headless-duckapi>. Лицензия MIT. Протокол изначально портирован из [aurora-develop/Duck2api](https://github.com/aurora-develop/Duck2api) (Go).

## 1. Что это

Клиент бесплатных моделей [duck.ai](https://duck.ai) без API-ключа и аккаунта, без headless-браузера. Одно ядро на чистом JS и четыре оболочки над ним:

| Оболочка | Точка входа | Что даёт |
|---|---|---|
| OpenAI-совместимый API | `api.js` | chat completions (stream и non-stream), модели, TTS-прокси |
| Telegram-бот | `app.js` | живой стриминг, `/img`, фото, веб-поиск, `/stats`, история в SQLite |
| Терминальный CLI | `cli.js` | стриминг, `/duo` (две модели), `/img`, `Esc`, очередь ввода |
| Wear OS / Android | `duckwatch/` | ядро на устройстве в QuickJS, APK около 1.1 МБ |

```text
  Telegram Bot API        HTTP-клиенты        терминал          часы/телефон
        │                      │                  │                   │
  app.js + bot/handlers      api.js             cli.js        duckwatch (Java + JNI)
        │                      │                  │                   │
  platform/sdk (api, db)       └────────┬─────────┘           QuickJS + OkHttp
        └──────────────────────────────►│◄────────────────────────────┘
                              bot/lib/duckai.js
                       (протокол, солвер, транспорт, кэш)
                                        │  HTTP/2
                                     duck.ai
```

Стек: Node ≥ 22.5 (ESM, встроенный `node:sqlite`), runtime-зависимостей нет; `better-sqlite3` только как опциональный фоллбэк.

## 2. Ядро: `bot/lib/duckai.js`

Единственный источник истины по протоколу (около 1700 строк, 0 зависимостей). Публичное: `chat()`, `getModels()`, `getToken()`, `getFeMeta()`, `solveChallenge()`, `buildBrowserMock()`, `setFallbackFetch()`.

### 2.1. Последовательность запроса

1. `GET https://duck.ai/`: из HTML берутся `data-version-tag` и `data-version-sha` (это `x-fe-version`) и URL бандла `entry.duckai.<hash>.js`.
2. Скачивается сам бандл, в нём находятся два места вызова (`stack:<id>(new Error)` и `new Error("jsa_evaluation_timeout")`), из их смещений собирается `meta.stack`.
3. `GET /duckchat/v1/status` с `x-vqd-accept: 1`: в заголовке `x-vqd-hash-1` приходит base64 с обфусцированным JS-челленджем.
4. Челлендж исполняется через `new Function` внутри мока браузера. Ответ: каждый `client_hashes` хэшируется SHA-256 → base64, в `meta` добавляются `origin`, `stack`, `duration`; всё в JSON → base64.
5. `POST /duckchat/v1/chat` с этим токеном в `x-vqd-hash-1`, ответ идёт SSE-потоком.
6. Список моделей: `GET /duckchat/v1/models`; поле `entityHasAccess` означает, доступна ли модель бесплатно.

### 2.2. Что критично для антибота

Это самые хрупкие места: duck.ai меняет защиту, и ломается именно здесь.

- **Только HTTP/2.** HTTP/1.1 получает `418 ERR_BN_LIMIT` даже с правильным токеном. В Node ядро само использует `node:http2` с постоянной сессией. **Если передан свой `fetchFn`, он используется как есть.** Так бот однажды начал ловить 418, передавая `sdk.fetch` (undici, H1).
- **Заголовки согласия**: `x-duckai-consent-purposes`, `x-duckai-response-id`, `x-duckai-continuation`, `x-duckai-tool-approval`. Без них `418 ERR_CHALLENGE`.
- Прочее: `x-fe-version`, `x-fe-signals` (имитация журнала событий), `x-ddg-journey-id`, `cookie: dcm=3`, UA и `sec-ch-ua` от Chrome 149 (`CHROME_MAJOR`).
- **`meta.stack` проверяется по живому бандлу**, а он передеплоивается раз в несколько часов. Захардкоженный `STACK` только запасной вариант.
- **Мок браузера** (`buildBrowserMock`): свой HTML5-парсер фрагментов (балансировка тегов, `<p>`), обход `querySelector`, конструктор с именем `NodeList`, `[object Window]`, `getComputedStyle`, SHA-256 в `crypto.subtle`, скрытый iframe `#jsa` за экраном с CSP-meta. Размеры элементов ненулевые (24×22). Комментарий в шапке файла про нулевые размеры устарел: он от версии v4.
- `(function(){return this})()` в тексте челленджа переписывается на `window`.
- Если солвер упал, отправляется отладочный «fallback»-токен; в логе это `fallback=true` и значит, что мок отстал от челленджа.
- Тело чата: `durableStream` с RSA-OAEP ключом (генерируется и кэшируется на 10 мин, есть запасной JWK), `metadata.toolChoice` (`WebSearch`, `GenerateImage`), `content` пользователя как массив typed parts.

### 2.3. Кэш

| Что | TTL | Ключ в store |
|---|---|---|
| токен челленджа | 9 мин | `duckai_token` |
| fe-метаданные | 25 мин | `duckai_fe_meta` |

Два уровня: L1 в памяти (отдельно на каждый `fetchFn`) и опциональный L2 `store` с интерфейсом `get(key)` / `set(key, val|null)`. Параллельные холодные запросы склеиваются в один (single-flight). Если `duck.ai/` недоступен, берутся старые fe-метаданные из store без учёта TTL.

### 2.4. Ошибки и повторы

| Ответ | Реакция |
|---|---|
| 429 | сразу ошибка с `retryAfter` (повторы только прод удлиняют блокировку; `DUCKAI_RETRY_429=1` включает их) |
| 418 | сбросить токен, повторить (до `maxRetries` = 3) |
| 401/403/404/451 на status | без повторов |
| 400 | понизить effort `medium → low → none`, затем один раз отбросить историю и оставить последнее сообщение |
| ошибка внутри SSE при 200 | исключение с `status`/`code` |
| abort | пробрасывается без повторов и без сброса токена |

451 `no x-vqd-hash-1 header` означает геоблокировку исходящего IP.

### 2.5. Прочее

- Картинки: события `generate-image` (title, partial, success с `b64Image`). Тогда `chat()` возвращает `{text, image}`, иначе просто строку.
- **JPEG на входе duck.ai отвергает** (400). `imgconv.js` перекодирует в PNG на чистом JS (вендоренные `jpegdec.js` и `pakodef.js`), со сжатием до 1024 px.
- UTF-8 декодируется со state между чанками (`createChunkDecoder`).

## 3. API: `api.js`

`node api.js` (сервер) или `node api.js models`.

| Эндпоинт | Назначение |
|---|---|
| `GET /`, `/health` | статус, healthcheck |
| `GET /v1/models`, `/v1/models/:id` | только бесплатные модели, кэш 10 мин, статический фоллбэк |
| `POST /v1/chat/completions` | чат |
| `POST /v1/audio/speech` | прокси в Piper/Kokoro (`PIPER_URL`), ответ `audio/wav` |
| `GET /v1/audio/voices` | список голосов TTS-сервера |

Расширения запроса: `reasoning_effort`, `web_search: true`, `image: true` (ответ в `message.images`), `audio: true` (только non-stream: `audio_b64` в том же ответе), `audio_voice`.

Решения, которые стоит сохранить при переписывании:

- **`system` и `developer` вклеиваются в первое user-сообщение**: duck.ai отвечает на `system` ошибкой 400.
- **Подбор модели**: точный id → подстрока → семейство (gpt, claude, mistral, gemma, oss), так что `gpt-4o-mini` не падает. `PREFERRED_MODELS` задаёт порядок: флагманы есть в списке, но анониму часто недоступны.
- **Фоллбэк модели** при `ERR_MODEL_RESTRICTED` / `UNAVAILABLE` на соседнюю из семейства; отказавшая уходит в конец на 5 мин. `STRICT_MODELS=1` отключает алиасы, фоллбэк и подгонку effort.
- **SSE-заголовки задерживаются до первой дельты**, чтобы ошибки до начала потока уходили настоящими 429/400/502. Отключение клиента прерывает запрос (`res.on('close')`).
- Защита от SSRF для внешних `image_url`, лимиты 16 МБ на картинку и 32 МБ на тело.
- Ключи `API_KEY` / `API_KEYS` (Bearer или `x-api-key`), token bucket на ключ (`RATE_LIMIT_RPM`, 30). **Без ключей сервер открыт и без лимита**, слушает `0.0.0.0`.
- `usage` оценочный (длина / 4); `temperature`, `max_tokens` игнорируются.
- `api-store.js`: отдельная `DATA_DIR/duck-api.db` (таблица `kv`), включается `DATA_DIR` или `PERSIST_TOKENS=1`.

## 4. Telegram-бот: `app.js` + `bot/`

Порт бота с Telegram Serverless: код в `bot/` написан под облачный модуль `sdk`, а `platform/sdk/` реализует его на VPS:

- `api`: Proxy, любой метод превращается в одноимённый метод Bot API, `InputFile` уходит multipart-ом;
- `db` (`sdk/db`): мини-ORM в стиле Drizzle поверх SQLite (только нужное боту подмножество), файл `DATA_DIR/duck.db`.

`app.js`: миграция схемы, long polling (сначала `deleteWebhook`), апдейты идут параллельно по разным чатам и **последовательно внутри чата**, при остановке ждёт активные чаты до 25 с. CLI: `setup`, `config list|get|set|del`.

| Модуль | Назначение |
|---|---|
| `handlers/message.js` | команды, чат, фото, `/img` |
| `handlers/callback_query.js`, `my_chat_member.js` | инлайн-кнопки, добавление/блокировка |
| `lib/reply.js` | одно редактируемое сообщение (не чаще 1 раза в секунду, перенос после 3600 символов), markdown → Telegram HTML, вырезание `<citation>` |
| `lib/settings.js` | настройки чата, список моделей, `LEGACY_MODEL_MAP` для переименованных |
| `lib/metrics.js` | `/stats` (админы из `ADMIN_IDS`) |
| `lib/botsetup.js`, `avatar.js` | описание, команды, аватар при первом запуске |
| `endpoints/settings.js` | бэкенд Mini App (`POST /api/settings`, проверка `initData` по HMAC) |

Таблицы: `chats` (модель, effort, веб-поиск), `messages` (история, вместо фото только заглушка), `config`, `users`, `stats_daily`, `duck_daily`. Настройки `/img` в `config`: `img_enabled`, `img_model` (по умолчанию `gpt-6-luna`), `img_daily_limit`.

Фронтенд Mini App (`web/`) удалён из репозитория ещё раньше: эндпоинт остался, статика отдавала 404.

## 5. CLI: `cli.js`

`--model`, `--web`, `--proxy`. Команды: `/model`, `/web`, `/effort`, `/img` (в `./out` или `DUCK_CLI_OUT`), `/duo`, `/duomodel`, `/reset`, `/help`, `/exit`. История в памяти (12 сообщений). `/duo` спрашивает два семейства (GPT и Claude) на одном решённом челлендже.

## 6. Прокси: `bot/lib/proxyfetch.js`

`PROXY_URL` = `http(s)://` (CONNECT) или `socks5://` (например, Cloudflare WARP на `127.0.0.1:40000`). Fail-closed: без прямого фоллбэка, DNS резолвит прокси, креды не логируются. Работает в `cli.js` и `api.js`.

**Известное ограничение:** прокси-транспорт говорит по HTTP/1.1, поэтому с ним возможны 418 (см. 2.2). README этого не упоминал, отмечено только в CHANGELOG.

## 7. DuckWatch: `duckwatch/`

Android / Wear OS (minSdk 26), без Gradle. Два режима:

- **LOCAL**: тот же `duckai.js` исполняется в QuickJS `2026-06-04` внутри `libduckjs.so` (arm64-v8a, armeabi-v7a).
- **SERVER**: любой OpenAI-совместимый сервер, опционально Duo TTS (текст и WAV за один запрос).

Мост (`duckjs.c` + `DuckJS.java`): JS-glue подменяет `fetch` и таймеры, запросы складываются в очередь, Java забирает их `nativePoll`, выполняет через **OkHttp (HTTP/2)** и возвращает `nativeResolve`. Всё передаётся в base64. Кэш ядра сохраняется в `SharedPreferences` через виртуальный URL `https://duckwatch.local/__store__`.

Щадящий режим для IP: пауза 3 с между запросами, откат 30–300 с после 429, `maxRetries` 1, история до 6 сообщений / 1200 символов.

Остальное: `MainActivity.java` (UI, голосовой ввод, настройки), `TtsClient.java` (системный TTS, Piper/Kokoro, ElevenLabs, Fish Audio), `SetupServer.java` + `QrLite.java` (настройка с телефона по QR и PIN), `L.java` (RU/EN).

Сборка: `setup-toolchain.sh` (скачивает build-tools, NDK r27c, QuickJS, jar-ы с проверкой SHA-256) → `build_duckjs.sh` → `build_duckwatch.sh` (копирует `duckai.js` в assets). Особенности: `-lm`, выравнивание ELF 16 КБ (Android 15+), OkHttp 3.14.9 оставлен намеренно, чтобы не тянуть Kotlin. Постоянный ключ подписи берётся из `KEYSTORE_FILE` или секрета `DUCKWATCH_KEYSTORE_B64`; без него генерируется временный, и обновление поверх установленного APK не встанет.

## 8. Деплой и CI

- Docker: `node:24-slim`, по умолчанию `app.js`; API: `docker compose --profile api up -d --build headless-duckapi-api` (порт 8081). Образ: `ghcr.io/golaso024/headless-duckapi`.
- systemd-юнит `duckai.service`, для HTTPS Caddy как reverse proxy на 8081.
- GitHub Actions: `docker-publish` (тесты → образ) и `duckwatch-apk` (сборка APK, релиз по тегу `duckwatch-v*`).
- Тесты: `npm test` (orm, http, api, image, duckai, store).

| Переменная | Назначение |
|---|---|
| `BOT_TOKEN`, `ADMIN_IDS` | бот |
| `PORT` (8080), `API_PORT` (8081) | порты |
| `DATA_DIR`, `PERSIST_TOKENS` | хранилище |
| `API_KEY`, `API_KEYS`, `RATE_LIMIT_RPM` | доступ к API |
| `STRICT_MODELS` | строгий выбор модели |
| `PROXY_URL` | прокси |
| `PIPER_URL` | TTS (по умолчанию `http://127.0.0.1:5000`) |
| `DUCKAI_NO_H2`, `DUCKAI_RETRY_429` | отладка транспорта и повторов |

## 9. Telegram Serverless не подходит

Проверено в декабре 2026 (`@tgcloud/cli` 0.3.0): `eval` / `new Function` и `WebAssembly.compile` запрещены, лимиты 1 с CPU и 3 с wall. Челлендж исполнить нельзя. Старый облачный вариант лежит в ветке `cloud-design`.

## 10. Известные проблемы и что проверять при поломке

- По CHANGELOG 1.4.2 часть запросов получала 418 даже с решённым челленджем: в новом бандле есть поток `auth/authorize → auth/token → auth/callback`, который солвер не повторяет.
- Списки моделей захардкожены в трёх местах (`api.js`, `bot/lib/settings.js`, `DuckJS.java`) и быстро устаревают.
- При массовом 418 проверять по порядку: транспорт действительно H2 → `fallback=` в логе солвера → `meta.stack` из живого бандла → набор заголовков по свежему запросу настоящего фронтенда.
