import type { IBridgePhase } from "./types.ts";

export type IWatchdogAction = "none" | "reconnect";

export const decideWatchdog = ({
  phase,
  now,
  lastActivityAt,
  connectingSince,
  staleOpenMs,
  connectTimeoutMs,
}: {
  phase: IBridgePhase;
  now: number;
  lastActivityAt: number;
  connectingSince: number | null;
  staleOpenMs: number;
  connectTimeoutMs: number;
}): IWatchdogAction => {
  if (phase === "open") {
    if (lastActivityAt <= 0) return "none";
    return now - lastActivityAt > staleOpenMs ? "reconnect" : "none";
  }
  if (phase === "connecting" && connectingSince !== null) {
    return now - connectingSince > connectTimeoutMs ? "reconnect" : "none";
  }
  return "none";
};

export const getRetryDelayMs = ({
  failures,
  baseMs,
  maxMs,
}: {
  failures: number;
  baseMs: number;
  maxMs: number;
}): number => {
  const attempt = Math.max(1, Math.min(failures, 10));
  return Math.min(maxMs, baseMs * 2 ** (attempt - 1));
};

export const describeError = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? "unknown error";
  } catch {
    return "unknown error";
  }
};

export const parsePositiveInt = (
  value: string | undefined,
  fallback: number,
): number => {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

export const getStatusCode = (error: unknown): number | undefined => {
  if (typeof error !== "object" || error === null) return undefined;
  const record = error as Record<string, unknown>;
  const direct = record["statusCode"];
  if (typeof direct === "number") return direct;
  const output = record["output"];
  if (typeof output !== "object" || output === null) return undefined;
  const code = (output as Record<string, unknown>)["statusCode"];
  return typeof code === "number" ? code : undefined;
};
