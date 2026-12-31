import {
  Message,
  parseMarkdown,
  stringifyMarkdown,
  type AdapterPostableMessage,
  type Attachment,
  type Author,
  type EmojiValue,
  type FormattedContent,
} from "chat";

import type { IBridgeClient } from "../core/client.ts";
import { BridgeUnsupportedError } from "../core/errors.ts";
import { parseMessagePayload } from "../core/payload.ts";
import type { IBridgeMessageRow, IWebhookEventPayload } from "../core/types.ts";
import { BridgeValidationError } from "./errors.ts";

export type IBridgeRawMessage = {
  readonly payload: IWebhookEventPayload;
  readonly threadId: string;
};

export type IBridgeMessageInput = {
  readonly payload: IWebhookEventPayload;
  readonly threadId: string;
  readonly client: IBridgeClient;
};

type IBridgeAttachmentType = Attachment["type"];

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const getAttachmentTypeForKind = (
  kind: string,
): IBridgeAttachmentType | null => {
  switch (kind) {
    case "image":
    case "sticker":
      return "image";
    case "video":
      return "video";
    case "audio":
      return "audio";
    case "document":
    case "file":
      return "file";
    default:
      return null;
  }
};

const createBridgeAttachment = ({
  payload,
  client,
}: {
  readonly payload: IWebhookEventPayload;
  readonly client: IBridgeClient;
}): Attachment | null => {
  const type = getAttachmentTypeForKind(payload.kind);
  if (!type) return null;
  return {
    type,
    name: `${payload.kind}-${payload.id}`,
    ...(payload.kind === "sticker" ? { mimeType: "image/webp" } : {}),
    fetchMetadata: { chat: payload.chat, id: payload.id },
    fetchData: async () => {
      const response = await client.mediaFile({
        chat: payload.chat,
        id: payload.id,
      });
      return response.arrayBuffer();
    },
  };
};

export const formatBridgePayloadText = (
  payload: IWebhookEventPayload,
): string => {
  if (payload.kind === "text") return payload.body;
  if (payload.body.trim().length > 0) return payload.body;
  return `[${payload.kind}]`;
};

const createBridgeAuthor = (payload: IWebhookEventPayload): Author => {
  const isEcho = payload.sentByBridge === true;
  const fallback = isEcho ? "bridge" : payload.fromMe ? "me" : "unknown";
  const userId = payload.sender ?? fallback;
  return {
    userId,
    userName: userId,
    fullName: payload.sender ?? (isEcho ? "Bridge" : "Unknown"),
    isMe: isEcho,
    isBot: isEcho,
  };
};

export const createBridgeMessage = ({
  payload,
  threadId,
  client,
}: IBridgeMessageInput): Message<unknown> => {
  const text = formatBridgePayloadText(payload);
  const attachment =
    payload.kind === "text"
      ? null
      : createBridgeAttachment({ payload, client });
  const raw: IBridgeRawMessage = { payload, threadId };
  return new Message<unknown>({
    id: payload.id,
    threadId,
    text,
    formatted: parseMarkdown(text),
    raw,
    author: createBridgeAuthor(payload),
    metadata: { dateSent: new Date(payload.ts * 1000), edited: false },
    attachments: attachment ? [attachment] : [],
  });
};

export const createBridgeMessageFromRow = ({
  row,
  threadId,
  client,
}: {
  readonly row: IBridgeMessageRow;
  readonly threadId: string;
  readonly client: IBridgeClient;
}): Message<unknown> => {
  const rawRecord: unknown = row;
  const sentByBridge = isRecord(rawRecord) && rawRecord.sentByBridge === true;
  const payload: IWebhookEventPayload = { ...row, sentByBridge };
  return createBridgeMessage({ payload, threadId, client });
};

export const parseBridgeRawMessage = ({
  raw,
  threadId,
  client,
}: {
  readonly raw: unknown;
  readonly threadId: string;
  readonly client: IBridgeClient;
}): Message<unknown> => {
  const payload = parseMessagePayload(isRecord(raw) ? raw.payload : raw);
  if (!payload) {
    throw new BridgeValidationError("invalid raw bridge message payload");
  }
  return createBridgeMessage({ payload, threadId, client });
};

const assertNoOutboundFiles = (message: unknown): void => {
  if (!isRecord(message)) return;
  const files = message.files;
  if (Array.isArray(files) && files.length > 0) {
    throw new BridgeUnsupportedError("file uploads");
  }
  const attachments = message.attachments;
  if (Array.isArray(attachments) && attachments.length > 0) {
    throw new BridgeUnsupportedError("attachment uploads");
  }
};

export const renderBridgePostableMessage = (
  message: AdapterPostableMessage,
): string => {
  if (typeof message === "string") return message;
  if (!isRecord(message)) {
    throw new BridgeUnsupportedError("card messages");
  }
  assertNoOutboundFiles(message);
  if (typeof message.raw === "string") return message.raw;
  if (typeof message.markdown === "string") return message.markdown;
  if (isRecord(message.ast)) {
    return stringifyMarkdown(message.ast as unknown as FormattedContent);
  }
  throw new BridgeUnsupportedError("card messages");
};

export const renderBridgeEmoji = (emoji: EmojiValue | string): string => {
  return typeof emoji === "string" ? emoji : emoji.toString();
};
