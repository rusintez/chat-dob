const AUTH_MARKERS = [
  "AUTH_KEY_UNREGISTERED",
  "SESSION_REVOKED",
  "SESSION_EXPIRED",
  "USER_DEACTIVATED",
  "USER_DEACTIVATED_BAN",
  "AUTH_KEY_DUPLICATED",
];

const FLOOD_MARKERS = [
  "FLOOD_WAIT",
  "FLOOD_PREMIUM_WAIT",
  "FLOOD_TEST_PHONE_WAIT",
];

const FLOOD_SECONDS = /FLOOD(?:_PREMIUM)?(?:_TEST_PHONE)?_WAIT[^0-9]*(\d+)/i;

export type ITgErrorKind = "auth" | "flood" | "other";

export type ITgErrorInfo = {
  readonly kind: ITgErrorKind;
  readonly text: string;
  readonly seconds: number | null;
};

const readField = (value: unknown, key: string): unknown => {
  if (typeof value !== "object" || value === null) return undefined;
  return (value as Record<string, unknown>)[key];
};

const readErrorText = (error: unknown): string => {
  const explicit = readField(error, "text");
  if (typeof explicit === "string") return explicit;
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  const message = readField(error, "message");
  if (typeof message === "string") return message;
  try {
    return JSON.stringify(error) ?? "unknown error";
  } catch {
    return "unknown error";
  }
};

const readSeconds = (error: unknown, text: string): number | null => {
  const raw = readField(error, "seconds");
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  const match = FLOOD_SECONDS.exec(text);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * Classify an mtcute/RPC error without importing its private RpcError type.
 * Terminal session errors stop the bridge; FLOOD_WAIT pauses reconnects.
 */
export const classifyTgError = (error: unknown): ITgErrorInfo => {
  const raw = readErrorText(error);
  const text = raw.slice(0, 300);
  const upper = raw.toUpperCase();
  const isAuth = AUTH_MARKERS.some((marker) => upper.includes(marker));
  if (isAuth) return { kind: "auth", text, seconds: null };
  const isFlood = FLOOD_MARKERS.some((marker) => upper.includes(marker));
  if (isFlood) {
    return { kind: "flood", text, seconds: readSeconds(error, raw) };
  }
  return { kind: "other", text, seconds: null };
};
