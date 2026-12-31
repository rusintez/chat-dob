import type { IBridgeDriverChoice, IBridgeRpc } from "@rusintez/chat-dob";
import type { Context } from "hono";

import { getStub, getTgStub, type IEnv, type ITgBridgeStub } from "./env.ts";
import { assertHttp } from "./errors.ts";

export type IBridgeHonoEnv = {
  Bindings: IEnv;
  Variables: { driver: IBridgeDriverChoice };
};

export type IContext = Context<IBridgeHonoEnv>;

export const getDriverStub = (c: IContext): IBridgeRpc => {
  return getStub(c.env, c.get("driver"));
};

export const respondWithRpc = async <T extends object>(
  c: IContext,
  run: () => Promise<T>,
): Promise<Response> => {
  return c.json(await run());
};

export const respondWithTg = async (
  c: IContext,
  run: (stub: ITgBridgeStub) => Promise<object>,
): Promise<Response> => {
  const stub = getTgStub(c.env);
  assertHttp(stub, { message: "telegram driver not configured", status: 404 });
  return respondWithRpc(c, () => run(stub));
};
