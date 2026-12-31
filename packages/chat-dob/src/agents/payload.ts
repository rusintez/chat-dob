import type { IWebhookEventPayload } from "../core/types.ts";

export { parseBridgeWebhookBatch } from "../core/payload.ts";

/** Echoes (`fromMe` and `sentByBridge`) must never be fed back to the model. */
export const isInboundBridgeMessage = (payload: IWebhookEventPayload) => {
  return !(payload.fromMe && payload.sentByBridge);
};

export const formatBridgeMessageText = (payload: IWebhookEventPayload) => {
  if (payload.kind === "text") return payload.body;
  if (payload.body.trim().length > 0) return payload.body;
  return `[${payload.kind}]`;
};
