import type {
  IBridgeEventRow,
  IBridgeWebhookBatch,
  IWebhookEventPayload,
} from "./types.ts";
import {
  isBoolean,
  isNullableString,
  isNumber,
  isRecord,
  isString,
} from "./utils.ts";

const parseMessageCore = (value: Record<string, unknown>) => {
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

const parseBridgeEventRow = (value: unknown) => {
  if (!isRecord(value)) return null;
  const { seq, ts, kind, chat, sender, summary, payload } = value;
  if (typeof seq !== "number" || typeof ts !== "number") return null;
  if (typeof kind !== "string" || typeof summary !== "string") return null;
  if (!isNullableString(chat) || !isNullableString(sender)) return null;
  return { seq, ts, kind, chat, sender, summary, payload };
};

/** Validate a webhook delivery batch posted by the bridge. */
export const parseBridgeWebhookBatch = (
  value: unknown,
): IBridgeWebhookBatch | null => {
  if (!isRecord(value)) return null;
  if (typeof value.bridgeId !== "string" || typeof value.driver !== "string") {
    return null;
  }
  if (!Array.isArray(value.events)) return null;
  const events: IBridgeEventRow[] = [];
  for (const item of value.events) {
    const row = parseBridgeEventRow(item);
    if (!row) return null;
    events.push(row);
  }
  return { bridgeId: value.bridgeId, driver: value.driver, events };
};
