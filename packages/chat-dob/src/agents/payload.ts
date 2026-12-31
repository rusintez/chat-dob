import type {
  IBridgeEventRow,
  IBridgeWebhookBatch,
  IWebhookEventPayload,
} from "../core/types.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

/** Echoes (`fromMe` and `sentByBridge`) must never be fed back to the model. */
export function isInboundBridgeMessage(payload: IWebhookEventPayload): boolean {
  return !(payload.fromMe && payload.sentByBridge);
}

export function formatBridgeMessageText(payload: IWebhookEventPayload): string {
  if (payload.kind === "text") return payload.body;
  if (payload.body.trim().length > 0) return payload.body;
  return `[${payload.kind}]`;
}

function parseBridgeEventRow(value: unknown): IBridgeEventRow | null {
  if (!isRecord(value)) return null;
  const { seq, ts, kind, chat, sender, summary, payload } = value;
  if (typeof seq !== "number" || typeof ts !== "number") return null;
  if (typeof kind !== "string" || typeof summary !== "string") return null;
  if (!isNullableString(chat) || !isNullableString(sender)) return null;
  return { seq, ts, kind, chat, sender, summary, payload };
}

export function parseBridgeWebhookBatch(
  value: unknown,
): IBridgeWebhookBatch | null {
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
}
