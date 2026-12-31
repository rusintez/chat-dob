import {
  BRIDGE_DRIVER_HEADER,
  type IBridgeDriverChoice,
} from "@rusintez/chat-dob";
import type { MiddlewareHandler } from "hono";

import {
  getDefaultDriver,
  getDriverChoiceOfRoute,
  parseDriverChoice,
} from "./env.ts";
import { assertHttp } from "./errors.ts";
import type { IBridgeHonoEnv, IContext } from "./http.ts";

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

export const setNoStoreHeader: MiddlewareHandler<IBridgeHonoEnv> = async (
  c,
  next,
) => {
  await next();
  c.header("cache-control", "no-store");
};

export const assignDriver: MiddlewareHandler<IBridgeHonoEnv> = async (
  c,
  next,
) => {
  const fromPath = parsePathDriver(c.req.path);
  assertHttp(fromPath.kind !== "unknown", {
    message: "unknown driver",
    status: 404,
  });
  if (fromPath.kind === "choice") {
    c.set("driver", fromPath.choice);
    await next();
    return;
  }
  const driver = resolveDriver(c);
  assertHttp(driver, { message: "invalid driver", status: 400 });
  c.set("driver", driver);
  await next();
};
