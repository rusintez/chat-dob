# @rusintez/chat-dob

Durable Object chat bridges for Cloudflare — a transport layer for WhatsApp
(Baileys) and Telegram (MTProto / mtcute) with adapters for Vercel Chat SDK,
Cloudflare Agents, and `@earendil-works/pi-durable`.

> Unofficial WhatsApp/Telegram clients. Use only your own accounts, keep
> secrets private, and expect platform rate limits and account-risk controls.
> Nothing here is affiliated with or endorsed by Meta or Telegram.

## Install

From a GitHub Release tarball (pushed by a `vX.Y.Z` tag):

```sh
bun add https://github.com/rusintez/chat-dob/releases/download/v0.4.1/chat-dob-0.4.1.tgz
```

Or from npm when published:

```sh
bun add @rusintez/chat-dob
```

Peer dependencies are optional and only needed for the matching subpath:

- `./chat-sdk` → `chat`
- `./agents` → `agents`, `@earendil-works/pi-durable`, `@earendil-works/pi-ai`

## Entry points

- `.` — runtime-safe core: types, SQLite store helpers, HMAC/verify helpers,
  webhook delivery, `createBridgeClient`, connection policy, `BridgeUnsupportedError`.
- `./client` — typed HTTP client only.
- `./bridge` — `BridgeDO` base class (imports `cloudflare:workers`).
- `./whatsapp` — `WaBridge`, `MediaWorkflow`, shims, normalization helpers.
- `./telegram` — `TgBridge`, login RPC types, session storage, normalization.
- `./rag` — runtime-safe Corpus doc/keys, Attachment Conversion planning and
  native converters (text, RTF, PPTX, ODP, zip), audio/OCR helpers, and AI
  Search config/filter/instance helpers.
- `./rag/workflows` — `CorpusExportWorkflow`, `RagIndexWorkflow`, and workflow
  env/params types (imports `cloudflare:workers`).
- `./chat-sdk` — `createBridgeChatAdapter`, `ChatBridgeAdapter`.
- `./agents` — `createBridgeInbox`, `createBridgeHarness`, bridge tools.
- `./shims/ws`, `./shims/lru-cache` — workerd shims for Baileys aliases.
- `./vendor/baileys-core` — patched Baileys wasm loader (use via Wrangler alias).

The main entry and `./rag` are safe to import from tests and Node/Bun; only
`./bridge`, `./whatsapp`, `./telegram`, and `./rag/workflows` need the Workers
runtime.

## Event and delivery contract

Every live driver update becomes an event row:
`{ seq, ts, kind, chat, sender, summary, payload }`.

- `kind: "message"` — payload is `{ id, chat, ts, fromMe, sender, kind, body,
  sentByBridge }` (unix seconds for `ts`).
- `kind: "message.update" | "message.delete" | "reaction" | "message.media"` —
  payload contains `{ id, chat, sentByBridge }` when known.
- Everything else (`connection`, `history`, `chat.*`, `contact.*`, `group.*`,
  `receipt`, `presence`, `call`, `tg.*`, …) carries driver-specific summaries
  and optional payload.

Read history with `messages({ limit, chat })`; event history is for live
updates and UIs. History imports are summarized, not one event per message.

Consumers:

- Pull: `client.events({ since, limit, kinds, chat })` returns
  `{ events, cursor, hasMore }`; persist `cursor`.
- Push: `POST /webhooks` (or `stub.subscribe({ url, secret, kinds })`) registers
  a webhook. Batches are POSTed as `{ bridgeId, driver, events }` with
  `x-chat-dob-signature: sha256=<hex hmac-sha256(secret, body)>`. Verify with
  `verifyWebhook({ secret, body, signature })`. Delivery is at-least-once,
  retried from the alarm with exponential backoff (max 15 min), and one
  100-event batch per webhook per flush.

Message echoes: `send()` records outbound ids so later events carry
`sentByBridge: true`. `fromMe: true, sentByBridge: false` marks messages the
account owner wrote from their phone/client. Chat SDK consumers map
`sentByBridge` to `isMe`/`isBot`; agents skip those echoes.

## WhatsApp driver

Bind one `WaBridge` DO per Tenant (`BRIDGE_ID` / legacy `bridgeId`).
Requirements:

```jsonc
// wrangler.jsonc (consumer)
{
  "compatibility_flags": ["nodejs_compat"],
  "alias": {
    "ws": "./node_modules/@rusintez/chat-dob/dist/whatsapp/shims/ws.js",
    "lru-cache": "./node_modules/@rusintez/chat-dob/dist/whatsapp/shims/lru-cache.js",
    "baileys-core": "./node_modules/@rusintez/chat-dob/dist/vendor/baileys-core/index.js",
  },
  "rules": [
    { "type": "CompiledWasm", "globs": ["**/*.wasm"], "fallthrough": true },
  ],
  "durable_objects": {
    "bindings": [{ "name": "WA_SYNC", "class_name": "WaBridge" }],
    "code_update_strategy": { "mode": "immediate" },
  },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["WaBridge"] }],
  "r2_buckets": [
    { "binding": "MEDIA_BUCKET", "bucket_name": "chat-dob-media" },
  ],
  "workflows": [
    {
      "name": "chat-dob-media",
      "binding": "MEDIA_WORKFLOW",
      "class_name": "MediaWorkflow",
    },
  ],
  "limits": { "cpu_ms": 300000, "subrequests": 10000 },
}
```

```ts
import { WaBridge, MediaWorkflow } from "@rusintez/chat-dob/whatsapp";

export { WaBridge, MediaWorkflow };
export default { fetch: () => new Response("ok") };
```

Environment:

- `BRIDGE_ALARM_INTERVAL_MS` (default 60000), `BRIDGE_RECONNECT_DELAY_MS`
  (3000), `BRIDGE_STALE_OPEN_MS` (90000), `BRIDGE_CONNECT_TIMEOUT_MS` (45000).
- `WA_FULL_HISTORY=1` downloads FULL history; it must be set before a fresh
  pairing (`POST /logout`, re-pair) to take effect.
- `WA_PRESENCE_SUBSCRIBE=1` enables presence/typing subscriptions (recent 20
  chats, 100 total cap). Off by default to look like a quiet web client.
- `WA_MEDIA_ALARM_LIMIT` (default 50; clamped to 100) media workflows per alarm.
- `BRIDGE_ID` (workflow env fallback; default `default`) is used only when a
  workflow payload has no `tenantId`. Media jobs store the owning tenant id in
  their payload, so callbacks route to the right DO even when one Workflow
  deployment serves several tenants.

Behavior notes: QR pairing is surfaced through `status().qr` (and the app's
`/qr.svg`). The alarm is a watchdog plus recovery loop; Baileys keepalive pings
keep the socket open between alarms. Media streams fetch → AES-CBC decrypt +
HMAC verify → R2 (FixedLengthStream up to WhatsApp's 2 GiB ceiling); expired
CDN responses call `refreshMedia` to ask the phone to re-upload. Stored media
is tenant-scoped: R2 keys are `media/<tenantId>/<chat>/<messageId>.<ext>`
(segments sanitized, up to 100 chars) and deterministic workflow ids hash
`<tenantId>:<chat>:<messageId>`. Defaults keep `markOnlineOnConnect: false`
and do not mark chats read unless `markRead` is called.

## Telegram driver

`TgBridge` runs mtcute as a user account inside a DO. It needs the
`CompiledWasm` rule for `@mtcute/wasm/mtcute.wasm`, `nodejs_compat`, and
secrets from <https://my.telegram.org>:

```jsonc
{
  "compatibility_flags": ["nodejs_compat"],
  "rules": [
    { "type": "CompiledWasm", "globs": ["**/*.wasm"], "fallthrough": true },
  ],
  "durable_objects": {
    "bindings": [{ "name": "TG_SYNC", "class_name": "TgBridge" }],
    "code_update_strategy": { "mode": "immediate" },
  },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["TgBridge"] }],
}
```

```ts
import { TgBridge } from "@rusintez/chat-dob/telegram";
export { TgBridge };
```

Environment: `TG_API_ID`, `TG_API_HASH` (secrets), optional `TG_PASSWORD`,
`TG_MEDIA_MAX_BYTES` (default 10 MiB), `TG_MARK_READ_ON_INBOUND=1` (off by
default). Session/auth keys live only in the DO's SQLite.

Login RPCs on the stub: `loginQr()`, `loginPhone({ phone })`,
`loginCode({ code })`, `loginPassword({ password })`, `loginStatus()`,
`relogin()`, and `importSession({ session })` for migrating a GramJS/Telethon
string session (for example from `tgcli`; treat it as a credential).
`createGroup({ title, description? })` creates a supergroup owned by the
account; `sendMedia({ to, kind, fileName?, mime?, dataBase64, caption? })`
sends a photo/document/video/audio/voice attachment (size capped by
`TG_MEDIA_MAX_BYTES`); `downloadMedia({ chat, id })` returns bounded base64
media. Read receipts and online presence are never sent unless
`markRead`/`typing` is called. History is not backfilled
(`capabilities.history` is false). `apps/bridge` exposes the same login and
Telegram extras over `/api/telegram/*` (legacy `/telegram/*`) whenever
`TG_SYNC` is bound, independent of `BRIDGE_DRIVER`.

Verified live (2026-12-31): GramJS/`tgcli` session import, supergroup creation,
text send/edit/delete/react, photo + document send, media download, local
outgoing persistence and events, and reconnect after a DO restart. Still
unverified live: QR/phone/2FA login, inbound messages from other accounts, and
very large media. Test with a spare account first.

## Corpus and RAG

`./rag` and `./rag/workflows` export a Tenant/Driver-scoped Corpus pipeline.
Workflow deployments need these bindings:

```jsonc
// wrangler.jsonc (consumer)
{
  "r2_buckets": [
    { "binding": "CORPUS_BUCKET", "bucket_name": "chat-dob-corpus" },
  ],
  "workflows": [
    {
      "name": "chat-dob-corpus",
      "binding": "CORPUS_WORKFLOW",
      "class_name": "CorpusExportWorkflow",
    },
    {
      "name": "chat-dob-rag-index",
      "binding": "RAG_WORKFLOW",
      "class_name": "RagIndexWorkflow",
    },
  ],
  "ai": { "binding": "AI" },
  "ai_search_namespaces": [{ "binding": "AI_SEARCH", "namespace": "default" }],
}
```

```ts
import {
  CorpusExportWorkflow,
  RagIndexWorkflow,
} from "@rusintez/chat-dob/rag/workflows";

export { CorpusExportWorkflow, RagIndexWorkflow, WaBridge, TgBridge };
```

- Workflow params: `{ tenantId?, driver: "wa" | "tg", mode?: "backfill" }`
  (`tenantId` defaults to `BRIDGE_ID` / `default`). The export workflow writes
  message and attachment docs to `corpus/<tenantId>/<driver>/...`, caches
  successful conversions at `rag-cache/<tenantId>/<driver>/attachments/<chat>/<messageId>.json`,
  reports Conversion status/tokens to the owning DO, then starts
  `RagIndexWorkflow` when `RAG_WORKFLOW` is bound.
- `RagIndexWorkflow` uploads Corpus objects into the AI Search instance with
  custom metadata fields (max 5): `tenant`, `driver`, `chat`, `source`
  (`messages` | `attachments`), `month` (`YYYY-MM`).
- `buildRagFilters` always includes `tenant` and `driver`; optional `chat`,
  `source`, and month range narrow the search. Never query the index without
  those tenancy fields.
- AI Search instance ids: `RAG_INSTANCE_ID` (default `chat-dob-rag`) and
  `RAG_OCR_INSTANCE_ID` (default `chat-dob-rag-ocr`). `ensureRagInstance` and
  `ensureRagOcrInstance` create them on demand (`@cf/baai/bge-m3` embeddings,
  hybrid vector+keyword, RRF, reranking, `@cf/meta/llama-3.3-70b-instruct-fp8-fast`).
- Conversion planning (`getConversionPlan`): Workers AI `toMarkdown` for PDF,
  images, HTML, XML, CSV, DOCX, XLSX family, ODS/ODT, Numbers (<= 4 MiB);
  native text/code (<= 2 MiB), RTF (<= 2 MiB), PPTX/ODP zip XML (<= 10 MiB);
  Whisper for audio/voice (<= 20 MiB); OCR fallback via Moondream for low-text
  images and the OCR AI Search instance for low-text PDFs. Video, poll, and
  other kinds are metadata-only; failures are cached only on success.
- The DO store exposes `exportMessageGroups`, `exportMediaGroups`,
  `conversionStats`, and `updateMediaConversion` for workflows; conversion
  columns migrate automatically on existing DO SQLite databases.
- See root `GLOSSARY.md` for canonical terms: Tenant, Linked Account, Driver,
  Chat, Message, Attachment, Corpus, Conversion, Corpus Index.

## Vercel Chat SDK adapter

```ts
import { Chat } from "chat";
import { createBridgeChatAdapter } from "@rusintez/chat-dob/chat-sdk";
import { createBridgeClient } from "@rusintez/chat-dob/client";

const client = createBridgeClient({
  baseUrl: env.BRIDGE_URL,
  token: env.BRIDGE_TOKEN,
  driver: "wa", // or "tg"; omit to use the deployment default
});
const adapter = createBridgeChatAdapter({
  client,
  driver: "wa", // or "tg"
  bridgeId: "default",
  userName: "my-bot",
  webhookSecret: env.WEBHOOK_SECRET,
});

const chat = new Chat({
  userName: "my-bot",
  adapters: { wa: adapter },
  state: createChatSdkState(), // agents/chat-sdk, when hosted in a Cloudflare Agent
});
chat.onNewMention(async (thread, message) => {
  await thread.subscribe();
  await thread.post(`echo: ${message.text}`);
});
```

Receive events either by registering a webhook on the bridge and calling
`adapter.handleWebhook(request)` from your Worker route, or by polling
`client.events({ since, kinds: ["message"] })` and calling `adapter.ingest(events)`.

- Thread ids: `wa:<bridgeId>:<base64url(chatId)>`,
  `tg:<bridgeId>:<chatId>[:<topicId>]`. `lockScope` is `"channel"`.
- Inbound messages dispatch through `chat.processMessage(adapter, threadId,
  factory, { deduplicate: false })` (the bridge owns dedupe).
- `sentByBridge` echoes become `isMe: true, isBot: true`; other messages keep
  `isMe: false` even when `fromMe` is true.
- Capabilities come from `status().capabilities`; unsupported calls throw
  `BridgeUnsupportedError`.
- Attachments use `client.mediaFile({ chat, id })` lazily.

## Cloudflare Agents + pi-durable

```ts
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import {
  createBridgeHarness,
  createBridgeInbox,
} from "@rusintez/chat-dob/agents";
import { createBridgeClient } from "@rusintez/chat-dob/client";

const client = createBridgeClient({
  baseUrl: env.BRIDGE_URL,
  token: env.BRIDGE_TOKEN,
});
const storage = await openDurableObjectSqliteStorage(this.ctx.storage, {
  prefix: "pi_",
});
const inbox = createBridgeInbox({ sql: this.ctx.storage.sql });
const bridge = await createBridgeHarness({
  storage,
  models,
  client,
  inbox,
  model: { provider: "openai", modelId: "gpt-4o-mini" },
  instructions: "Reply concisely.",
});

// From a webhook route or an Agent alarm/schedule:
await bridge.poll(); // pulls from the persisted bridge_inbox cursor
await bridge.deliver(events); // or ingest already-received events
```

- `createBridgeInbox` stores a cursor in a `bridge_inbox` table and polls
  `kind: "message"` events.
- `createBridgeHarness` opens a pi-durable `Harness` on the storage you pass,
  submits non-echo user messages to the root conversation, sends settled
  answers back with `client.send`, and installs bridge tools by default
  (`send_message`, `list_chats`, `search_messages`; pass `includeTools: false`
  to opt out). Echoes are skipped.
- The harness runs without a provider-injected Chord context by default; pass
  `context` when your host has one.

See `examples/chat-sdk-bot` and `examples/pi-durable-agent` for Worker + Agent
wiring and Wrangler config.

## Client routes expected by `createBridgeClient`

`apps/bridge` implements these; a custom Worker can implement the same surface:
`/status`, `/start`, `/stop`, `/logout`, `/messages`, `/chats`, `/events`,
`/event-log`, `/send`, `/edit`, `/delete`, `/react`, `/read`, `/typing`,
`/media`, `/media/stats`, `/media/file`, `/webhooks` (GET/POST),
`/webhooks/delete`. Auth is `Authorization: Bearer <BRIDGE_TOKEN>` when the app
has a token configured.

## Development

```sh
bun install
bun run build      # vendor baileys-core wasm + tsc to dist/
bun run check      # build, typecheck, lint, format, tests
bun test
```

## License

MIT. Not affiliated with Meta/WhatsApp or Telegram.
