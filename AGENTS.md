# AGENTS.md

Guidance for AI agents in `chat-dob`: Durable Object chat bridges (WhatsApp,
Telegram, more) with a Cloudflare-native SDK.

Read this file, `GLOSSARY.md`, then every `.agents/rules/*.md`, then the
package README for whatever you touch. Rules are not auto-loaded.

> **Subagent?** Before acting: read this file, all four rule files, and
> `.agents/skills/chat-dob-contributor/SKILL.md`. Say which files you read in
> your report. Stay inside your write scope.

## Layout

- `packages/chat-dob` — published SDK (`@rusintez/chat-dob`), built to `dist/`
  with subpath exports: `./whatsapp`, `./telegram`, `./chat-sdk`, `./agents`,
  `./rag`, `./rag/workflows`, `./client`, shims, and the vendored
  `baileys-core`.
- `apps/bridge` — deployable bridge Worker (Hono API, log UI, R2 media and
  Corpus buckets, media/Corpus/RAG Workflows, AI Search routes).
  Clone-and-deploy; no credentials are baked in.
- `examples/chat-sdk-bot` — Cloudflare Agent running Vercel Chat SDK against a
  bridge (webhook ingestion).
- `examples/pi-durable-agent` — Cloudflare Agent running `pi-durable` over a
  bridge (inbox cursor + Harness).
- `models/` — TLA-ts models (`*.tla.ts`) that import the pure core and rag
  helpers and prove tenancy, routing, watchdog, retry, and Corpus invariants.
- `Taskfile.yml` — human entry point: `task setup`, `task dev`, `task deploy`,
  `task tla`.

## Commands

Bun 1.5.0 (`packageManager` pinned). No turbo, no vitest, no pnpm.

```sh
bun install
bun run build        # builds packages/chat-dob to dist/
bun run typecheck
bun test             # bun test, files are **/*.test.ts
bun run test:coverage # lcov + 95% coverage gate
bun run test:mutation # Stryker mutation testing
bun run typecheck:models # typecheck models/*.tla.ts
bun run test:tla     # TLA-ts model checks
bun run lint
bun run format
bun run check        # lint + format:check + typecheck + coverage gate
```

## Rules

- `GLOSSARY.md` — canonical domain vocabulary; use **Tenant**, **Linked
  Account**, **Driver**, **Chat**, **Message**, **Attachment**, **Corpus**,
  **Conversion**, **Corpus Index** in prose and new code.
- `.agents/rules/preferences.md` — brevity, docs style, git conventions.
- `.agents/rules/typescript.md` — naming, options objects, strictness, imports.
- `.agents/rules/tests.md` — bun:test layout and fake SQL.
- `.agents/rules/tooling.md` — bun, oxlint/oxfmt, Taskfile, CI, build.
- `.agents/rules/architecture.md` — core contracts, driver boundaries, event
  payloads, delivery, adapter and agent glue rules.
- `.agents/skills/chat-dob-contributor/SKILL.md` — code patterns to copy.

## Guardrails

- Never commit, push, tag, or change versions unless the parent asks.
- Do not weaken lint, types, or tests to make a gate pass.
- Do not touch files outside your assigned write scope.
- No `any`, `@ts-ignore`, or disable comments without an explanation.
- Do not log or echo secrets, phone numbers, or message bodies beyond what a
  test or explicit debug route requires.
