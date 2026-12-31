import { renderQrSvg } from "@rusintez/chat-dob";
import { Hono } from "hono";

import { getTgStub } from "../env.ts";
import {
  getDriverStub,
  handleJsonBodyRoute,
  readEventLimit,
  readMessageLimit,
  respondWithRpc,
  respondWithTg,
  type IBridgeHonoEnv,
  type IContext,
} from "../http.ts";
import {
  parseChatQuery,
  parseDeleteInput,
  parseEditInput,
  parseIdInput,
  parseKindsQuery,
  parseLimitBody,
  parseReactInput,
  parseReadInput,
  parseSendInput,
  parseSinceQuery,
  parseTypingInput,
  parseWebhookInput,
} from "../input.ts";
import { classifyRpcError } from "../responses.ts";
import { createSvgResponse } from "../utils.ts";
import { getMediaFileRoute } from "./media.ts";

const renderTgQrSvg = async (c: IContext) => {
  const stub = getTgStub(c.env);
  if (!stub) return c.json({ error: "telegram driver not configured" }, 404);
  const login = await stub.loginStatus();
  if (!login.qrSvg) return c.json({ error: "no QR code available" }, 404);
  return createSvgResponse(login.qrSvg);
};

const getQrSvgRoute = async (c: IContext) => {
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

export const createDriverControlRoutes = () =>
  new Hono<IBridgeHonoEnv>()
    .get("/qr.svg", (c) => getQrSvgRoute(c))
    .get("/status", (c) => respondWithRpc(c, () => getDriverStub(c).status()))
    .post("/start", (c) => respondWithRpc(c, () => getDriverStub(c).start()))
    .post("/stop", (c) => respondWithRpc(c, () => getDriverStub(c).stop()))
    .post("/logout", (c) => respondWithRpc(c, () => getDriverStub(c).logout()))
    .post("/signout", (c) => respondWithRpc(c, () => getDriverStub(c).logout()))
    .get("/pair", (c) =>
      c.get("driver") === "tg"
        ? respondWithTg(c, (stub) => stub.loginStatus())
        : respondWithRpc(c, () => getDriverStub(c).status()),
    )
    .post("/pair", (c) =>
      c.get("driver") === "tg"
        ? respondWithTg(c, (stub) => stub.loginQr())
        : respondWithRpc(c, () => getDriverStub(c).start()),
    );

export const createDriverMessageReadRoutes = () =>
  new Hono<IBridgeHonoEnv>()
    .get("/messages", (c) =>
      respondWithRpc(c, () =>
        getDriverStub(c).messages({
          limit: readMessageLimit(c),
          chat: parseChatQuery(c.req.query("chat")),
        }),
      ),
    )
    .get("/chats", (c) =>
      respondWithRpc(c, () => getDriverStub(c).chats(readMessageLimit(c))),
    )
    .get("/events", (c) => {
      const stub = getDriverStub(c);
      return respondWithRpc(c, () =>
        stub.events({
          since: parseSinceQuery(c.req.query("since")),
          limit: readEventLimit(c),
          kinds: parseKindsQuery(c.req.query("kinds")),
          chat: parseChatQuery(c.req.query("chat")),
        }),
      );
    })
    .get("/event-log", (c) =>
      respondWithRpc(c, () => getDriverStub(c).eventLog(readEventLimit(c))),
    );

export const createDriverMessageWriteRoutes = () =>
  new Hono<IBridgeHonoEnv>()
    .post("/send", (c) =>
      handleJsonBodyRoute(c, parseSendInput, (stub, input) => stub.send(input)),
    )
    .post("/edit", (c) =>
      handleJsonBodyRoute(c, parseEditInput, (stub, input) => stub.edit(input)),
    )
    .post("/delete", (c) =>
      handleJsonBodyRoute(c, parseDeleteInput, (stub, input) =>
        stub.deleteMessage(input),
      ),
    )
    .post("/react", (c) =>
      handleJsonBodyRoute(c, parseReactInput, (stub, input) =>
        stub.react(input),
      ),
    )
    .post("/read", (c) =>
      handleJsonBodyRoute(c, parseReadInput, (stub, input) =>
        stub.markRead(input),
      ),
    )
    .post("/typing", (c) =>
      handleJsonBodyRoute(c, parseTypingInput, (stub, input) =>
        stub.typing(input),
      ),
    );

const drainMediaRoute = async (c: IContext) => {
  const parsed = parseLimitBody(await c.req.text());
  if (!parsed.ok) return c.json({ error: "invalid limit" }, 400);
  return respondWithRpc(c, async () => ({
    queued: await getDriverStub(c).drainMedia(parsed.limit),
  }));
};

const retryMediaRoute = async (c: IContext) => {
  const parsed = parseLimitBody(await c.req.text());
  if (!parsed.ok) return c.json({ error: "invalid limit" }, 400);
  return respondWithRpc(c, async () => ({
    retried: await getDriverStub(c).retryMedia(parsed.limit),
  }));
};

export const createDriverMediaRoutes = () =>
  new Hono<IBridgeHonoEnv>()
    .get("/media", (c) =>
      respondWithRpc(c, () =>
        getDriverStub(c).media({
          limit: readMessageLimit(c),
          chat: parseChatQuery(c.req.query("chat")),
        }),
      ),
    )
    .get("/media/stats", (c) =>
      respondWithRpc(c, () => getDriverStub(c).mediaStats()),
    )
    .get("/media/file", (c) => getMediaFileRoute(c))
    .post("/media/drain", (c) => drainMediaRoute(c))
    .post("/media/retry", (c) => retryMediaRoute(c));

export const createDriverWebhookRoutes = () =>
  new Hono<IBridgeHonoEnv>()
    .get("/webhooks", (c) =>
      respondWithRpc(c, () => getDriverStub(c).listWebhooks()),
    )
    .post("/webhooks", (c) =>
      handleJsonBodyRoute(c, parseWebhookInput, (stub, input) =>
        stub.subscribe(input),
      ),
    )
    .post("/webhooks/delete", (c) =>
      handleJsonBodyRoute(c, parseIdInput, (stub, input) =>
        stub.unsubscribe(input.id),
      ),
    );

export const createDriverRoutes = () =>
  new Hono<IBridgeHonoEnv>()
    .route("/", createDriverControlRoutes())
    .route("/", createDriverMessageReadRoutes())
    .route("/", createDriverMessageWriteRoutes())
    .route("/", createDriverMediaRoutes())
    .route("/", createDriverWebhookRoutes());
