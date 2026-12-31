# chat-dob

Durable Object chat bridges for Cloudflare: keep a WhatsApp Web (Baileys) or
Telegram MTProto (mtcute) user-account connection alive in a Durable Object,
persist events/messages/media, and plug the result into Cloudflare Agents,
Vercel Chat SDK, or `@earendil-works/pi-durable`.

> Unofficial clients. WhatsApp and Telegram bridges use unofficial APIs against
> personal accounts. Accounts can be limited, restricted, or banned. Use only
> accounts you own, keep tokens and secrets private, and respect each
> platform's terms.

## What is here

- `packages/chat-dob` — the published SDK, installed as `@rusintez/chat-dob`:
  - `@rusintez/chat-dob` — runtime-safe core (types, SQLite store, HMAC,
    webhook delivery, HTTP client, connection policy).
  - `@rusintez/chat-dob/bridge` — `BridgeDO` base class for driver authors
    (needs the Workers runtime).
  - `@rusintez/chat-dob/whatsapp` — `WaBridge`, `MediaWorkflow`, Baileys
    shims, event/message/media normalization.
  - `@rusintez/chat-dob/telegram` — `TgBridge` MTProto user-account driver,
    login flows, session storage, normalization.
  - `@rusintez/chat-dob/chat-sdk` — Vercel Chat SDK `Adapter`.
  - `@rusintez/chat-dob/agents` — Cloudflare Agents / pi-durable glue
    (durable inbox cursor, bridge harness, tools).
  - `@rusintez/chat-dob/client` — typed HTTP client for a bridge Worker.
- `apps/bridge` — clone-and-deploy Worker: Hono API, log UI, QR pairing for
  WhatsApp or Telegram login (QR + 2FA), webhook management, R2 media
  streaming, media Workflow.
- `examples/chat-sdk-bot` — Cloudflare Agent running Chat SDK handlers against
  a bridge over HMAC-signed webhooks.
- `examples/pi-durable-agent` — Cloudflare Agent running pi-durable over a
  bridge, with SQLite storage on DO storage and a persistent inbox cursor.
- `Taskfile.yml` — local entry point: `task setup`, `task dev`, `task pair`,
  `task check`.

## Architecture

```mermaid
flowchart LR
  WA[WhatsApp Web] -->|Baileys socket| B["WaBridge / TgBridge<br/>Durable Object"]
  TG[Telegram] -->|MTProto / mtcute| B
  B -->|one tx| DB[(DO SQLite<br/>events · messages · media · webhooks)]
  B -->|alarm: watchdog, reconnect, media, webhooks| B
  B -->|media jobs| WF[Workflow] --> R2[(R2 bucket)]
  B -->|HMAC webhooks or cursor pull| C["Chat SDK adapter<br/>pi-durable harness<br/>any agent"]
  A["apps/bridge<br/>Hono API + UI"] --> B
  C -->|IBridgeClient send/edit/react| B
```

- One Durable Object per bridge id owns the socket, auth/session state, SQLite
  log, alarm supervision, media queue and webhook outbox.
- Live events are stored with a monotonic `seq`. Webhook batches are signed
  with `x-chat-dob-signature: sha256=<hex hmac-sha256(secret, body)>`;
  consumers can also poll `events({ since })`. Delivery is at-least-once.
- `kind: "message"` payloads carry `{ id, chat, ts, fromMe, sender, kind, body,
  sentByBridge }`. User-authored `fromMe` messages stay `fromMe: true,
  sentByBridge: false`; messages posted by the SDK are recorded as outbound so
  agents can ignore their own echoes.
- The bridge never depends on `chat`, `agents`, or pi packages. Adapters and
  agents talk to it through `IBridgeClient`.

## Quick start

Prerequisites: Bun 1.5.0, Cloudflare account (Workers Paid for DO CPU limits),
`task` (go-task) optional.

```sh
bun install
bun run check          # lint, format, build, typecheck, tests

task setup             # install + build + create apps/bridge/.dev.vars
task dev               # wrangler dev in apps/bridge
task pair              # status + pairing URL/token reminder
```

Deploy:

```sh
cd apps/bridge && bunx wrangler r2 bucket create chat-dob-media
task deploy
```

Then open `/qr` (or `/log`), paste `BRIDGE_TOKEN`, press Start, and scan the
QR in WhatsApp > Linked devices. See `apps/bridge/README.md` for routes,
bindings and auth details.

## Install the SDK from a release tarball

Releases are tag-driven. Push a `vX.Y.Z` tag; GitHub Actions runs the full
check, packs `packages/chat-dob`, and attaches the tarball to the release (and
publishes to npm only when an `NPM_TOKEN` secret exists).

```sh
bun add https://github.com/rusintez/chat-dob/releases/download/v0.4.1/chat-dob-0.4.1.tgz
```

Use it from a Cloudflare Agent:

```ts
import { createBridgeChatAdapter } from "@rusintez/chat-dob/chat-sdk";
import { createBridgeClient } from "@rusintez/chat-dob/client";
import {
  createBridgeInbox,
  createBridgeHarness,
} from "@rusintez/chat-dob/agents";
```

See `packages/chat-dob/README.md` for subpaths, Wrangler configuration snippets
for consumers, env vars, event payloads and integration recipes.

Examples show both integration paths end to end:

- `examples/chat-sdk-bot` — Vercel Chat SDK inside a Cloudflare Agent.
- `examples/pi-durable-agent` — `pi-durable` Harness inside a Cloudflare
  Agent, storing model turns on DO SQLite and replying through the bridge.

## Drivers

WhatsApp (`@rusintez/chat-dob/whatsapp`):

- Baileys 7.3.1 with workerd shims (`ws`, `lru-cache`) and a patched
  `baileys-core` wasm vendored at build time.
- QR pairing, continuous `connect()` + self-rearming alarm watchdog, history
  import, media download/decrypt into R2 via a Workflow, expired-media
  re-upload, edit/delete/react/read/typing RPCs.
- Web-like defaults: presence subscriptions off, no read receipts unless
  called, full history opt-in (and requires a fresh pairing).

Telegram (`@rusintez/chat-dob/telegram`):

- mtcute over MTProto as a user account, with `api_id`/`api_hash` from secrets;
  QR and phone/code/2FA login RPCs; session persisted in DO SQLite; updates
  catch-up; conservative defaults (no read receipts or presence unless called).
- History is not mirrored; media download is bounded base64.
- `apps/bridge` binds both drivers and can run them at the same time, each
  with a first-class API: `/api/whatsapp/*` and `/api/telegram/*` (`pair`,
  `signout`, `status`, messages, events, media, webhooks). The legacy flat
  routes default to `BRIDGE_DRIVER` (`wa`) and can be pointed per request with
  `?driver=tg`, the `x-chat-dob-driver: tg` header, or
  `createBridgeClient({ baseUrl, token, driver: "tg" })`. `/qr?driver=tg` and
  `/log?driver=tg` show the matching UI. Telegram secrets are only needed for
  a Telegram bridge.

## Status and limitations

- Unit tests cover core store/delivery/client, WhatsApp normalization/media/
  policy, Telegram normalization/map/session/errors, Chat SDK adapter, agents
  inbox/harness/tools, and the bridge app routes. Run `bun test`.
- Coverage is gated at 95% lines and 95% functions (`bun run test:coverage`,
  enforced by `bun run check`) over the SDK and bridge app source, excluding
  workerd-only runtime modules (`core/bridge-do.ts`, the driver DO classes,
  the media workflow, and Baileys shims). Mutation testing uses Stryker
  (`bun run test:mutation`) with reports in `reports/mutation/` and thresholds
  in `stryker.config.json`.
- Live WhatsApp behavior (pairing, sync, media, reconnects) was verified in the
  originating spike; re-verify after deploying your own account. Do not assume
  zero-ban risk.
- Telegram verified live through `apps/bridge` against a real account
  (2026-12-31): GramJS/`tgcli` session import, supergroup creation, text
  send/edit/delete/react, photo + document attachments, media download,
  event/message/media persistence, and reconnect after a DO restart. Still
  unverified live: QR/phone/2FA login, inbound messages from other accounts,
  and very large media.
- `apps/bridge` runs WhatsApp and Telegram bridges together (one DO of each
  per `BRIDGE_ID`, default `default`); `BRIDGE_DRIVER` only picks the default
  driver for generic routes and can be overridden per request. Multi-bridge /
  multi-tenant routing is not included.
- No corpus/RAG pipeline is included in this repo.
- `fetchMessages` pagination and profile lookups for adapters are best-effort.

## Development

```sh
bun install
bun run build         # packages/chat-dob -> dist/ (also vendors baileys-core wasm)
bun run typecheck     # builds, then typechecks every workspace
bun test              # tests only
bun run test:coverage # lcov + 95% line/function gate
bun run test:mutation # Stryker mutation testing (reports/mutation/)
bun run lint
bun run format
bun run check         # lint + format + typecheck + coverage gate
```

Rules and code-pattern skills for contributors live in `.agents/` (`AGENTS.md`,
`.agents/rules/*.md`, `.agents/skills/chat-dob-contributor/SKILL.md`).

## License

MIT. Not affiliated with Meta/WhatsApp or Telegram.
