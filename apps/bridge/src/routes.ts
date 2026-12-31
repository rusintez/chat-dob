import {
  BRIDGE_DRIVER_HEADER,
  type IBridgeDriverChoice,
  type IBridgeRpc,
} from "@rusintez/chat-dob";
import { Hono, type Context, type MiddlewareHandler } from "hono";

import { createAuthMiddleware } from "./auth.ts";
import {
  getDriverChoiceOfRoute,
  getDefaultDriver,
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

const resolveDriver = (c: IContext): IBridgeDriverChoice | null => {
  const raw = c.req.header(BRIDGE_DRIVER_HEADER) ?? c.req.query("driver");
  if (raw === undefined || raw.trim() === "") return getDefaultDriver(c.env);
  return parseDriverChoice(raw);
};

type IPathDriver =
  | { readonly kind: "none" }
  | { readonly kind: "choice"; readonly choice: IBridgeDriverChoice }
  | { readonly kind: "unknown" };

const parsePathDriver = (path: string): IPathDriver => {
  if (!path.startsWith("/api/")) return { kind: "none" };
  const name = path.slice("/api/".length).split("/")[0] ?? "";
  const choice = getDriverChoiceOfRoute(name);
  return choice === null ? { kind: "unknown" } : { kind: "choice", choice };
};

const getDriverStub = (c: IContext): IBridgeRpc => {
  return getStub(c.env, c.get("driver"));
};

const respondWithRpc = async <T extends object>(
  c: IContext,
  run: () => Promise<T>,
): Promise<Response> => {
  try {
    return c.json(await run());
  } catch (error) {
    const failure = classifyRpcError(error);
    return c.json(failure.body, failure.status);
  }
};

const readMessageLimit = (c: IContext): number => {
  return parseQueryLimit({
    raw: c.req.query("limit"),
    fallback: DEFAULT_MESSAGE_LIMIT,
    max: MAX_MESSAGE_LIMIT,
  });
};

const readEventLimit = (c: IContext): number => {
  return parseQueryLimit({
    raw: c.req.query("limit"),
    fallback: DEFAULT_EVENT_LIMIT,
    max: MAX_EVENT_LIMIT,
  });
};

const listMessagesRoute = (c: IContext): Promise<Response> => {
  const limit = readMessageLimit(c);
  const chat = parseChatQuery(c.req.query("chat"));
  return respondWithRpc(c, () => getDriverStub(c).messages({ limit, chat }));
};

const listChatsRoute = (c: IContext): Promise<Response> => {
  return respondWithRpc(c, () => getDriverStub(c).chats(readMessageLimit(c)));
};

const listEventsRoute = (c: IContext): Promise<Response> => {
  const stub = getDriverStub(c);
  return respondWithRpc(c, () =>
    stub.events({
      since: parseSinceQuery(c.req.query("since")),
      limit: readEventLimit(c),
      kinds: parseKindsQuery(c.req.query("kinds")),
      chat: parseChatQuery(c.req.query("chat")),
    }),
  );
};

const listEventLogRoute = (c: IContext): Promise<Response> => {
  return respondWithRpc(c, () => getDriverStub(c).eventLog(readEventLimit(c)));
};

const listMediaRoute = (c: IContext): Promise<Response> => {
  const limit = readMessageLimit(c);
  const chat = parseChatQuery(c.req.query("chat"));
  return respondWithRpc(c, () => getDriverStub(c).media({ limit, chat }));
};

const handleJsonBodyRoute = async <T>(
  c: IContext,
  parse: (body: unknown) => T | null,
  run: (stub: IBridgeRpc, input: T) => Promise<object>,
): Promise<Response> => {
  const parsed = parseJsonText(await c.req.text());
  if (!parsed.ok) return c.json({ error: "invalid json" }, 400);
  const input = parse(parsed.value);
  if (input === null) return c.json({ error: "invalid input" }, 400);
  return respondWithRpc(c, () => run(getDriverStub(c), input));
};

const sendMessageRoute = (c: IContext): Promise<Response> => {
  return handleJsonBodyRoute(c, parseSendInput, (stub, input) =>
    stub.send(input),
  );
};

const editMessageRoute = (c: IContext): Promise<Response> => {
  return handleJsonBodyRoute(c, parseEditInput, (stub, input) =>
    stub.edit(input),
  );
};

const deleteMessageRoute = (c: IContext): Promise<Response> => {
  return handleJsonBodyRoute(c, parseDeleteInput, (stub, input) =>
    stub.deleteMessage(input),
  );
};

const reactRoute = (c: IContext): Promise<Response> => {
  return handleJsonBodyRoute(c, parseReactInput, (stub, input) =>
    stub.react(input),
  );
};

const markReadRoute = (c: IContext): Promise<Response> => {
  return handleJsonBodyRoute(c, parseReadInput, (stub, input) =>
    stub.markRead(input),
  );
};

const setTypingRoute = (c: IContext): Promise<Response> => {
  return handleJsonBodyRoute(c, parseTypingInput, (stub, input) =>
    stub.typing(input),
  );
};

const subscribeWebhookRoute = (c: IContext): Promise<Response> => {
  return handleJsonBodyRoute(c, parseWebhookInput, (stub, input) =>
    stub.subscribe(input),
  );
};

const unsubscribeWebhookRoute = (c: IContext): Promise<Response> => {
  return handleJsonBodyRoute(c, parseIdInput, (stub, input) =>
    stub.unsubscribe(input.id),
  );
};

const streamMedia = async (
  c: IContext,
  query: IMediaFileQuery,
): Promise<Response> => {
  const stub = getDriverStub(c);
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
};

const getMediaFileRoute = async (c: IContext): Promise<Response> => {
  const query = parseMediaFileQuery({
    chat: c.req.query("chat"),
    id: c.req.query("id"),
  });
  if (!query) return c.json({ error: "chat and id are required" }, 400);
  if (c.get("driver") === "tg") return handleTgDownloadRoute(c, query);
  try {
    return await streamMedia(c, query);
  } catch (error) {
    const failure = classifyRpcError(error);
    return c.json(failure.body, failure.status);
  }
};

const drainMediaRoute = async (c: IContext): Promise<Response> => {
  const parsed = parseLimitBody(await c.req.text());
  if (!parsed.ok) return c.json({ error: "invalid limit" }, 400);
  return respondWithRpc(c, async () => ({
    queued: await getDriverStub(c).drainMedia(parsed.limit),
  }));
};

const retryMediaRoute = async (c: IContext): Promise<Response> => {
  const parsed = parseLimitBody(await c.req.text());
  if (!parsed.ok) return c.json({ error: "invalid limit" }, 400);
  return respondWithRpc(c, async () => ({
    retried: await getDriverStub(c).retryMedia(parsed.limit),
  }));
};

const createSvgResponse = (svg: string): Response => {
  return new Response(svg, {
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": "no-store",
    },
  });
};

const renderTgQrSvg = async (c: IContext): Promise<Response> => {
  const stub = getTgStub(c.env);
  if (!stub) return c.json({ error: "telegram driver not configured" }, 404);
  const login = await stub.loginStatus();
  if (!login.qrSvg) return c.json({ error: "no QR code available" }, 404);
  return createSvgResponse(login.qrSvg);
};

const getQrSvgRoute = async (c: IContext): Promise<Response> => {
  try {
    if (c.get("driver") === "tg") return await renderTgQrSvg(c);
    const status = await getDriverStub(c).status();
    if (!status.qr) return c.json({ error: "no QR code available" }, 404);
    return createSvgResponse(renderQrSvg(status.qr));
  } catch (error) {
    const failure = classifyRpcError(error);
    return c.json(failure.body, failure.status);
  }
};

const getPairSnapshotRoute = (c: IContext): Promise<Response> => {
  if (c.get("driver") === "tg")
    return handleTgRoute(c, (stub) => stub.loginStatus());
  return respondWithRpc(c, () => getDriverStub(c).status());
};

const startPairRoute = (c: IContext): Promise<Response> => {
  if (c.get("driver") === "tg")
    return handleTgRoute(c, (stub) => stub.loginQr());
  return respondWithRpc(c, () => getDriverStub(c).start());
};

const handleTgRoute = async (
  c: IContext,
  run: (stub: ITgBridgeStub) => Promise<object>,
): Promise<Response> => {
  const stub = getTgStub(c.env);
  if (!stub) return c.json({ error: "telegram driver not configured" }, 404);
  return respondWithRpc(c, () => run(stub));
};

const handleTgJsonRoute = async <T extends object>(
  c: IContext,
  parse: (body: unknown) => T | null,
  run: (stub: ITgBridgeStub, input: T) => Promise<object>,
): Promise<Response> => {
  const stub = getTgStub(c.env);
  if (!stub) return c.json({ error: "telegram driver not configured" }, 404);
  const parsed = parseJsonText(await c.req.text());
  if (!parsed.ok) return c.json({ error: "invalid json" }, 400);
  const input = parse(parsed.value);
  if (input === null) return c.json({ error: "invalid input" }, 400);
  return respondWithRpc(c, () => run(stub, input));
};

const handleTgLoginStatusRoute = (c: IContext): Promise<Response> => {
  return handleTgRoute(c, (stub) => stub.loginStatus());
};

const handleTgLoginQrRoute = (c: IContext): Promise<Response> => {
  return handleTgRoute(c, (stub) => stub.loginQr());
};

const handleTgReloginRoute = (c: IContext): Promise<Response> => {
  return handleTgRoute(c, (stub) => stub.relogin());
};

const handleTgLoginPhoneRoute = (c: IContext): Promise<Response> => {
  return handleTgJsonRoute(c, parsePhoneInput, (stub, input) =>
    stub.loginPhone(input),
  );
};

const handleTgLoginCodeRoute = (c: IContext): Promise<Response> => {
  return handleTgJsonRoute(c, parseCodeInput, (stub, input) =>
    stub.loginCode(input),
  );
};

const handleTgLoginPasswordRoute = (c: IContext): Promise<Response> => {
  return handleTgJsonRoute(c, parsePasswordInput, (stub, input) =>
    stub.loginPassword(input),
  );
};

const handleTgImportSessionRoute = (c: IContext): Promise<Response> => {
  return handleTgJsonRoute(c, parseSessionInput, (stub, input) =>
    stub.importSession(input),
  );
};

const handleTgCreateGroupRoute = (c: IContext): Promise<Response> => {
  return handleTgJsonRoute(c, parseGroupInput, (stub, input) =>
    stub.createGroup(input),
  );
};

const handleTgSendMediaRoute = (c: IContext): Promise<Response> => {
  return handleTgJsonRoute(c, parseSendMediaInput, (stub, input) =>
    stub.sendMedia(input),
  );
};

const decodeBase64 = (value: string): Uint8Array => {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
};

const handleTgDownloadRoute = async (
  c: IContext,
  query: IMediaFileQuery,
): Promise<Response> => {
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
};

const handleTgMediaRoute = async (c: IContext): Promise<Response> => {
  const query = parseMediaFileQuery({
    chat: c.req.query("chat"),
    id: c.req.query("id"),
  });
  if (!query) return c.json({ error: "chat and id are required" }, 400);
  return handleTgDownloadRoute(c, query);
};

const setNoStoreHeader: MiddlewareHandler<IBridgeHonoEnv> = async (c, next) => {
  await next();
  c.header("cache-control", "no-store");
};

const assignDriver: MiddlewareHandler<IBridgeHonoEnv> = async (c, next) => {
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

const registerPages = (app: IBridgeApp): void => {
  app.get("/", (c) => c.html(renderStatusPage()));
  app.get("/log", (c) => c.html(renderLogPage()));
  app.get("/qr", (c) => c.html(renderQrPage()));
};

const registerControlRoutes = (app: IBridgeApp, prefix: string): void => {
  app.get(`${prefix}/qr.svg`, (c) => getQrSvgRoute(c));
  app.get(`${prefix}/status`, (c) =>
    respondWithRpc(c, () => getDriverStub(c).status()),
  );
  app.post(`${prefix}/start`, (c) =>
    respondWithRpc(c, () => getDriverStub(c).start()),
  );
  app.post(`${prefix}/stop`, (c) =>
    respondWithRpc(c, () => getDriverStub(c).stop()),
  );
  app.post(`${prefix}/logout`, (c) =>
    respondWithRpc(c, () => getDriverStub(c).logout()),
  );
  app.post(`${prefix}/signout`, (c) =>
    respondWithRpc(c, () => getDriverStub(c).logout()),
  );
  app.get(`${prefix}/pair`, (c) => getPairSnapshotRoute(c));
  app.post(`${prefix}/pair`, (c) => startPairRoute(c));
};

const registerMessageRoutes = (app: IBridgeApp, prefix: string): void => {
  app.get(`${prefix}/messages`, (c) => listMessagesRoute(c));
  app.get(`${prefix}/chats`, (c) => listChatsRoute(c));
  app.get(`${prefix}/events`, (c) => listEventsRoute(c));
  app.get(`${prefix}/event-log`, (c) => listEventLogRoute(c));
  app.post(`${prefix}/send`, (c) => sendMessageRoute(c));
  app.post(`${prefix}/edit`, (c) => editMessageRoute(c));
  app.post(`${prefix}/delete`, (c) => deleteMessageRoute(c));
  app.post(`${prefix}/react`, (c) => reactRoute(c));
  app.post(`${prefix}/read`, (c) => markReadRoute(c));
  app.post(`${prefix}/typing`, (c) => setTypingRoute(c));
};

const registerMediaRoutes = (app: IBridgeApp, prefix: string): void => {
  app.get(`${prefix}/media`, (c) => listMediaRoute(c));
  app.get(`${prefix}/media/stats`, (c) =>
    respondWithRpc(c, () => getDriverStub(c).mediaStats()),
  );
  app.get(`${prefix}/media/file`, (c) => getMediaFileRoute(c));
  app.post(`${prefix}/media/drain`, (c) => drainMediaRoute(c));
  app.post(`${prefix}/media/retry`, (c) => retryMediaRoute(c));
  app.get(`${prefix}/webhooks`, (c) =>
    respondWithRpc(c, () => getDriverStub(c).listWebhooks()),
  );
  app.post(`${prefix}/webhooks`, (c) => subscribeWebhookRoute(c));
  app.post(`${prefix}/webhooks/delete`, (c) => unsubscribeWebhookRoute(c));
};

const registerBridgeRoutes = (app: IBridgeApp, prefix: string): void => {
  registerControlRoutes(app, prefix);
  registerMessageRoutes(app, prefix);
  registerMediaRoutes(app, prefix);
};

const registerTelegramExtras = (app: IBridgeApp, prefix: string): void => {
  app.get(`${prefix}/login/status`, (c) => handleTgLoginStatusRoute(c));
  app.post(`${prefix}/login/qr`, (c) => handleTgLoginQrRoute(c));
  app.post(`${prefix}/login/phone`, (c) => handleTgLoginPhoneRoute(c));
  app.post(`${prefix}/login/code`, (c) => handleTgLoginCodeRoute(c));
  app.post(`${prefix}/login/password`, (c) => handleTgLoginPasswordRoute(c));
  app.post(`${prefix}/relogin`, (c) => handleTgReloginRoute(c));
  app.post(`${prefix}/session/import`, (c) => handleTgImportSessionRoute(c));
  app.post(`${prefix}/group`, (c) => handleTgCreateGroupRoute(c));
  app.post(`${prefix}/media/send`, (c) => handleTgSendMediaRoute(c));
};

export const createApp = () => {
  const app = new Hono<IBridgeHonoEnv>()
    .use("*", setNoStoreHeader)
    .use("*", createAuthMiddleware())
    .use("*", assignDriver);
  registerPages(app);
  registerBridgeRoutes(app, "");
  registerTelegramExtras(app, "/telegram");
  app.get("/telegram/media", (c) => handleTgMediaRoute(c));
  registerBridgeRoutes(app, "/api/whatsapp");
  registerBridgeRoutes(app, "/api/telegram");
  registerTelegramExtras(app, "/api/telegram");
  app
    .notFound((c) => c.json({ error: "not found" }, 404))
    .onError((_error, c) => c.json({ error: "internal error" }, 500));
  return app;
};

export type IAppType = ReturnType<typeof createApp>;
