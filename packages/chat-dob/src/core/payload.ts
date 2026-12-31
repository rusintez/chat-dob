import type { IWebhookEventPayload } from "./types.ts";

type IMessageCore = {
  readonly id: string;
  readonly chat: string;
  readonly ts: number;
  readonly fromMe: boolean;
  readonly kind: string;
  readonly body: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isString = (value: unknown): value is string => {
  return typeof value === "string";
};

const isNumber = (value: unknown): value is number => {
  return typeof value === "number";
};

const isBoolean = (value: unknown): value is boolean => {
  return typeof value === "boolean";
};

const isNullableString = (value: unknown): value is string | null => {
  return value === null || typeof value === "string";
};

const parseMessageCore = (
  value: Record<string, unknown>,
): IMessageCore | null => {
  const { id, chat, ts, kind, body, fromMe } = value;
  if (!isString(id) || !isString(chat)) return null;
  if (!isNumber(ts) || !isString(kind)) return null;
  if (!isString(body) || !isBoolean(fromMe)) return null;
  return { id, chat, ts, fromMe, kind, body };
};

/** Validate a `kind: "message"` event payload stored in the bridge log. */
export const parseMessagePayload = (
  value: unknown,
): IWebhookEventPayload | null => {
  if (!isRecord(value)) return null;
  const core = parseMessageCore(value);
  if (!core) return null;
  if (!isNullableString(value.sender)) return null;
  return {
    ...core,
    sender: value.sender,
    sentByBridge: value.sentByBridge === true,
  };
};

/** Read a nullable message reference from edit/delete/reaction payloads. */
export const parseMessageRef = (
  value: unknown,
): {
  readonly chat: string | null;
  readonly id: string | null;
  readonly sentByBridge: boolean;
} => {
  if (!isRecord(value)) return { chat: null, id: null, sentByBridge: false };
  return {
    chat: typeof value.chat === "string" ? value.chat : null,
    id: typeof value.id === "string" ? value.id : null,
    sentByBridge: value.sentByBridge === true,
  };
};
