import {
  BRIDGE_DRIVER_HEADER,
  type IBridgeDriverChoice,
  type IBridgeRpc,
} from "@rusintez/chat-dob";
import { Hono, type Context, type MiddlewareHandler } from "hono";

import { createAuthMiddleware } from "./auth.ts";
import {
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

async function qrSvgRoute(c: IContext): Promise<Response> {
  try {
    const status = await stubFor(c).status();
    if (!status.qr) return c.json({ error: "no QR code available" }, 404);
    return svgResponse(renderQrSvg(status.qr));
  } catch (error) {
    const failure = classifyRpcError(error);
    return c.json(failure.body, failure.status);
  }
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

async function tgMediaRoute(c: IContext): Promise<Response> {
  const stub = getTgStub(c.env);
  if (!stub) return c.json({ error: "telegram driver not configured" }, 404);
  const query = parseMediaFileQuery({
    chat: c.req.query("chat"),
    id: c.req.query("id"),
  });
  if (!query) return c.json({ error: "chat and id are required" }, 400);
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

const noStoreMiddleware: MiddlewareHandler<IBridgeHonoEnv> = async (
  c,
  next,
) => {
  await next();
  c.header("cache-control", "no-store");
};

const driverMiddleware: MiddlewareHandler<IBridgeHonoEnv> = async (c, next) => {
  const driver = resolveDriver(c);
  if (driver === null) return c.json({ error: "invalid driver" }, 400);
  c.set("driver", driver);
  await next();
};

export function createApp() {
  return new Hono<IBridgeHonoEnv>()
    .use("*", noStoreMiddleware)
    .use("*", createAuthMiddleware())
    .use("*", driverMiddleware)
    .get("/", (c) => c.html(renderStatusPage()))
    .get("/log", (c) => c.html(renderLogPage()))
    .get("/qr", (c) => c.html(renderQrPage()))
    .get("/qr.svg", (c) => qrSvgRoute(c))
    .get("/status", (c) => respondWithRpc(c, () => stubFor(c).status()))
    .post("/start", (c) => respondWithRpc(c, () => stubFor(c).start()))
    .post("/stop", (c) => respondWithRpc(c, () => stubFor(c).stop()))
    .post("/logout", (c) => respondWithRpc(c, () => stubFor(c).logout()))
    .get("/messages", (c) => messagesRoute(c))
    .get("/chats", (c) => chatsRoute(c))
    .get("/events", (c) => eventsRoute(c))
    .get("/event-log", (c) => eventLogRoute(c))
    .post("/send", (c) => sendRoute(c))
    .post("/edit", (c) => editRoute(c))
    .post("/delete", (c) => deleteRoute(c))
    .post("/react", (c) => reactRoute(c))
    .post("/read", (c) => readRoute(c))
    .post("/typing", (c) => typingRoute(c))
    .get("/media", (c) => mediaRoute(c))
    .get("/media/stats", (c) =>
      respondWithRpc(c, () => stubFor(c).mediaStats()),
    )
    .get("/media/file", (c) => mediaFileRoute(c))
    .post("/media/drain", (c) => drainMediaRoute(c))
    .post("/media/retry", (c) => retryMediaRoute(c))
    .get("/webhooks", (c) => respondWithRpc(c, () => stubFor(c).listWebhooks()))
    .post("/webhooks", (c) => subscribeRoute(c))
    .post("/webhooks/delete", (c) => unsubscribeRoute(c))
    .get("/telegram/login/status", (c) => tgLoginStatusRoute(c))
    .post("/telegram/login/qr", (c) => tgLoginQrRoute(c))
    .post("/telegram/login/phone", (c) => tgLoginPhoneRoute(c))
    .post("/telegram/login/code", (c) => tgLoginCodeRoute(c))
    .post("/telegram/login/password", (c) => tgLoginPasswordRoute(c))
    .post("/telegram/relogin", (c) => tgReloginRoute(c))
    .post("/telegram/session/import", (c) => tgImportSessionRoute(c))
    .post("/telegram/group", (c) => tgCreateGroupRoute(c))
    .post("/telegram/media/send", (c) => tgSendMediaRoute(c))
    .get("/telegram/media", (c) => tgMediaRoute(c))
    .notFound((c) => c.json({ error: "not found" }, 404))
    .onError((_error, c) => c.json({ error: "internal error" }, 500));
}

export type AppType = ReturnType<typeof createApp>;
