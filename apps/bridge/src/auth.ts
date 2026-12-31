import type { MiddlewareHandler } from "hono";

import type { IEnv } from "./env.ts";

// HTML shells carry no data; their scripts fetch JSON with a Bearer token
// kept in localStorage. Every data route requires the token.
export const PUBLIC_PATHS: readonly string[] = ["/", "/log", "/qr"];

export function equalTokens({
  left,
  right,
}: {
  readonly left: string;
  readonly right: string;
}): boolean {
  const max = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let index = 0; index < max; index += 1) {
    const a = left.charCodeAt(index) || 0;
    const b = right.charCodeAt(index) || 0;
    diff |= a ^ b;
  }
  return diff === 0;
}

export function parseBearer(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer +(.+)$/i.exec(header.trim());
  if (!match) return null;
  const token = match[1]?.trim() ?? "";
  return token.length > 0 ? token : null;
}

export function isAuthOpen(env: IEnv): boolean {
  return (env.BRIDGE_TOKEN ?? "").trim().length === 0;
}

export function isAuthorized({
  env,
  header,
}: {
  readonly env: IEnv;
  readonly header: string | undefined;
}): boolean {
  if (isAuthOpen(env)) return true;
  const expected = (env.BRIDGE_TOKEN ?? "").trim();
  const provided = parseBearer(header);
  if (!provided) return false;
  return equalTokens({ left: provided, right: expected });
}

export function isPublicPath(path: string): boolean {
  return PUBLIC_PATHS.includes(path);
}

export function createAuthMiddleware<
  E extends { Bindings: IEnv } = { Bindings: IEnv },
>(): MiddlewareHandler<E> {
  return async (c, next) => {
    if (isPublicPath(c.req.path)) return next();
    const header = c.req.header("authorization");
    if (!isAuthorized({ env: c.env, header })) {
      return c.json({ error: "unauthorized" }, 401);
    }
    return next();
  };
}
