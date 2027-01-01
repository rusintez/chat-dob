import { Hono } from "hono";

import { createAuthMiddleware } from "./auth.ts";
import { classifyError } from "./errors.ts";
import type { IBridgeHonoEnv } from "./http.ts";
import { assignDriver, setNoStoreHeader } from "./middleware.ts";
import { createDriverRoutes } from "./routes/driver.ts";
import { handleTgMediaRoute } from "./routes/media.ts";
import { createRagRoutes } from "./routes/rag.ts";
import { createTelegramRoutes } from "./routes/telegram.ts";
import { mediaFileQuerySchema } from "./schemas.ts";
import { renderLogPage, renderQrPage, renderStatusPage } from "./ui.ts";
import { validateQuery } from "./validation.ts";

export const createApp = () =>
  new Hono<IBridgeHonoEnv>()
    .use("*", setNoStoreHeader)
    .use("*", createAuthMiddleware())
    .use("*", assignDriver)
    .get("/", (c) => c.html(renderStatusPage()))
    .get("/log", (c) => c.html(renderLogPage()))
    .get("/qr", (c) => c.html(renderQrPage()))
    .route("/", createDriverRoutes())
    .route("/", createRagRoutes())
    .route("/telegram", createTelegramRoutes())
    .get(
      "/telegram/media",
      validateQuery({
        schema: mediaFileQuerySchema,
        message: "chat and id are required",
      }),
      (c) => handleTgMediaRoute(c, c.req.valid("query")),
    )
    .route("/api/whatsapp", createDriverRoutes())
    .route("/api/whatsapp", createRagRoutes())
    .route("/api/telegram", createDriverRoutes())
    .route("/api/telegram", createRagRoutes())
    .route("/api/telegram", createTelegramRoutes())
    .notFound((c) => c.json({ error: "not found" }, 404))
    .onError((error, c) => {
      const failure = classifyError(error);
      if (failure.status >= 500) {
        const detail = `${error.name}: ${error.message}`;
        const line = `${c.req.method} ${c.req.path} failed (${failure.status})`;
        console.error(`[bridge] ${line}: ${detail}`);
      }
      return c.json(failure.body, failure.status);
    });

export type IAppType = ReturnType<typeof createApp>;
