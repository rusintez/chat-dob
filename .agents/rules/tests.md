# Test rules

Tests run with Bun's built-in test runner (`bun test`). No Vitest, no per
package test config.

## Placement and naming

- Tests live in `tests/` next to the code: `src/core/store.ts` →
  `tests/store.test.ts`, `src/whatsapp/event-format.ts` →
  `tests/whatsapp-event-format.test.ts`.
- Import the code under test through its source path:
  `import { insertEvents } from "../src/core/store.ts";`
- Use `import { describe, expect, it } from "bun:test";`.
- Do not add a `vitest.config.ts`, `bunfig.toml`, or per-package test config.
- Tests must run on Bun without wrangler, without network, and without
  credentials. Keep pure logic in separate files from `cloudflare:workers`
  imports so tests can import them.

## Writing tests

```ts
import { describe, expect, it } from "bun:test";

import { clampLimit } from "../src/core/store.ts";

describe("clampLimit", () => {
  it("keeps values inside the range", () => {
    expect(clampLimit(5)).toBe(5);
  });
});
```

- Prefer behavior over implementation: assert on exported functions.
- Module-scope helpers follow the same naming rules as source: verb-first
  (`createFakeClient`, `createMessage`) and `const` arrows.
- Use `toEqual` for objects/unions and `toBe` for primitives.
- SQL tests use the in-memory fake in `tests/fake-sql.ts`. Do not require
  workerd's SQLite in unit tests. Keep the fake in sync with the subset of
  SQL the store uses; if a query changes, update the fake and its tests.
- Timestamps: test deterministic values; do not depend on wall-clock time
  unless the function takes `now`.
- Webhook/client tests stub `fetch` with a local function; never hit the
  network.

## What to cover

- New core function: one test per branch, including limits and empty input.
- New event mapping: payload shape for at least one message event, plus a
  non-message event and an unknown event.
- New driver logic: pure helpers (event mapping, close policy, watchdog,
  formatting) get tests. Live socket behavior is validated manually against a
  real account and documented in the README; do not fake a socket in unit
  tests.
- New adapter behavior: thread encode/decode roundtrip, inbound message
  dispatch payload, echo suppression (`sentByBridge` → `isMe`/`isBot`), and
  unsupported-capability errors.

## Running

```sh
bun test                            # all tests
bun test tests/store.test.ts        # one file
bun run test:coverage               # lcov + 95% line/function gate
bun run test:mutation               # Stryker mutation tests
bun test --watch                    # local only; never in CI or subagent runs
bun run check                       # full gate
```

## Coverage and mutation gates

- Coverage is measured with Bun's built-in lcov output and enforced by
  `scripts/check-coverage.ts`: at least 95% lines and 95% functions over the
  files included by its policy. Every included source file must be imported by
  tests (missing coverage data fails). Covered modules should target ~100% and
  cover edge branches, not just happy paths; only workerd-only runtime modules
  are excluded, so do not add new exclusions without a documented reason.
- Mutation testing uses Stryker (`stryker.config.json`) over the same source
  scope with `bun test --bail=1` as the command runner. When you add tests for
  a module, prefer assertions that kill mutants: exact values/ordering, error
  cases, and boundary conditions. Run `bun run test:mutation` when you change
  core logic; reports land in `reports/mutation/`.
