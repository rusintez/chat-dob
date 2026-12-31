import { Hono } from "hono";

import {
  handleTgJsonRoute,
  respondWithTg,
  type IBridgeHonoEnv,
} from "../http.ts";
import {
  parseCodeInput,
  parseGroupInput,
  parsePasswordInput,
  parsePhoneInput,
  parseSendMediaInput,
  parseSessionInput,
} from "../input.ts";

export const createTelegramRoutes = () =>
  new Hono<IBridgeHonoEnv>()
    .get("/login/status", (c) => respondWithTg(c, (stub) => stub.loginStatus()))
    .post("/login/qr", (c) => respondWithTg(c, (stub) => stub.loginQr()))
    .post("/login/phone", (c) =>
      handleTgJsonRoute(c, parsePhoneInput, (stub, input) =>
        stub.loginPhone(input),
      ),
    )
    .post("/login/code", (c) =>
      handleTgJsonRoute(c, parseCodeInput, (stub, input) =>
        stub.loginCode(input),
      ),
    )
    .post("/login/password", (c) =>
      handleTgJsonRoute(c, parsePasswordInput, (stub, input) =>
        stub.loginPassword(input),
      ),
    )
    .post("/relogin", (c) => respondWithTg(c, (stub) => stub.relogin()))
    .post("/session/import", (c) =>
      handleTgJsonRoute(c, parseSessionInput, (stub, input) =>
        stub.importSession(input),
      ),
    )
    .post("/group", (c) =>
      handleTgJsonRoute(c, parseGroupInput, (stub, input) =>
        stub.createGroup(input),
      ),
    )
    .post("/media/send", (c) =>
      handleTgJsonRoute(c, parseSendMediaInput, (stub, input) =>
        stub.sendMedia(input),
      ),
    );
