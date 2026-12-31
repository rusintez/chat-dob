import { renderQrSvg } from "@rusintez/chat-dob";
import { Hono } from "hono";

import { getTgStub } from "../env.ts";
import { assertHttp } from "../errors.ts";
import {
  getDriverStub,
  respondWithRpc,
  respondWithTg,
  type IBridgeHonoEnv,
  type IContext,
} from "../http.ts";
import {
  chatsQuerySchema,
  deleteBodySchema,
  editBodySchema,
  eventLogQuerySchema,
  eventQuerySchema,
  idBodySchema,
  limitBodySchema,
  mediaFileQuerySchema,
  messageQuerySchema,
  reactBodySchema,
  readBodySchema,
  sendBodySchema,
  typingBodySchema,
  webhookBodySchema,
} from "../schemas.ts";
import { createSvgResponse } from "../utils.ts";
import { validateJson, validateQuery } from "../validation.ts";
import { getMediaFileRoute } from "./media.ts";

const renderTgQrSvg = async (c: IContext) => {
  const stub = getTgStub(c.env);
  assertHttp(stub, { message: "telegram driver not configured", status: 404 });
  const login = await stub.loginStatus();
  assertHttp(login.qrSvg, { message: "no QR code available", status: 404 });
  return createSvgResponse(login.qrSvg);
};

const getQrSvgRoute = async (c: IContext) => {
  if (c.get("driver") === "tg") return renderTgQrSvg(c);
  const status = await getDriverStub(c).status();
  assertHttp(status.qr, { message: "no QR code available", status: 404 });
  return createSvgResponse(renderQrSvg(status.qr));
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
    .get("/messages", validateQuery({ schema: messageQuerySchema }), (c) => {
      const query = c.req.valid("query");
      return respondWithRpc(c, () =>
        getDriverStub(c).messages({ limit: query.limit, chat: query.chat }),
      );
    })
    .get("/chats", validateQuery({ schema: chatsQuerySchema }), (c) => {
      const query = c.req.valid("query");
      return respondWithRpc(c, () => getDriverStub(c).chats(query.limit));
    })
    .get("/events", validateQuery({ schema: eventQuerySchema }), (c) => {
      const query = c.req.valid("query");
      return respondWithRpc(c, () =>
        getDriverStub(c).events({
          since: query.since,
          limit: query.limit,
          kinds: query.kinds,
          chat: query.chat,
        }),
      );
    })
    .get("/event-log", validateQuery({ schema: eventLogQuerySchema }), (c) => {
      const query = c.req.valid("query");
      return respondWithRpc(c, () => getDriverStub(c).eventLog(query.limit));
    });

export const createDriverMessageWriteRoutes = () =>
  new Hono<IBridgeHonoEnv>()
    .post("/send", validateJson({ schema: sendBodySchema }), (c) =>
      respondWithRpc(c, () => getDriverStub(c).send(c.req.valid("json"))),
    )
    .post("/edit", validateJson({ schema: editBodySchema }), (c) =>
      respondWithRpc(c, () => getDriverStub(c).edit(c.req.valid("json"))),
    )
    .post("/delete", validateJson({ schema: deleteBodySchema }), (c) =>
      respondWithRpc(c, () =>
        getDriverStub(c).deleteMessage(c.req.valid("json")),
      ),
    )
    .post("/react", validateJson({ schema: reactBodySchema }), (c) =>
      respondWithRpc(c, () => getDriverStub(c).react(c.req.valid("json"))),
    )
    .post("/read", validateJson({ schema: readBodySchema }), (c) =>
      respondWithRpc(c, () => getDriverStub(c).markRead(c.req.valid("json"))),
    )
    .post("/typing", validateJson({ schema: typingBodySchema }), (c) =>
      respondWithRpc(c, () => getDriverStub(c).typing(c.req.valid("json"))),
    );

export const createDriverMediaRoutes = () =>
  new Hono<IBridgeHonoEnv>()
    .get("/media", validateQuery({ schema: messageQuerySchema }), (c) => {
      const query = c.req.valid("query");
      return respondWithRpc(c, () =>
        getDriverStub(c).media({ limit: query.limit, chat: query.chat }),
      );
    })
    .get("/media/stats", (c) =>
      respondWithRpc(c, () => getDriverStub(c).mediaStats()),
    )
    .get(
      "/media/file",
      validateQuery({
        schema: mediaFileQuerySchema,
        message: "chat and id are required",
      }),
      (c) => getMediaFileRoute(c, c.req.valid("query")),
    )
    .post(
      "/media/drain",
      validateJson({ schema: limitBodySchema, message: "invalid limit" }),
      (c) =>
        respondWithRpc(c, async () => ({
          queued: await getDriverStub(c).drainMedia(c.req.valid("json")),
        })),
    )
    .post(
      "/media/retry",
      validateJson({ schema: limitBodySchema, message: "invalid limit" }),
      (c) =>
        respondWithRpc(c, async () => ({
          retried: await getDriverStub(c).retryMedia(c.req.valid("json")),
        })),
    );

export const createDriverWebhookRoutes = () =>
  new Hono<IBridgeHonoEnv>()
    .get("/webhooks", (c) =>
      respondWithRpc(c, () => getDriverStub(c).listWebhooks()),
    )
    .post("/webhooks", validateJson({ schema: webhookBodySchema }), (c) =>
      respondWithRpc(c, () => getDriverStub(c).subscribe(c.req.valid("json"))),
    )
    .post("/webhooks/delete", validateJson({ schema: idBodySchema }), (c) =>
      respondWithRpc(c, () =>
        getDriverStub(c).unsubscribe(c.req.valid("json").id),
      ),
    );

export const createDriverRoutes = () =>
  new Hono<IBridgeHonoEnv>()
    .route("/", createDriverControlRoutes())
    .route("/", createDriverMessageReadRoutes())
    .route("/", createDriverMessageWriteRoutes())
    .route("/", createDriverMediaRoutes())
    .route("/", createDriverWebhookRoutes());
