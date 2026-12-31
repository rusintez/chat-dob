import type { IBridgeDriverChoice, IBridgeRpc } from "@rusintez/chat-dob";
import type { Context } from "hono";

import { getStub, getTgStub, type IEnv, type ITgBridgeStub } from "./env.ts";
import {
  DEFAULT_EVENT_LIMIT,
  DEFAULT_MESSAGE_LIMIT,
  MAX_EVENT_LIMIT,
  MAX_MESSAGE_LIMIT,
  parseJsonText,
  parseQueryLimit,
} from "./input.ts";
import { classifyRpcError } from "./responses.ts";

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
  try {
    return c.json(await run());
  } catch (error) {
    const failure = classifyRpcError(error);
    return c.json(failure.body, failure.status);
  }
};

export const readMessageLimit = (c: IContext) => {
  return parseQueryLimit({
    raw: c.req.query("limit"),
    fallback: DEFAULT_MESSAGE_LIMIT,
    max: MAX_MESSAGE_LIMIT,
  });
};

export const readEventLimit = (c: IContext) => {
  return parseQueryLimit({
    raw: c.req.query("limit"),
    fallback: DEFAULT_EVENT_LIMIT,
    max: MAX_EVENT_LIMIT,
  });
};

export const handleJsonBodyRoute = async <T>(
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

export const respondWithTg = async (
  c: IContext,
  run: (stub: ITgBridgeStub) => Promise<object>,
): Promise<Response> => {
  const stub = getTgStub(c.env);
  if (!stub) return c.json({ error: "telegram driver not configured" }, 404);
  return respondWithRpc(c, () => run(stub));
};

export const handleTgJsonRoute = async <T extends object>(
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
