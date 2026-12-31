import { Hono } from "hono";

import { createAuthMiddleware } from "./auth.ts";
import type { IBridgeHonoEnv } from "./http.ts";
import { assignDriver, setNoStoreHeader } from "./middleware.ts";
import { createDriverRoutes } from "./routes/driver.ts";
import { handleTgMediaRoute } from "./routes/media.ts";
import { createTelegramRoutes } from "./routes/telegram.ts";
import { renderLogPage, renderQrPage, renderStatusPage } from "./ui.ts";

export const createApp = () =>
  new Hono<IBridgeHonoEnv>()
    .use("*", setNoStoreHeader)
    .use("*", createAuthMiddleware())
    .use("*", assignDriver)
    .get("/", (c) => c.html(renderStatusPage()))
    .get("/log", (c) => c.html(renderLogPage()))
    .get("/qr", (c) => c.html(renderQrPage()))
    .route("/", createDriverRoutes())
    .route("/telegram", createTelegramRoutes())
    .get("/telegram/media", (c) => handleTgMediaRoute(c))
    .route("/api/whatsapp", createDriverRoutes())
    .route("/api/telegram", createDriverRoutes())
    .route("/api/telegram", createTelegramRoutes())
    .notFound((c) => c.json({ error: "not found" }, 404))
    .onError((_error, c) => c.json({ error: "internal error" }, 500));

export type IAppType = ReturnType<typeof createApp>;
