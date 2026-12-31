import {
  BRIDGE_DRIVER_HEADER,
  type IBridgeDriverChoice,
  type IBridgeRpc,
} from "@rusintez/chat-dob";
import { Hono, type Context, type MiddlewareHandler } from "hono";

import { createAuthMiddleware } from "./auth.ts";
import {
  driverChoiceOfRoute,
  driverOf,
  getStub,
  getTgStub,
  parseDriverChoice,
  type IEnv,
  type ITgBridgeStub,
} from "./env.ts";
import {
  DEFAULT_EVENT_LIMIT,
  DEFAULT_MESSAGE_LIMIT,
  MAX_EVENT_LIMIT,
  MAX_MESSAGE_LIMIT,
  parseChatQuery,
  parseDeleteInput,
  parseEditInput,
  parseCodeInput,
  parseGroupInput,
  parseIdInput,
  parseJsonText,
  parseKindsQuery,
  parseLimitBody,
  parseMediaFileQuery,
  parsePasswordInput,
  parsePhoneInput,
  parseQueryLimit,
  parseReactInput,
  parseReadInput,
  parseSendInput,
  parseSendMediaInput,
  parseSessionInput,
  parseSinceQuery,
  parseTypingInput,
  parseWebhookInput,
  type IMediaFileQuery,
} from "./input.ts";
import { buildMediaHeaders } from "./media.ts";
import { renderQrSvg } from "./qr.ts";
import { classifyRpcError } from "./responses.ts";
import { renderLogPage, renderQrPage, renderStatusPage } from "./ui.ts";

type IBridgeHonoEnv = {
  Bindings: IEnv;
  Variables: { driver: IBridgeDriverChoice };
};

type IContext = Context<IBridgeHonoEnv>;

function resolveDriver(c: IContext): IBridgeDriverChoice | null {
  const raw = c.req.header(BRIDGE_DRIVER_HEADER) ?? c.req.query("driver");
  if (raw === undefined || raw.trim() === "") return driverOf(c.env);
  return parseDriverChoice(raw);
}

type IPathDriver =
  | { readonly kind: "none" }
  | { readonly kind: "choice"; readonly choice: IBridgeDriverChoice }
  | { readonly kind: "unknown" };

function parsePathDriver(path: string): IPathDriver {
  if (!path.startsWith("/api/")) return { kind: "none" };
  const name = path.slice("/api/".length).split("/")[0] ?? "";
  const choice = driverChoiceOfRoute(name);
  return choice === null ? { kind: "unknown" } : { kind: "choice", choice };
}

function stubFor(c: IContext): IBridgeRpc {
  return getStub(c.env, c.get("driver"));
}

async function respondWithRpc<T extends object>(
  c: IContext,
  run: () => Promise<T>,
): Promise<Response> {
  try {
    return c.json(await run());
  } catch (error) {
    const failure = classifyRpcError(error);
    return c.json(failure.body, failure.status);
  }
}

function readMessageLimit(c: IContext): number {
  return parseQueryLimit({
    raw: c.req.query("limit"),
    fallback: DEFAULT_MESSAGE_LIMIT,
    max: MAX_MESSAGE_LIMIT,
  });
}

function readEventLimit(c: IContext): number {
  return parseQueryLimit({
    raw: c.req.query("limit"),
    fallback: DEFAULT_EVENT_LIMIT,
    max: MAX_EVENT_LIMIT,
  });
}

function messagesRoute(c: IContext): Promise<Response> {
  const limit = readMessageLimit(c);
  const chat = parseChatQuery(c.req.query("chat"));
  return respondWithRpc(c, () => stubFor(c).messages({ limit, chat }));
}

function chatsRoute(c: IContext): Promise<Response> {
  return respondWithRpc(c, () => stubFor(c).chats(readMessageLimit(c)));
}

function eventsRoute(c: IContext): Promise<Response> {
  const stub = stubFor(c);
  return respondWithRpc(c, () =>
    stub.events({
      since: parseSinceQuery(c.req.query("since")),
      limit: readEventLimit(c),
      kinds: parseKindsQuery(c.req.query("kinds")),
      chat: parseChatQuery(c.req.query("chat")),
    }),
  );
}

function eventLogRoute(c: IContext): Promise<Response> {
  return respondWithRpc(c, () => stubFor(c).eventLog(readEventLimit(c)));
}

function mediaRoute(c: IContext): Promise<Response> {
  const limit = readMessageLimit(c);
  const chat = parseChatQuery(c.req.query("chat"));
  return respondWithRpc(c, () => stubFor(c).media({ limit, chat }));
}

async function jsonBodyRoute<T>(
  c: IContext,
  parse: (body: unknown) => T | null,
  run: (stub: IBridgeRpc, input: T) => Promise<object>,
): Promise<Response> {
  const parsed = parseJsonText(await c.req.text());
  if (!parsed.ok) return c.json({ error: "invalid json" }, 400);
  const input = parse(parsed.value);
  if (input === null) return c.json({ error: "invalid input" }, 400);
  return respondWithRpc(c, () => run(stubFor(c), input));
}

function sendRoute(c: IContext): Promise<Response> {
  return jsonBodyRoute(c, parseSendInput, (stub, input) => stub.send(input));
}

function editRoute(c: IContext): Promise<Response> {
  return jsonBodyRoute(c, parseEditInput, (stub, input) => stub.edit(input));
}

function deleteRoute(c: IContext): Promise<Response> {
  return jsonBodyRoute(c, parseDeleteInput, (stub, input) =>
    stub.deleteMessage(input),
  );
}

function reactRoute(c: IContext): Promise<Response> {
  return jsonBodyRoute(c, parseReactInput, (stub, input) => stub.react(input));
}

function readRoute(c: IContext): Promise<Response> {
  return jsonBodyRoute(c, parseReadInput, (stub, input) =>
    stub.markRead(input),
  );
}

function typingRoute(c: IContext): Promise<Response> {
  return jsonBodyRoute(c, parseTypingInput, (stub, input) =>
    stub.typing(input),
  );
}

function subscribeRoute(c: IContext): Promise<Response> {
  return jsonBodyRoute(c, parseWebhookInput, (stub, input) =>
    stub.subscribe(input),
  );
}

function unsubscribeRoute(c: IContext): Promise<Response> {
  return jsonBodyRoute(c, parseIdInput, (stub, input) =>
    stub.unsubscribe(input.id),
  );
}

async function streamMedia(
  c: IContext,
  query: IMediaFileQuery,
): Promise<Response> {
  const stub = stubFor(c);
  const row = await stub.getMediaRow({ chat: query.chat, id: query.id });
  if (!row) return c.json({ error: "not found" }, 404);
  if (row.status !== "done" || !row.r2Key) {
    return c.json({ error: "media not ready" }, 404);
  }
  const object = await c.env.MEDIA_BUCKET.get(row.r2Key);
  if (!object) return c.json({ error: "object missing" }, 404);
  const headers = buildMediaHeaders({
    row,
    size: object.size,
    contentType: object.httpMetadata?.contentType,
  });
  return new Response(object.body, { headers });
}

async function mediaFileRoute(c: IContext): Promise<Response> {
  const query = parseMediaFileQuery({
    chat: c.req.query("chat"),
    id: c.req.query("id"),
  });
  if (!query) return c.json({ error: "chat and id are required" }, 400);
  if (c.get("driver") === "tg") return tgDownloadRoute(c, query);
  try {
    return await streamMedia(c, query);
  } catch (error) {
    const failure = classifyRpcError(error);
    return c.json(failure.body, failure.status);
  }
}

async function drainMediaRoute(c: IContext): Promise<Response> {
  const parsed = parseLimitBody(await c.req.text());
  if (!parsed.ok) return c.json({ error: "invalid limit" }, 400);
  return respondWithRpc(c, async () => ({
    queued: await stubFor(c).drainMedia(parsed.limit),
  }));
}

async function retryMediaRoute(c: IContext): Promise<Response> {
  const parsed = parseLimitBody(await c.req.text());
  if (!parsed.ok) return c.json({ error: "invalid limit" }, 400);
  return respondWithRpc(c, async () => ({
    retried: await stubFor(c).retryMedia(parsed.limit),
  }));
}

function svgResponse(svg: string): Response {
  return new Response(svg, {
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

async function tgQrSvg(c: IContext): Promise<Response> {
  const stub = getTgStub(c.env);
  if (!stub) return c.json({ error: "telegram driver not configured" }, 404);
  const login = await stub.loginStatus();
  if (!login.qrSvg) return c.json({ error: "no QR code available" }, 404);
  return svgResponse(login.qrSvg);
}

async function qrSvgRoute(c: IContext): Promise<Response> {
  try {
    if (c.get("driver") === "tg") return await tgQrSvg(c);
    const status = await stubFor(c).status();
    if (!status.qr) return c.json({ error: "no QR code available" }, 404);
    return svgResponse(renderQrSvg(status.qr));
  } catch (error) {
    const failure = classifyRpcError(error);
    return c.json(failure.body, failure.status);
  }
}

function pairSnapshotRoute(c: IContext): Promise<Response> {
  if (c.get("driver") === "tg") return tgRoute(c, (stub) => stub.loginStatus());
  return respondWithRpc(c, () => stubFor(c).status());
}

function pairStartRoute(c: IContext): Promise<Response> {
  if (c.get("driver") === "tg") return tgRoute(c, (stub) => stub.loginQr());
  return respondWithRpc(c, () => stubFor(c).start());
}

async function tgRoute(
  c: IContext,
  run: (stub: ITgBridgeStub) => Promise<object>,
): Promise<Response> {
  const stub = getTgStub(c.env);
  if (!stub) return c.json({ error: "telegram driver not configured" }, 404);
  return respondWithRpc(c, () => run(stub));
}

async function tgJsonRoute<T extends object>(
  c: IContext,
  parse: (body: unknown) => T | null,
  run: (stub: ITgBridgeStub, input: T) => Promise<object>,
): Promise<Response> {
  const stub = getTgStub(c.env);
  if (!stub) return c.json({ error: "telegram driver not configured" }, 404);
  const parsed = parseJsonText(await c.req.text());
  if (!parsed.ok) return c.json({ error: "invalid json" }, 400);
  const input = parse(parsed.value);
  if (input === null) return c.json({ error: "invalid input" }, 400);
  return respondWithRpc(c, () => run(stub, input));
}

function tgLoginStatusRoute(c: IContext): Promise<Response> {
  return tgRoute(c, (stub) => stub.loginStatus());
}

function tgLoginQrRoute(c: IContext): Promise<Response> {
  return tgRoute(c, (stub) => stub.loginQr());
}

function tgReloginRoute(c: IContext): Promise<Response> {
  return tgRoute(c, (stub) => stub.relogin());
}

function tgLoginPhoneRoute(c: IContext): Promise<Response> {
  return tgJsonRoute(c, parsePhoneInput, (stub, input) =>
    stub.loginPhone(input),
  );
}

function tgLoginCodeRoute(c: IContext): Promise<Response> {
  return tgJsonRoute(c, parseCodeInput, (stub, input) => stub.loginCode(input));
}

function tgLoginPasswordRoute(c: IContext): Promise<Response> {
  return tgJsonRoute(c, parsePasswordInput, (stub, input) =>
    stub.loginPassword(input),
  );
}

function tgImportSessionRoute(c: IContext): Promise<Response> {
  return tgJsonRoute(c, parseSessionInput, (stub, input) =>
    stub.importSession(input),
  );
}

function tgCreateGroupRoute(c: IContext): Promise<Response> {
  return tgJsonRoute(c, parseGroupInput, (stub, input) =>
    stub.createGroup(input),
  );
}

function tgSendMediaRoute(c: IContext): Promise<Response> {
  return tgJsonRoute(c, parseSendMediaInput, (stub, input) =>
    stub.sendMedia(input),
  );
}

function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

async function tgDownloadRoute(
  c: IContext,
  query: IMediaFileQuery,
): Promise<Response> {
  const stub = getTgStub(c.env);
  if (!stub) return c.json({ error: "telegram driver not configured" }, 404);
  try {
    const media = await stub.downloadMedia(query);
    const bytes = decodeBase64(media.data);
    return new Response(bytes, {
      headers: {
        "content-type": media.mime ?? "application/octet-stream",
        "content-length": String(bytes.byteLength),
      },
    });
  } catch (error) {
    const failure = classifyRpcError(error);
    return c.json(failure.body, failure.status);
  }
}

async function tgMediaRoute(c: IContext): Promise<Response> {
  const query = parseMediaFileQuery({
    chat: c.req.query("chat"),
    id: c.req.query("id"),
  });
  if (!query) return c.json({ error: "chat and id are required" }, 400);
  return tgDownloadRoute(c, query);
}

const noStoreMiddleware: MiddlewareHandler<IBridgeHonoEnv> = async (
  c,
  next,
) => {
  await next();
  c.header("cache-control", "no-store");
};

const driverMiddleware: MiddlewareHandler<IBridgeHonoEnv> = async (c, next) => {
  const fromPath = parsePathDriver(c.req.path);
  if (fromPath.kind === "unknown") {
    return c.json({ error: "unknown driver" }, 404);
  }
  if (fromPath.kind === "choice") {
    c.set("driver", fromPath.choice);
    await next();
    return;
  }
  const driver = resolveDriver(c);
  if (driver === null) return c.json({ error: "invalid driver" }, 400);
  c.set("driver", driver);
  await next();
};

type IBridgeApp = Hono<IBridgeHonoEnv>;

function registerPages(app: IBridgeApp): void {
  app.get("/", (c) => c.html(renderStatusPage()));
  app.get("/log", (c) => c.html(renderLogPage()));
  app.get("/qr", (c) => c.html(renderQrPage()));
}

function registerControlRoutes(app: IBridgeApp, prefix: string): void {
  app.get(`${prefix}/qr.svg`, (c) => qrSvgRoute(c));
  app.get(`${prefix}/status`, (c) =>
    respondWithRpc(c, () => stubFor(c).status()),
  );
  app.post(`${prefix}/start`, (c) =>
    respondWithRpc(c, () => stubFor(c).start()),
  );
  app.post(`${prefix}/stop`, (c) => respondWithRpc(c, () => stubFor(c).stop()));
  app.post(`${prefix}/logout`, (c) =>
    respondWithRpc(c, () => stubFor(c).logout()),
  );
  app.post(`${prefix}/signout`, (c) =>
    respondWithRpc(c, () => stubFor(c).logout()),
  );
  app.get(`${prefix}/pair`, (c) => pairSnapshotRoute(c));
  app.post(`${prefix}/pair`, (c) => pairStartRoute(c));
}

function registerMessageRoutes(app: IBridgeApp, prefix: string): void {
  app.get(`${prefix}/messages`, (c) => messagesRoute(c));
  app.get(`${prefix}/chats`, (c) => chatsRoute(c));
  app.get(`${prefix}/events`, (c) => eventsRoute(c));
  app.get(`${prefix}/event-log`, (c) => eventLogRoute(c));
  app.post(`${prefix}/send`, (c) => sendRoute(c));
  app.post(`${prefix}/edit`, (c) => editRoute(c));
  app.post(`${prefix}/delete`, (c) => deleteRoute(c));
  app.post(`${prefix}/react`, (c) => reactRoute(c));
  app.post(`${prefix}/read`, (c) => readRoute(c));
  app.post(`${prefix}/typing`, (c) => typingRoute(c));
}

function registerMediaRoutes(app: IBridgeApp, prefix: string): void {
  app.get(`${prefix}/media`, (c) => mediaRoute(c));
  app.get(`${prefix}/media/stats`, (c) =>
    respondWithRpc(c, () => stubFor(c).mediaStats()),
  );
  app.get(`${prefix}/media/file`, (c) => mediaFileRoute(c));
  app.post(`${prefix}/media/drain`, (c) => drainMediaRoute(c));
  app.post(`${prefix}/media/retry`, (c) => retryMediaRoute(c));
  app.get(`${prefix}/webhooks`, (c) =>
    respondWithRpc(c, () => stubFor(c).listWebhooks()),
  );
  app.post(`${prefix}/webhooks`, (c) => subscribeRoute(c));
  app.post(`${prefix}/webhooks/delete`, (c) => unsubscribeRoute(c));
}

function registerBridgeRoutes(app: IBridgeApp, prefix: string): void {
  registerControlRoutes(app, prefix);
  registerMessageRoutes(app, prefix);
  registerMediaRoutes(app, prefix);
}

function registerTelegramExtras(app: IBridgeApp, prefix: string): void {
  app.get(`${prefix}/login/status`, (c) => tgLoginStatusRoute(c));
  app.post(`${prefix}/login/qr`, (c) => tgLoginQrRoute(c));
  app.post(`${prefix}/login/phone`, (c) => tgLoginPhoneRoute(c));
  app.post(`${prefix}/login/code`, (c) => tgLoginCodeRoute(c));
  app.post(`${prefix}/login/password`, (c) => tgLoginPasswordRoute(c));
  app.post(`${prefix}/relogin`, (c) => tgReloginRoute(c));
  app.post(`${prefix}/session/import`, (c) => tgImportSessionRoute(c));
  app.post(`${prefix}/group`, (c) => tgCreateGroupRoute(c));
  app.post(`${prefix}/media/send`, (c) => tgSendMediaRoute(c));
}

export function createApp() {
  const app = new Hono<IBridgeHonoEnv>()
    .use("*", noStoreMiddleware)
    .use("*", createAuthMiddleware())
    .use("*", driverMiddleware);
  registerPages(app);
  registerBridgeRoutes(app, "");
  registerTelegramExtras(app, "/telegram");
  app.get("/telegram/media", (c) => tgMediaRoute(c));
  registerBridgeRoutes(app, "/api/whatsapp");
  registerBridgeRoutes(app, "/api/telegram");
  registerTelegramExtras(app, "/api/telegram");
  app
    .notFound((c) => c.json({ error: "not found" }, 404))
    .onError((_error, c) => c.json({ error: "internal error" }, 500));
  return app;
}

export type AppType = ReturnType<typeof createApp>;
