# chat-dob bridge app

Deployable Cloudflare Worker for a chat-dob bridge: Hono JSON API, log UI,
QR pairing page, webhook management, R2 media streaming, media Workflow,
Corpus export/Conversion Workflow, and AI Search Corpus Index routes. Runs
the WhatsApp driver (`WaBridge`) and the Telegram MTProto driver (`TgBridge`)
side by side; `BRIDGE_DRIVER` only picks the default for generic routes.
Clone-and-deploy; no credentials are baked in.

> WhatsApp (and Telegram) bridges use unofficial client libraries against
> personal accounts. Accounts can be limited or banned. Use only your own
> accounts, keep `BRIDGE_TOKEN` secret, and do not expose the Worker without
> it.

## Setup

Preferred entry point is the repo Taskfile:

```sh
task setup          # install, build the SDK, run scripts/bootstrap.mjs
task dev            # wrangler dev in apps/bridge
task pair           # start the bridge and show pairing status
task deploy         # build and deploy the Worker
```

Manual equivalent:

```sh
bun install
bun run --filter @rusintez/chat-dob build
node apps/bridge/scripts/bootstrap.mjs
cd apps/bridge && bunx wrangler r2 bucket create chat-dob-media
cd apps/bridge && bunx wrangler r2 bucket create chat-dob-corpus
cd apps/bridge && bunx wrangler dev
```

`scripts/bootstrap.mjs` writes `apps/bridge/.dev.vars` from
`.dev.vars.example` with a random `BRIDGE_TOKEN` when one is missing and
leaves an existing token alone. For production set it as a secret:

```sh
cd apps/bridge && bunx wrangler secret put BRIDGE_TOKEN
```

When `BRIDGE_TOKEN` is unset the API is open (local dev only); both the
`/status` JSON and this README warn about that. Set a token before exposing
the Worker.

### Telegram deployment

Both DO bindings exist in the config and both drivers can run at the same
time. Provide app credentials from <https://my.telegram.org> as secrets:

```sh
cd apps/bridge
bunx wrangler secret put TG_API_ID
bunx wrangler secret put TG_API_HASH
# optional: bunx wrangler secret put TG_PASSWORD
```

Session import, group creation, text/media send, media download and DO restart
reconnect have been verified live; QR/phone/2FA login and inbound messages from
other accounts are still unverified. Use a spare account first.

Both drivers are first-class APIs: `/api/whatsapp/*` and `/api/telegram/*`
always target that driver, independent of deployment config. Corpus and RAG
routes follow the same rule, so search/ask and exports are scoped to that
Tenant (from `BRIDGE_ID`) and Driver. The legacy flat
routes (`/status`, `/start`, `/send`, ...) default to `BRIDGE_DRIVER` (`wa` in
the shipped config) and can be pointed at a driver per request:

- header `x-chat-dob-driver: wa|tg`
- query `?driver=wa|tg`
- `createBridgeClient({ baseUrl, token, driver: "tg" })` from the SDK

## Pairing

WhatsApp (default driver):

- Open `/qr` or `/log`, paste the token, save it (kept in `localStorage`),
  then press Start.
- `/qr` polls `/status` and renders `/qr.svg` with the `Authorization`
  header; scan the code from WhatsApp > Linked devices.
- `/log` shows the event log, chat selector, message reader, send box,
  kind filter, and pause checkbox.

Telegram (`/qr?driver=tg`, or set `BRIDGE_DRIVER=tg`):

- `/qr` shows the Telegram QR code from `/telegram/login/status`, and asks
  for the 2FA password when the login reaches that phase.
- To migrate an existing `tgcli`/Telethon/GramJS login instead of scanning a
  QR, POST its string session to `/telegram/session/import`. The string is a
  credential: send it only over HTTPS to your own Worker; the bridge stores
  only the derived mtcute session rows in DO SQLite.
- Or drive login by API (all require the bearer token):

```sh
curl -X POST "$URL/telegram/login/phone" -H "Authorization: Bearer $BRIDGE_TOKEN" \
  -H 'content-type: application/json' -d '{"phone":"+15551234567"}'
curl -X POST "$URL/telegram/login/code" -H "Authorization: Bearer $BRIDGE_TOKEN" \
  -H 'content-type: application/json' -d '{"code":"12345"}'
curl -X POST "$URL/telegram/login/password" -H "Authorization: Bearer $BRIDGE_TOKEN" \
  -H 'content-type: application/json' -d '{"password":"..."}'
```

## Routes

All JSON routes require `Authorization: Bearer <BRIDGE_TOKEN>` when set.

Per-driver API: every endpoint exists under `/api/whatsapp/*` and
`/api/telegram/*` and always targets that driver:

- `GET /status`, `GET /qr.svg`
- `GET /pair` (pairing snapshot), `POST /pair` (WhatsApp: start the bridge so
  it emits a QR; Telegram: request a login QR and return login status)
- `POST /start`, `POST /stop`, `POST /signout` (alias of `POST /logout`)
- `GET /messages?limit=&chat=`, `GET /chats?limit=`
- `GET /events?since=&limit=&kinds=a,b&chat=`, `GET /event-log?limit=`
- `POST /send {to,text}`, `POST /edit {to,id,text}`, `POST /delete {to,id}`
- `POST /react {to,id,emoji}`, `POST /read {to,id?}`, `POST /typing {to,on}`
- `GET /media?limit=&chat=`, `GET /media/stats`
- `GET /media/file?chat=&id=` (WhatsApp: streams from R2; Telegram: bounded
  on-demand download decoded to bytes)
- `POST /media/drain {limit?}`, `POST /media/retry {limit?}`
- `GET /media/conversion-stats`, `POST /media/test?mode=whisper|ocr`
- `GET /webhooks`, `POST /webhooks {url,secret,kinds?}`,
  `POST /webhooks/delete {id}`

Corpus and RAG routes (also under `/api/whatsapp/*` and `/api/telegram/*`):

- `POST /corpus/export`, `GET /corpus/status?id=`
- `GET /corpus/object?key=`, `GET /corpus/list?prefix=&cursor=&limit=`
  (keys and prefixes must stay inside `corpus/<tenant>/<driver>/`)
- `POST /rag/setup`, `GET /rag/status`
- `GET /rag/search?q=&chat=&source=&monthFrom=&monthTo=&limit=`
- `GET /rag/ask?q=&chat=&source=&monthFrom=&monthTo=&limit=`
- `POST /rag/index?prefix=`, `GET /rag/index/status?id=`
  (`prefix` must stay inside `corpus/<tenant>/<driver>/`)

Search and ask always filter by the route Tenant and Driver, plus optional
`chat`, `source` (`messages` | `attachments`), and UTC month range. `source`
must be `messages` or `attachments`; months use `YYYY-MM`. Conversion
coverage matches the SDK: `toMarkdown` formats, native text/RTF/PPTX/ODP,
Whisper audio, and OCR fallbacks; video/poll/other are metadata-only.

Telegram extras, under `/api/telegram/*` and as legacy `/telegram/*`:

- `GET /login/status`, `POST /login/qr`, `POST /login/phone {phone}`,
  `POST /login/code {code}`, `POST /login/password {password}`
- `POST /relogin`, `POST /session/import {session}` (GramJS/Telethon string
  session, e.g. from `tgcli`), `POST /group {title,description?}`
- `POST /media/send {to,kind,fileName?,mime?,dataBase64,caption?}`
- Legacy only: `GET /telegram/media?chat=&id=` (same bytes as
  `/api/telegram/media/file`)

Legacy flat routes (`/status`, `/start`, `/send`, ...) remain and resolve the
driver from the `x-chat-dob-driver` header, `?driver=wa|tg`, or
`BRIDGE_DRIVER`. Invalid selector values return 400; unknown `/api/<name>/*`
namespaces return 404 `{ "error": "unknown driver" }`.

Routes are chained Hono sub-apps, so the exported `IAppType` drives a typed
Hono RPC client:

```ts
import { hc } from "hono/client";
import type { IAppType } from "./src/app.ts";

const client = hc<IAppType>("https://your-worker.workers.dev", {
  headers: { authorization: `Bearer ${token}` },
});
const status = await client.api.whatsapp.status.$get();
await client.api.telegram.send.$post({
  json: { to: "tg:-100...", text: "hi" },
});
```

HTML shells (no data embedded; safe to load without a token):

- `GET /` — status, start/stop, token input
- `GET /log` — event log and message tools
- `GET /qr` — QR pairing page

Errors are JSON `{ "error": "..." }`: 400 bad input, 401 unauthorized,
501 unsupported by the driver, 503 bridge unavailable, 500 internal.

Input is validated with Zod schemas (`src/schemas.ts`) through Hono's Standard
Schema validator (`sValidator` from `@hono/standard-validator`). Handlers raise
`assertHttp` (`src/errors.ts`) and the single `onError` boundary in `src/app.ts`
maps thrown errors to `{ error }` responses; unexpected 5xx failures are logged
with method/path only, never body contents or secrets.

## Bindings

- `WA_SYNC` — Durable Object namespace (`WaBridge`, SQLite class)
- `TG_SYNC` — Durable Object namespace (`TgBridge`, SQLite class)
- `MEDIA_BUCKET` — R2 bucket `chat-dob-media`
- `MEDIA_WORKFLOW` — Workflow `chat-dob-media` (`MediaWorkflow`)
- `CORPUS_BUCKET` — R2 bucket `chat-dob-corpus`
- `CORPUS_WORKFLOW` — Workflow `chat-dob-corpus` (`CorpusExportWorkflow`)
- `RAG_WORKFLOW` — Workflow `chat-dob-rag-index` (`RagIndexWorkflow`)
- `AI` — Workers AI binding (Conversions, Whisper, OCR)
- `AI_SEARCH` — AI Search namespace binding (`default`)
- `BRIDGE_DRIVER` — default driver for the legacy flat routes: `wa` (default)
  or `tg`; override per request with `?driver=` or `x-chat-dob-driver`
- `BRIDGE_ID` — legacy name for the Tenant id, default `default`; also the
  Durable Object name for both drivers and the workflow env fallback. Media
  jobs include their owning `tenantId` in the workflow payload, so the
  Workflow reports back to that Tenant and only falls back to `BRIDGE_ID` for
  payloads without one.
- `RAG_INSTANCE_ID`, `RAG_OCR_INSTANCE_ID` — AI Search instance ids (defaults
  `chat-dob-rag`, `chat-dob-rag-ocr`)
- `BRIDGE_TOKEN` — secret, optional in local dev
- `TG_API_ID`, `TG_API_HASH` — secrets for the Telegram driver

## Wrangler alias note

Baileys needs three workerd shims. `wrangler.jsonc` aliases them to the
built SDK package instead of source files:

```jsonc
"alias": {
  "ws": "../../packages/chat-dob/dist/whatsapp/shims/ws.js",
  "lru-cache": "../../packages/chat-dob/dist/whatsapp/shims/lru-cache.js",
  "baileys-core": "../../packages/chat-dob/dist/vendor/baileys-core/index.js"
}
```

After deploying with the AI and AI Search bindings, run `POST /rag/setup`
(authenticated) once to create the Corpus Index and OCR instances. Then
`POST /api/<driver>/corpus/export` writes the Corpus and triggers indexing.

Build the SDK (`bun run --filter @rusintez/chat-dob build`) before
`wrangler dev` or `wrangler deploy`, otherwise those alias targets do not
exist. Consumers of the published package point the same aliases at
`node_modules/@rusintez/chat-dob/dist/...` paths; see the package README.
