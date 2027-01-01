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
  - `@rusintez/chat-dob/rag` — runtime-safe Corpus builders, Attachment
    **Conversion** planning (including RTF, PPTX, ODP, text, audio, and
    Workers AI `toMarkdown` formats), and AI Search config/filter helpers.
  - `@rusintez/chat-dob/rag/workflows` — `CorpusExportWorkflow`,
    `RagIndexWorkflow`, and their Workflow env types (needs Workers runtime).
  - `@rusintez/chat-dob/client` — typed HTTP client for a bridge Worker.
- `apps/bridge` — clone-and-deploy Worker: Hono API, log UI, QR pairing for
  WhatsApp or Telegram login (QR + 2FA), webhook management, R2 media
  streaming, media Workflow.
- `examples/chat-sdk-bot` — Cloudflare Agent running Chat SDK handlers against
  a bridge over HMAC-signed webhooks.
- `examples/pi-durable-agent` — Cloudflare Agent running pi-durable over a
  bridge, with SQLite storage on DO storage and a persistent inbox cursor.
- `models` — TLA-ts formal models for media tenancy, workflow routing, the
  connection watchdog, and retry backoff. They import the production helpers
  and are checked by `bun run test:tla`.
- `GLOSSARY.md` — canonical domain language: **Tenant**, **Linked Account**,
  **Driver**, **Chat**, **Message**, **Attachment**, **Corpus**,
  **Conversion**, **Corpus Index**.
- `Taskfile.yml` — local entry point: `task setup`, `task dev`, `task pair`,
  `task check`, `task tla`.

## Architecture

```mermaid
flowchart LR
  WA[WhatsApp Web] -->|Baileys socket| B["WaBridge / TgBridge<br/>Durable Object"]
  TG[Telegram] -->|MTProto / mtcute| B
  B -->|one tx| DB[(DO SQLite<br/>events · messages · media · webhooks)]
  B -->|alarm: watchdog, reconnect, media, webhooks| B
  B -->|media jobs| WF[MediaWorkflow] --> R2[(R2 media bucket)]
  B -->|Corpus export| CWF[CorpusExportWorkflow] --> CB[(R2 corpus bucket)]
  CWF -->|uploads docs + metadata| RWF[RagIndexWorkflow] --> IDX[(AI Search Corpus Index)]
  B -->|HMAC webhooks or cursor pull| C["Chat SDK adapter<br/>pi-durable harness<br/>any agent"]
  A["apps/bridge<br/>Hono API + UI"] --> B
  A -->|RAG search/ask| IDX
  C -->|IBridgeClient send/edit/react| B
```

- One Durable Object per Linked Account (one WhatsApp and one Telegram per
  Tenant in the current app) owns the socket, auth/session state, SQLite log,
  alarm supervision, media queue and webhook outbox.
- Media and Corpus are tenant-scoped: R2 media keys are
  `media/<tenantId>/<chat>/<messageId>.<ext>`, media workflow ids hash
  `<tenantId>:<chat>:<messageId>`, and workflow payloads carry `tenantId` so
  completions report to the owning DO (the `BRIDGE_ID` env var is a legacy
  name for the tenant id and only a fallback for payloads without one).
  Corpus docs live at `corpus/<tenantId>/<driver>/chats|attachments/<chat>/<month>.md`
  and conversion cache entries at `rag-cache/<tenantId>/<driver>/attachments/<chat>/<messageId>.json`.
  AI Search results are always filtered by `tenant` and `driver`.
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
cd apps/bridge && bunx wrangler r2 bucket create chat-dob-corpus
task deploy
```

Then open `/qr` (or `/log`), paste `BRIDGE_TOKEN`, press Start, and scan the
QR in WhatsApp > Linked devices. For Corpus/RAG, run `POST /rag/setup` once
after deploy and `POST /api/<driver>/corpus/export` to backfill. See
`apps/bridge/README.md` for routes, bindings and auth details.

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

## Corpus and RAG pipeline

`@rusintez/chat-dob/rag` plus `apps/bridge` turn a **Tenant**'s history into a
searchable **Corpus** and **Corpus Index**:

- `POST /api/<driver>/corpus/export` starts `CorpusExportWorkflow`. It pages
  message groups (`chat` × UTC `month`) from the driver DO, writes Markdown
  docs to the `CORPUS_BUCKET`, converts each **Attachment** once (cached), and
  writes attachment month docs. When done it starts `RagIndexWorkflow`.
- `POST /api/<driver>/rag/index` uploads Corpus objects under the tenant/driver
  prefix into the AI Search instance with metadata `tenant`, `driver`, `chat`,
  `source`, `month`.
- `GET /api/<driver>/rag/search` and `GET /api/<driver>/rag/ask` run scoped
  retrieval/chat completions; filters always include the route **Tenant** and
  **Driver**, plus optional `chat`, `source`, and UTC month range.
- `POST /rag/setup` creates the Corpus Index (`chat-dob-rag`) and OCR helper
  (`chat-dob-rag-ocr`) instances if missing; `GET /rag/status` reports both.
  Instance ids are configurable with `RAG_INSTANCE_ID` /
  `RAG_OCR_INSTANCE_ID`.

Attachment **Conversion** support expands past Workers AI `toMarkdown`:

- `toMarkdown` (Workers AI): PDF, images (jpeg/png/webp/svg/gif/bmp), HTML,
  XML, CSV, DOCX, XLSX family, ODS/ODT, Apple Numbers; up to 4 MiB.
- Native converters: plain text, Markdown, JSON/JSONL, YAML, TOML, code/log
  files (2 MiB); RTF (2 MiB); PPTX (slides) and ODP (presentation) extracted
  from zip XML (10 MiB).
- Audio and voice attachments up to 20 MiB go through Whisper
  (`@cf/openai/whisper-large-v3-turbo`).
- Low-text images use Moondream OCR; low-text PDFs use the AI Search OCR
  instance; both append an OCR fallback section.
- Video, poll, and other non-file kinds stay metadata + caption only.
  WhatsApp attachments must already be stored in R2; Telegram attachments are
  downloaded on demand through the Telegram DO (bounded by `TG_MEDIA_MAX_BYTES`).

The bridge app needs `CORPUS_BUCKET`, `CORPUS_WORKFLOW`, `RAG_WORKFLOW`, `AI`,
and `AI_SEARCH` bindings; create the corpus bucket and run `/rag/setup` after
deploying. Existing app routes stay under the same driver-scoped and legacy
namespaces.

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
  per Tenant, default `default`); `BRIDGE_DRIVER` only picks the default
  driver for generic routes and can be overridden per request. Storage keys,
  workflow ids, workflow reports, and AI Search filters are tenant-scoped so
  one bucket, workflow deployment, or Corpus Index can serve several tenants;
  the HTTP app still addresses one Tenant per driver per deployment. Media
  stored under the old `media/<chat>/...` prefix is not migrated automatically.
- The Corpus pipeline is batch/backfill driven: exports and index uploads are
  manual or triggered after an export; live incremental export/re-index and
  deletion propagation are not wired yet. Video and non-image stickers remain
  metadata-only for Conversion. No standalone Vectorize pipeline is included;
  the Corpus Index uses Cloudflare AI Search.
- `fetchMessages` pagination and profile lookups for adapters are best-effort.

## Development

```sh
bun install
bun run build            # packages/chat-dob -> dist/ (also vendors baileys-core wasm)
bun run typecheck        # builds, typechecks workspaces and models
bun run typecheck:models # TLA-ts model files only
bun test                 # tests only
bun run test:coverage    # lcov + 95% line/function gate
bun run test:tla         # TLA-ts model checks (models/*.tla.ts)
bun run test:mutation    # Stryker mutation testing (reports/mutation/)
bun run lint
bun run format
bun run check            # lint + format + typecheck + coverage gate
```

## Formal models

`models/*.tla.ts` call the real pure helpers from `packages/chat-dob/src/core`
and `packages/chat-dob/src/rag` and are model-checked with TLA-ts (`tla`
devDependency, no JVM):

- `media-tenancy.tla.ts` — 2 tenants × 2 chats × 2 messages, 6,561 distinct
  states. Checks that R2 keys and workflow inputs are tenant-scoped,
  idempotent per slot, unique, never shared across tenants, and that workflow
  reports (with the env fallback varied) always reach the owning tenant.
  Array order is collapsed with `TLA.view` because insertion order is not part
  of the contract.
- `corpus-tenancy.tla.ts` — 2 tenants × 2 drivers × 2 chats, 256 distinct
  states. Checks that Corpus doc keys and conversion cache keys are
  tenant/driver/chat scoped, never collide across scopes, and that corpus key
  and prefix guards accept only the owning tenant and driver.
- `workflow-routing.tla.ts` — every bounded `resolveWorkflowBridgeId` input
  from any state: job tenant id wins over env, missing job id falls back to
  env, blank ids normalize to `default`, and the target is trimmed and never
  empty.
- `watchdog.tla.ts` — clock/phase/activity transitions over phases `stopped`,
  `pairing`, `reconnecting`, `open`, `connecting` with stale-open and
  connect-timeout thresholds 3 and 2: the watchdog reconnects exactly stale
  open sockets and stuck connects, never unknown-activity opens or inactive
  phases.
- `retry-backoff.tla.ts` — failures `-1..11`, base `1|2|4`, max `2|4|8`: the
  delay stays within the cap, clamps early failures to the first attempt,
  never decreases with more failures, and doubles until capped.

Bounds are TLA-ts type bounds (literal unions for tenants, chats, messages,
phases and times); widening them widens the checked space. TLC fingerprints
carry a negligible collision probability as reported per run.

Rules and code-pattern skills for contributors live in `.agents/` (`AGENTS.md`,
`.agents/rules/*.md`, `.agents/skills/chat-dob-contributor/SKILL.md`).

## License

MIT. Not affiliated with Meta/WhatsApp or Telegram.
