# Tooling rules

## Package manager and runtime

- Bun 1.5.0 is pinned in the root `package.json` (`packageManager: bun@1.5.0`)
  and in CI. Use `bun`, never `npm`, `pnpm`, or `yarn`.
- Workspaces are declared in the root `package.json`: `packages/*`, `apps/*`,
  `examples/*`. Commit `bun.lock`; CI uses `bun install --frozen-lockfile`.
- Bun runs TypeScript directly for tests and scripts. Wrangler bundles worker
  entry points. The published SDK package is built with `tsc`.
- Do not run persistent tasks (`bun test --watch`, `wrangler dev`) from a
  subagent; they never exit. The Taskfile exposes them for humans.

## Dependencies

- Tooling (`typescript`, `oxlint`, `oxfmt`, `@types/*`, `@cloudflare/workers-types`)
  lives in the root `devDependencies`, not in individual packages, unless a
  package needs its own dev-only types for tests.
- Runtime dependencies belong to the package that imports them. SDK peers
  (`chat`, `agents`, `@earendil-works/pi-durable`, `@earendil-works/pi-ai`)
  are optional peer dependencies and must never be required by `core` or a
  driver.
- Prefer existing dependencies. Adding a dependency requires a one-line
  justification in the PR/commit and in `package.json` only when needed.
- Never commit secrets, `.dev.vars`, tokens, or personal data.

## Lint and format

- Root `.oxlintrc.json`: complexity max 8, max lines per function 50 (blank
  lines and comments excluded). Tests are exempt.
- Root `.oxfmtrc.json`: double quotes, 80 columns, 2 spaces, semicolons,
  trailing commas.
- Run `bun run format` after edits. `bun run format:check` verifies.
- No per-package lint or format configs. No disable comments; fix the code.
- oxlint/oxfmt run at the repo root. Use `bunx oxlint <paths>` and
  `bunx oxfmt <paths>` when you need a narrow run.

## Build and distribution

- `packages/chat-dob` is the only published package. `bun run build` runs the
  vendor script (patches `baileys-core` wasm for workerd) and `tsc -p
  tsconfig.build.json`, emitting `dist/` with `.js` + `.d.ts` and the vendored
  wasm.
- Consumers install a GitHub Release tarball attached by
  `.github/workflows/release.yml` on `v*` tags. Do not add a `prepare` script
  that requires building from git.
- Apps and examples are private (`"private": true`) and depend on
  `@rusintez/chat-dob` via `workspace:*`.

## Wrangler

- Use `durable_objects.code_update_strategy: { "mode": "immediate" }` in
  configs so deploys replace live Durable Objects.
- `compatibility_flags: ["nodejs_compat"]` is required for the SDK drivers.
- WhatsApp needs the alias + wasm config documented in the package README;
  keep those snippets in sync with the actual exports.

## Taskfile

- `Taskfile.yml` is the human entry point: `task setup`, `task dev`,
  `task check`, `task deploy`, `task pair`, `task status`, `task logs`.
- Tasks call bun scripts or wrangler; they do not reimplement logic.
- GitHub Actions call the same bun scripts so CI and local do not drift.

## CI

- `.github/workflows/ci.yml`: Bun 1.5.0, `bun install --frozen-lockfile`,
  `bun run check`. No dependency cache (install is fast; simpler workflow).
- `.github/workflows/release.yml`: on `v*` tags, build, test, pack
  `packages/chat-dob`, and attach the tarball to the GitHub Release.
- Do not weaken CI to make a change pass.

## Git hooks

- None required. Format and lint via `bun run check` or the Taskfile.
