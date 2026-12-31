import { Hono } from "hono";

import { respondWithTg, type IBridgeHonoEnv } from "../http.ts";
import {
  codeBodySchema,
  groupBodySchema,
  passwordBodySchema,
  phoneBodySchema,
  sendMediaBodySchema,
  sessionBodySchema,
} from "../schemas.ts";
import { validateJson } from "../validation.ts";

export const createTelegramRoutes = () =>
  new Hono<IBridgeHonoEnv>()
    .get("/login/status", (c) => respondWithTg(c, (stub) => stub.loginStatus()))
    .post("/login/qr", (c) => respondWithTg(c, (stub) => stub.loginQr()))
    .post("/login/phone", validateJson({ schema: phoneBodySchema }), (c) =>
      respondWithTg(c, (stub) => stub.loginPhone(c.req.valid("json"))),
    )
    .post("/login/code", validateJson({ schema: codeBodySchema }), (c) =>
      respondWithTg(c, (stub) => stub.loginCode(c.req.valid("json"))),
    )
    .post(
      "/login/password",
      validateJson({ schema: passwordBodySchema }),
      (c) =>
        respondWithTg(c, (stub) => stub.loginPassword(c.req.valid("json"))),
    )
    .post("/relogin", (c) => respondWithTg(c, (stub) => stub.relogin()))
    .post("/session/import", validateJson({ schema: sessionBodySchema }), (c) =>
      respondWithTg(c, (stub) => stub.importSession(c.req.valid("json"))),
    )
    .post("/group", validateJson({ schema: groupBodySchema }), (c) =>
      respondWithTg(c, (stub) => stub.createGroup(c.req.valid("json"))),
    )
    .post("/media/send", validateJson({ schema: sendMediaBodySchema }), (c) =>
      respondWithTg(c, (stub) => stub.sendMedia(c.req.valid("json"))),
    );
