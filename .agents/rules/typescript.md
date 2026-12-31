# TypeScript rules

Applies to every `.ts` file in the repo.

## Compiler and runtime

- TypeScript 7, `strict` plus `noUncheckedIndexedAccess`,
  `noImplicitOverride`, `noFallthroughCasesInSwitch`, and
  `exactOptionalPropertyTypes`. Fix the type error; do not widen or cast.
- Workers code runs on workerd. Bun only runs tooling and tests. Do not use
  Node-only APIs in worker code except through `nodejs_compat` (already
  enabled in Wrangler configs) or the existing shims.
- `import { DurableObject } from "cloudflare:workers"` is the only runtime
  import from Cloudflare. Never import `cloudflare:workers` from a file a test
  imports; keep DO classes in separate files from pure helpers.

## Modules

- ESM only (`"type": "module"`), `module`/`moduleResolution: nodenext`.
- Relative specifiers carry a `.ts` extension in source. The build rewrites
  them with `rewriteRelativeImportExtensions`:

```ts
// correct
import { clampLimit } from "./store.ts";
export * from "./types.ts";

// wrong
import { clampLimit } from "./store";
import { clampLimit } from "./store.js";
```

- Import types explicitly:

```ts
import { insertEvents, type IBridgeEventDraft } from "./store.ts";
```

## Naming and shapes

- **`type` over `interface`** unless declaration merging or interface `extends`
  is required. Every type alias uses an `I` prefix: `IBridgeEventRow`,
  `IWhatsAppDriverConfig`, `IEnv`.
- **Function names start with a verb** from a small standard set: `get`, `set`,
  `create`, `update`, `delete`, `remove`, `add`, `insert`, `find`, `list`,
  `read`, `write`, `parse`, `format`, `build`, `map`, `render`, `send`, `fetch`,
  `resolve`, `validate`, `ensure`, `is`/`has`/`can` for predicates. Avoid nouns
  and `Of`/`For`/`to` shapes: `getStatusCode`, not `statusCodeOf`;
  `getDriverStub`, not `stubFor`; `mapMessageRow`, not `toMessageRow`;
  `encodeHex`, not `toHex`.
- **Prefer `const` arrow functions** over `function` declarations for named
  functions, including route handlers and helpers:

```ts
// correct
const createClient = ({ baseUrl }: IOptions): IBridgeClient => {
  return buildClient(baseUrl);
};

// wrong
function createClient({ baseUrl }: IOptions): IBridgeClient {
  return buildClient(baseUrl);
}
```

- Arrow `const`s are not hoisted: define a helper before any module-level code
  that calls it (calls inside another function body are fine). Inline callbacks
  and object-literal methods stay as they are.
- **Prefer inferred return types.** Omit the return annotation when TypeScript
  infers the same type from the body (`const readLimit = (c: IContext) => ...`).
  Keep an explicit return type only when inference loses intent:
  - type predicates and assertions (`value is IRecord`, `asserts ...`)
  - recursive functions
  - discriminated union returns whose literal `kind` must narrow
    (`IPathDriver` in `apps/bridge/src/middleware.ts`)
  - functions returning object literals with literal-union fields when callers
    rely on the named contract for contextual typing (e.g. mapping helpers
    returning `ITgMediaInput`)
  - exported contract functions whose named return type is part of the API
    (`createBridgeClient` returns `IBridgeClient`)
  - Hono route factories: **never** annotate them as `Hono<Env>`; the inferred
    type carries the route schema that makes `hc<IAppType>` strongly typed.
- **Assertions**: prefer `node:assert/strict` for internal invariants. Keep a
  typed `throw` when the error type is part of the contract
  (`BridgeUnsupportedError`).

## Modules and helpers

- **Deep modules over wide surfaces.** A file exposes a narrow entry point and
  keeps its helpers private. Export only what another module or a test needs;
  do not re-export an internal helper just because it exists.
- **Shared helpers live in dedicated helper/util files**, not copy-pasted
  across modules: `packages/chat-dob/src/core/utils.ts` holds value guards for
  the SDK (not re-exported from the package index), `core/payload.ts` owns the
  shared webhook batch parser, `core/qr.ts` owns QR SVG rendering, and
  `apps/bridge/src/{http,middleware,utils}.ts` own the app's shared HTTP
  plumbing. Delete a local duplicate and import the helper instead.
- **Hono apps are built by chaining routes** (`.get(...).post(...).route(...)`).
  Sub-app factories in `apps/bridge/src/routes/*.ts` return the chained `Hono`
  instance without a return annotation, and `app.ts` composes them with
  `.route(...)`. Export `type IAppType = ReturnType<typeof createApp>` so
  callers can use `hc<IAppType>` with typed paths; never register routes
  imperatively through `app.get(...)` loops or helpers.

## Errors and validation

- **Prefer assertions to throwing inline.** Request validation uses Zod
  schemas (`apps/bridge/src/schemas.ts`) through `validateJson`/`validateQuery`
  (`apps/bridge/src/validation.ts`), which wrap `sValidator` from
  `@hono/standard-validator` (Standard Schema, https://standardschema.dev/).
- Use `assertHttp(condition, { message, status })` from
  `apps/bridge/src/errors.ts` instead of `throw new Error(...)` or early
  `c.json({ error }, 4xx)` returns. It throws an `HTTPException` carrying the
  status code and narrows the condition.
- **One error boundary:** `onError` in `apps/bridge/src/app.ts` classifies
  thrown errors with `classifyError` and is the only place that formats
  `{ error }` responses. HTTP exceptions keep their status and message;
  malformed JSON maps to 400 `invalid json`; unsupported RPC errors map to 501,
  connection errors to 503, everything else to 500 `internal error`.
- Error reporting logs 5xx responses with method, path and error summary only.
  Never log request bodies, tokens or message contents.

## Argument shapes

- **A public function or method with more than one argument takes one named
  options object.**

```ts
// correct
insertEvents({ sql, events });
createBridgeClient({ baseUrl, token });

// wrong
insertEvents(sql, events);
```

- A single argument stays positional: `clampLimit(limit)`, `isOk(result)`.
- Signatures fixed by an external contract keep their shape: a Worker's
  `fetch(request, env, ctx)`, `WorkflowEntrypoint.run(event, step)`, a
  Durable Object's `constructor(ctx, env)`, and `Promise.then` callbacks.
- Internal helpers may stay positional when every call site is in the same
  file, but keep full-line length and complexity gates in mind.

### Optional properties in options objects

- Options-object fields may be `prop?: T | undefined` when `undefined` and
  absence mean the same thing, so callers can use shorthand.
- Keep plain `prop?: T` for serialized payloads (Workflow params, JSON request
  bodies) and objects merged with spread.

## API surface

- Named exports only. Each public entry point re-exports its surface from an
  `index.ts`. Keep internals unexported.
- Source imports use `.ts`; `dist/` is built by `tsc -p tsconfig.build.json`
  and is what npm consumers load. Do not commit `dist/`.
- `package.json` exports map subpaths to `./dist/...` with `types` alongside
  `import`. Add a subpath for each public entry point.
- Mark the package `"sideEffects": false`.
- Prefer immutable data: `readonly` fields and discriminated unions.

## Types and JSON

- Payloads that cross the SQLite JSON boundary are typed as a serializable
  shape and documented next to their event kind (see `architecture.md`).
- Never put `undefined`, `Date`, `Buffer`, or class instances in an event
  payload. Use primitives, arrays, and plain objects.
- `exactOptionalPropertyTypes` is on: use conditional spreads instead of
  assigning `undefined` to optional fields.
