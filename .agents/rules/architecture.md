# Architecture rules

The contracts below are the shared language between packages. Do not change a
type or method signature in `packages/chat-dob/src/core` without updating every
consumer and test that depends on it, and say so in your report.

## Layers

```mermaid
flowchart LR
  WA[WhatsApp Web] --> D["WhatsAppDriver<br/>src/whatsapp"]
  TG[Telegram MTProto] --> T["TelegramDriver<br/>src/telegram"]
  D --> B["BridgeDO base<br/>src/core/bridge-do.ts"]
  T --> B
  B --> S[(DO SQLite<br/>events/messages/media/webhooks)]
  B -->|HMAC webhooks + cursor pull| C["Chat SDK adapter / pi-durable glue"]
  B -->|HTTP| A["apps/bridge<br/>Hono API + UI"]
```

- `src/core` — transport-agnostic only. No imports from `src/whatsapp`,
  `src/telegram`, `src/chat-sdk`, or `src/agents`. No dependency on `baileys`,
  `@mtcute/*`, `chat`, `agents`, or `@earendil-works/*`.
- `src/whatsapp` — Baileys driver, shims, media decrypt/Workflow, WA event and
  message normalization. May import `src/core`.
- `src/telegram` — MTProto driver (mtcute), session storage, normalization,
  media. May import `src/core`.
- `src/chat-sdk` — Vercel Chat SDK `Adapter` implementation. May import
  `src/core` and type-only from `chat`. Never imports a driver or the app.
- `src/agents` — Cloudflare Agents and `pi-durable` glue. May import `src/core`
  and type-only from `agents` / `@earendil-works/pi-*`. Must not import driver
  internals; it talks to bridges through `IBridgeClient`.
- `apps/bridge` — deployable Worker. Imports the SDK through the package name
  `@rusintez/chat-dob` (workspace), never deep source paths.

## Event log contract

`IBridgeEventDraft` fields: `ts` (unix ms), `kind`, `chat`, `sender`,
`summary` (human log line, max 400 chars), optional `payload` (plain JSON).
`IBridgeEventRow` adds `seq` (SQLite autoincrement). `listEventsPage` returns
`{ events, cursor, hasMore }`; `cursor` is the last delivered seq (or the
requested `since` when empty).

Kind prefixes and required payloads:

- `"message"` — payload must satisfy `IWebhookEventPayload` from
  `core/types.ts`: `{ id, chat, ts, fromMe, sender, kind, body, sentByBridge }`.
  `ts` is unix seconds. `sentByBridge` is true only when the message id is in
  the `outbound` table (recorded by the driver's `send`/`edit`).
- `"message.update"`, `"message.delete"`, `"reaction"`, `"message.media"` —
  payload must include `{ id, chat, sentByBridge }` when known (see
  `parseMessageRef`).
- Everything else (`connection`, `history`, `chat.*`, `contact.*`, `group.*`,
  `receipt`, `presence`, `call`, `creds`, `other`, Telegram equivalents) —
  payload is optional and driver-specific; `summary` is what the UI shows.
- Drivers must not emit one `"message"` event per historical message during a
  history import. History is summarized; per-message events are for live
  updates. Consumers read history through `messages`/`fetchMessages`.

Delivery is at-least-once. Consumers dedupe by `(chat, id)` for messages and by
`seq` for events.

## BridgeDO base

`src/core/bridge-do.ts` owns: schema init, `running`/`phase`/watchdog state,
alarm supervision, status, message/chat/event/media reads, webhook CRUD and
delivery flush, and default unsupported-feature errors. Drivers implement:

- `driverName`, `connectDriver()`, `closeDriver()`, `logoutDriver()`,
  `isDriverPaired()`, `isDriverOpen()`
- optional hooks: `driverActivityAt()`, `driverLastFrameAt()`,
  `driverCapabilities()`, `onOpen()`, `onAlarm()`
- RPC methods: `send`, `edit`, `deleteMessage`, `react`, `markRead`, `typing`,
  `drainMedia`, `retryMedia` (override only what the platform supports and
  declare it in `driverCapabilities()`)

Drivers persist through `this.persistBatch({ events, rows, chats, media })` in
one transaction. Drivers call `this.noteClose(status)` and
`this.stopAfterClose({ status, text })` on terminal closes, and `markOpen()` on
open. Never write raw SQL for tables core already manages; use `core/store.ts`.

Environment variables read by core use the `BRIDGE_*` prefix and are parsed via
`parsePositiveInt`. Driver-specific vars use the driver prefix (`WA_*`, `TG_*`).

## Outbound and echoes

- `send`/`edit` results must call `recordOutbound({ sql, chat, id })` on the DO
  SQLite so later message events carry `sentByBridge: true`.
- User-authored messages from the account owner are stored with `fromMe: true`
  but `sentByBridge: false`. Chat SDK consumers translate `sentByBridge` to
  `isMe`/`isBot`; they must not treat every `fromMe` message as the bot.

## Webhooks and pull

- `subscribe({ url, secret, kinds? })` stores a webhook. `kinds: []` means all
  events. The secret stays in DO SQLite and is never returned by status/list.
- Batches are POSTed as `IBridgeWebhookBatch` JSON with header
  `x-chat-dob-signature: sha256=<hex hmac-sha256(secret, body)>`. Verify with
  `verifyWebhook({ secret, body, signature })` from `core/hmac.ts`.
- Delivery is driven by the alarm (`flushDeliveries`) and kicked immediately
  after storing events (`persistBatch` → `notifySubscribers`). Failures back off
  up to 15 minutes and keep the cursor unchanged.
- Consumers that cannot receive webhooks poll `events({ since })` and persist
  the returned cursor in their own storage.

## Chat SDK adapter rules

- One `Adapter` per bridge/driver pair; `name` matches the thread-id prefix
  (`wa` or `tg`).
- Thread ids: `wa:<bridgeId>:<base64url(chatId)>` and
  `tg:<bridgeId>:<chatId>[:<topicId>]`. `decodeThreadId` must roundtrip and
  throw `ValidationError`-style errors on malformed input.
- `lockScope` is `"channel"` (WhatsApp/Telegram are channel-based platforms).
- Inbound events arrive through `handleWebhook(request)` (verify HMAC, parse
  batch, ack fast) and through `ingest(events)` for RPC/pull use. Dispatch with
  `chat.processMessage(this, threadId, factory, { deduplicate: false })`;
  bridges own dedupe by message id.
- Echo rule: `sentByBridge: true` maps to `isMe: true, isBot: true`; all other
  messages keep `isMe: false` even when `fromMe` is true.
- Capabilities come from `status().capabilities`; unsupported Chat SDK calls
  throw a clear error instead of silently no-oping.
- The adapter must not open sockets or read DO storage itself. It only uses
  `IBridgeClient`.

## Agents / pi-durable glue rules

- `createBridgeInbox({ sql })` persists a cursor in a DO SQLite table it owns
  (`bridge_inbox`). Calling `poll()` returns unacked events and advances only
  after `ack(cursor)`.
- pi-durable storage uses the Cloudflare adapter and a `pi_` prefix when sharing
  DO SQLite; never touch pi tables directly.
- Inbound `kind: "message"` events map to `root.submit({ type: "input", content })`
  only when `fromMe` is false or `sentByBridge` is false; never feed the agent
  its own echo.
- Reply via `IBridgeClient.send({ to: chatId, text })`, not by opening a driver.
- Keep `agents` and `@earendil-works/*` imports inside `src/agents` and as
  optional peers.

## Deployable app and examples

- `apps/bridge` routes map 1:1 to `IBridgeClient` methods. All input is
  validated; all errors return `{ error }` JSON with a correct status. Both
  `WaBridge` and `TgBridge` run side by side and each is a first-class API:
  `/api/whatsapp/*` and `/api/telegram/*` (registered for every driver from one
  route table; `getDriverChoiceOfRoute` maps the path segment). Path selection
  wins over header/query. The legacy flat routes resolve the driver from the
  `x-chat-dob-driver` header (`BRIDGE_DRIVER_HEADER`), `?driver=` query, or
  `BRIDGE_DRIVER` default; an unknown selector returns 400 `{ error: "invalid
  driver" }` and an unknown `/api/<name>/*` namespace returns 404
  `{ error: "unknown driver" }`. Every driver API has `GET/POST /pair`
  (snapshot / start pairing) and `POST /signout` (alias of `/logout`).
  `GET /media/file` is driver-aware (WA streams R2, TG downloads on demand) and
  `GET /qr.svg` renders the driver's QR. Telegram extras
  (`/login/*`, `/relogin`, `/session/import`, `/group`, `/media/send`) are
  registered under `/api/telegram` and legacy `/telegram`.
- `apps/bridge` module boundaries: `app.ts` composes chained Hono sub-apps
  mounted with `.route(...)`; `routes/driver.ts` owns driver-scoped routes,
  `routes/telegram.ts` owns Telegram extras, `routes/media.ts` owns media file
  streaming/download; `http.ts` owns the Hono env/context types and JSON/RPC
  response helpers; `middleware.ts` owns auth-adjacent driver resolution and
  no-store headers; `errors.ts` owns `assertHttp` and error classification;
  `schemas.ts` owns Zod request schemas; `validation.ts` wraps
  `@hono/standard-validator` (`sValidator`) with a standardized 400 hook;
  `utils.ts` owns small byte/SVG helpers. Sub-app factories keep inferred
  return types so `IAppType` preserves the route schema for `hc<IAppType>`
  typed clients (`apps/bridge/tests/typed-client.test.ts`).
- Route handlers and middleware never return ad-hoc error JSON: they validate
  with Zod via `validateJson`/`validateQuery` and throw through `assertHttp`
  (`HTTPException`). `app.ts`'s `onError` classifies every thrown error into
  `{ error }` responses and logs 5xx failures; `notFound` handles unknown
  routes.
- Shared SDK helpers live below the public surface: `core/utils.ts` (value
  guards, internal), `core/payload.ts` (payload and webhook batch parsing),
  `core/qr.ts` (QR SVG rendering). Drivers, adapters and apps import these
  helpers instead of re-declaring them.
- Auth: when `BRIDGE_TOKEN` is set, require `Authorization: Bearer <token>` on
  every route except static UI assets. Never allow `/send`, `/logout`, webhook
  management, or media reads without auth in production.
- `apps/bridge` must never include personal data, phone numbers, or secrets.
- Wrangler configs set `code_update_strategy: { mode: "immediate" }`,
  `nodejs_compat`, and the WhatsApp shim aliases. Consumers use the alias paths
  documented in the package README (`dist/...`), the app uses its workspace
  paths.
- Examples install `@rusintez/chat-dob` as a normal dependency and talk to a
  bridge over HTTP with `createBridgeClient`. They must typecheck and build with
  `wrangler deploy --dry-run` if wrangler is available.

## Security and ethics

- Treat auth tables and message bodies as secrets. Do not log them at info
  level, echo them in status, or return them from unauthenticated routes.
- Defaults must stay web-like: presence subscriptions off, no read receipts on
  WhatsApp unless explicitly enabled, no typing spam, bounded media downloads.
- README and docs must state that WhatsApp/Telegram bridges use unofficial
  user-account APIs, can get accounts limited, and are for the operator's own
  accounts.
