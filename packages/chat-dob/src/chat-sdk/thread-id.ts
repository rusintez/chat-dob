import { BridgeValidationError } from "./errors.ts";

export type IBridgeDriver = "wa" | "tg";

export type IBridgeThreadId = {
  readonly driver: IBridgeDriver;
  readonly bridgeId: string;
  readonly chatId: string;
  readonly topicId?: string;
};

const BRIDGE_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

const validateBridgeId = (bridgeId: string): void => {
  if (!BRIDGE_ID_PATTERN.test(bridgeId)) {
    throw new BridgeValidationError(
      `invalid bridge id: ${JSON.stringify(bridgeId)}`,
    );
  }
};

const validateSegment = (value: string, label: string): void => {
  if (value.length === 0 || value.includes(":")) {
    throw new BridgeValidationError(
      `invalid ${label}: ${JSON.stringify(value)}`,
    );
  }
};

const encodeBase64Url = (value: string): string => {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};

const decodeBase64Url = (value: string): string => {
  if (value.length === 0) {
    throw new BridgeValidationError("invalid thread id: empty chat segment");
  }
  const padded = value
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new BridgeValidationError(`invalid base64url chat id: ${value}`);
  }
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
};

export const encodeBridgeThreadId = (thread: IBridgeThreadId): string => {
  validateBridgeId(thread.bridgeId);
  if (thread.driver === "wa") {
    if (thread.topicId !== undefined) {
      throw new BridgeValidationError("wa thread ids do not support topics");
    }
    if (thread.chatId.length === 0) {
      throw new BridgeValidationError("invalid chat id: empty");
    }
    return `wa:${thread.bridgeId}:${encodeBase64Url(thread.chatId)}`;
  }
  validateSegment(thread.chatId, "chat id");
  if (thread.topicId === undefined) {
    return `tg:${thread.bridgeId}:${thread.chatId}`;
  }
  validateSegment(thread.topicId, "topic id");
  return `tg:${thread.bridgeId}:${thread.chatId}:${thread.topicId}`;
};

const decodeWhatsAppThread = ({
  bridgeId,
  parts,
}: {
  readonly bridgeId: string;
  readonly parts: readonly string[];
}): IBridgeThreadId => {
  if (parts.length !== 3) {
    throw new BridgeValidationError("invalid wa thread id: expected 3 parts");
  }
  const chatId = decodeBase64Url(parts[2] ?? "");
  if (chatId.length === 0) {
    throw new BridgeValidationError("invalid wa thread id: empty chat id");
  }
  return { driver: "wa", bridgeId, chatId };
};

const decodeTelegramThread = ({
  bridgeId,
  parts,
}: {
  readonly bridgeId: string;
  readonly parts: readonly string[];
}): IBridgeThreadId => {
  if (parts.length > 4) {
    throw new BridgeValidationError("invalid tg thread id: too many parts");
  }
  const chatId = parts[2] ?? "";
  validateSegment(chatId, "chat id");
  if (parts.length === 3) return { driver: "tg", bridgeId, chatId };
  const topicId = parts[3] ?? "";
  validateSegment(topicId, "topic id");
  return { driver: "tg", bridgeId, chatId, topicId };
};

export const decodeBridgeThreadId = (threadId: string): IBridgeThreadId => {
  const parts = threadId.split(":");
  const driver = parts[0];
  if (driver !== "wa" && driver !== "tg") {
    throw new BridgeValidationError(`unknown thread id driver: ${threadId}`);
  }
  if (parts.length < 3) {
    throw new BridgeValidationError(`malformed thread id: ${threadId}`);
  }
  const bridgeId = parts[1] ?? "";
  validateBridgeId(bridgeId);
  return driver === "wa"
    ? decodeWhatsAppThread({ bridgeId, parts })
    : decodeTelegramThread({ bridgeId, parts });
};

export const getChannelIdFromBridgeThreadId = (threadId: string): string => {
  const thread = decodeBridgeThreadId(threadId);
  if (thread.driver === "wa") return encodeBridgeThreadId(thread);
  return encodeBridgeThreadId({
    driver: "tg",
    bridgeId: thread.bridgeId,
    chatId: thread.chatId,
  });
};
