---
name: chat-dob-contributor
description: Code patterns and contracts for contributing to the chat-dob monorepo — core event/store contracts, BridgeDO driver hooks, WhatsApp/Telegram normalization, Chat SDK adapter, pi-durable glue, tests, and gates. Load before editing any file.
---

# chat-dob contributor

Load `AGENTS.md`, `GLOSSARY.md`, every `.agents/rules/*.md`, then this file.
Copy the patterns here instead of inventing new shapes.

## Repo commands

```sh
bun install
bun run check                       # lint + format:check + typecheck + 95% coverage gate
bun test tests/store.test.ts        # one file
bun run test:coverage               # lcov + 95% coverage gate
bun run test:mutation               # Stryker mutation testing
bun run test:tla                    # TLA-ts model checks (models/*.tla.ts)
bun run typecheck:models            # typecheck model files
bunx oxlint packages/chat-dob/src   # narrow lint
bunx oxfmt packages/chat-dob/src    # format a subtree
bun run build                       # packages/chat-dob -> dist/
```

Gates: oxlint complexity <= 8 and <= 50 lines per function (tests exempt);
oxfmt 80 columns, double quotes, semicolons, 2 spaces; >=95% line and function
coverage on the policy scope (`scripts/check-coverage.ts`, enforced by
`bun run check`); mutation score thresholds in `stryker.config.json`. Never use
`any`, `@ts-ignore`, or disable comments.

## Core types you must use

`packages/chat-dob/src/core/types.ts`:

```ts
type IBridgeEventDraft = {
  readonly ts: number; // unix milliseconds
  readonly kind: string;
  readonly chat: string | null;
  readonly sender: string | null;
  readonly summary: string;
  readonly payload?: unknown;
};

type IWebhookEventPayload = {
  readonly id: string;
  readonly chat: string;
  readonly ts: number; // unix seconds
  readonly fromMe: boolean;
  readonly sender: string | null;
  readonly kind: string;
  readonly body: string;
  readonly sentByBridge: boolean;
};
```

A live message event looks like this:

```ts
const row: IBridgeMessageRow = {
  id: messageId,
  chat: chatId,
  ts: unixSeconds,
  fromMe,
  sender,
  kind: "text",
  body: text,
};

const event: IBridgeEventDraft = {
  ts: Date.now(),
  kind: "message",
  chat: row.chat,
  sender: row.sender,
  summary: `message: ${row.body.slice(0, 120)}`,
  payload: {
    ...row,
    sentByBridge: isOutbound({ sql, chat: row.chat, id: row.id }),
  },
};
```

## BridgeDO driver skeleton

```ts
import { BridgeDO } from "../core/bridge-do.ts";
import type { IBridgeCapabilities, IBridgeSendResult } from "../core/types.ts";

export class ExampleBridge extends BridgeDO<IExampleEnv> {
  protected readonly driverName = "example";

  protected async connectDriver(): Promise<void> {
    // create the client, call connect(), set this.connectingSince, then
    // this.markOpen() on success or this.recordError + scheduleAlarm on failure
  }

  protected async closeDriver(): Promise<void> {
    // destroy the client; idempotent
  }

  protected async logoutDriver(): Promise<void> {
    // revoke/clear driver auth
  }

  protected isDriverPaired(): boolean {
    return this.hasStoredSession();
  }

  protected isDriverOpen(): boolean {
    return this.phase === "open";
  }

  protected driverCapabilities(): IBridgeCapabilities {
    return {
      edit: true,
      delete: true,
      react: true,
      read: false,
      typing: true,
      media: true,
      history: true,
    };
  }

  override async send({
    to,
    text,
  }: {
    to: string;
    text: string;
  }): Promise<IBridgeSendResult> {
    const id = await this.client.sendText(to, text);
    if (id) recordOutbound({ sql: this.sql, chat: to, id });
    return { id };
  }
}
```

Store incoming data with the base helper (one transaction, updates meta, kicks
webhooks):

```ts
this.persistBatch({ events, rows, chats, media });
```

Use `this.markOpen()`, `this.noteClose(status)`, `this.stopAfterClose({ status, text })`,
`this.record(text)`, `this.recordError(prefix, error)`, `this.scheduleAlarm(ms)`.
Do not add new SQL for core tables; use `core/store.ts` functions.

## SQL and tests

SQLite store functions take `{ sql, ... }` and are tested against the in-memory
`tests/fake-sql.ts` (`createFakeSql()` returns an `ISql` backed by
`node:sqlite`). A store test looks like:

```ts
import { describe, expect, it } from "bun:test";
import { createFakeSql } from "./fake-sql.ts";
import {
  initBridgeSchema,
  insertEvents,
  listEventsPage,
} from "../src/core/store.ts";

const sql = createFakeSql();
initBridgeSchema(sql);
insertEvents({
  sql,
  events: [
    {
      ts: 1,
      kind: "message",
      chat: "c",
      sender: "s",
      summary: "hi",
      payload: { id: "1" },
    },
  ],
});
const page = listEventsPage({ sql, since: 0, limit: 10 });
```

- Never import a file containing `cloudflare:workers` from a test. Keep pure
  logic (event mapping, formatting, policy, client) in separate files.
- Tests must not hit the network; pass a fake `fetchImpl` or stub `fetch`.
- Do not use `Date.now()` assertions; pass `now` or assert ranges.

## WhatsApp driver notes

- Use the existing `src/whatsapp` modules as the reference implementation; keep
  proven workerd behaviors (shims, keepalive, watchdog, media streaming) intact
  when refactoring.
- Use `Browsers.macOS("Chrome")`, `autoConnect: false`, `reconnect: false`,
  `markOnlineOnConnect: false`, presence off by default (`WA_PRESENCE_SUBSCRIBE`)
  and full history only via `WA_FULL_HISTORY=1`.
- `message-format.ts` produces `IBridgeMessageRow`. `event-format.ts` produces
  `IBridgeEventDraft`; add `payload` for `message` events (look up
  `recordOutbound`/`isOutbound`) and for `message.update`/`message.delete`/
  `reaction`/`message.media` refs. History summary events stay payload-free.
- Media: Workflow env needs `MEDIA_WORKFLOW` and `MEDIA_BUCKET`; the workflow
  calls `updateMedia` and a driver RPC `refreshMedia` on the DO. Keep
  `refreshMedia` on the WA bridge class (not base). `MEDIA_WORKFLOW` ids are
  deterministic via `createMediaWorkflowId`.
- `ws` and `lru-cache` shims live in `src/whatsapp/shims/`; the vendored
  baileys-core output is generated by `scripts/vendor-baileys-core.mjs`.

## Telegram driver notes

- mtcute (`@mtcute/core`, `@mtcute/wasm`, `@mtcute/web`). Pass crypto as
  `new WebCryptoProvider({ wasmInput: wasmModule })` with the wasm imported via
  the `CompiledWasm` rule, and store the session in DO SQLite.
- `app_id`/`api_hash` come from env (`TG_API_ID`, `TG_API_HASH`). Login: QR
  (`auth.exportLoginToken`) or phone + code + 2FA SRP; store the session string
  or mtcute storage rows in DO SQLite. Never log credentials or session strings.
- Enable updates for a live continuous bridge; keep read receipts / online
  presence off. Normalize messages to `IBridgeMessageRow`, live updates to
  `IBridgeEventDraft` with `kind: "message"` payloads, and service/participant
  changes to `tg.*` summary events. Date is seconds; event `ts` is ms.
- Resolve chats to stable string ids (`tg:<chatId>`); use topic/thread ids when
  present. Download media on demand, not during sync.

## Chat SDK adapter notes

- Implement `Adapter<IBridgeThreadId, unknown>` from `chat` (type-only import).
  `initialize(chat)` stores the `ChatInstance`; `handleWebhook(request)` verifies
  HMAC (`verifyWebhook`), parses `IBridgeWebhookBatch`, and for each
  `kind === "message"` event calls
  `chat.processMessage(this, threadId, factory, { deduplicate: false })`.
  `ingest(events)` exposes the same dispatch for RPC/pull transports.
- `parseMessagePayload` validates payloads from the event log. Build
  `new Message({ id, threadId, text, author: { userId, userName, fullName, isMe, isBot }, metadata: { dateSent, edited } })`.
  Map `sentByBridge` to `isMe: true, isBot: true`; otherwise `isMe: false`.
- Thread ids: `wa:<bridgeId>:<base64url(chatId)>`; `tg:<bridgeId>:<chatId>[:<topicId>]`.
- `postMessage`/`editMessage`/`deleteMessage`/`addReaction` call the bridge
  client and record ids. Declare `lockScope: "channel"`.
- No socket access; only `IBridgeClient`.

## Agents / pi-durable glue notes

- `createBridgeInbox({ sql })` creates `bridge_inbox (k TEXT PRIMARY KEY, v TEXT)`
  and stores the cursor as text. `poll({ client, limit })` fetches
  `client.events({ since: cursor, kinds: ["message"] })`, returns events, and
  `ack(cursor)` persists the cursor. Keep this pure and test with fake SQL.
- `createBridgeHarness` opens pi-durable on the caller's storage and returns a
  small handle; see the installed `@earendil-works/pi-durable` types before
  coding (read `node_modules/@earendil-works/pi-durable` in this repo).
- Never feed `sentByBridge`/`fromMe` echoes back into the model as input.
- Reply with `client.send({ to: chat, text })`.
