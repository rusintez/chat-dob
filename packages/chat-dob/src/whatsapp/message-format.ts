import {
  getContentType,
  jidNormalizedUser,
  normalizeMessageContent,
  type proto,
  type WAMessage,
} from "baileys";

import type { IBridgeMessageRow } from "../core/types.ts";

type IMessageSummary = { readonly kind: string; readonly body: string };

type IDescribe = (content: proto.IMessage) => IMessageSummary | null;

const getCaption = (media: object): string | null => {
  if (!("caption" in media)) return null;
  const caption = media.caption;
  return typeof caption === "string" && caption.length > 0 ? caption : null;
};

const describeMedia = (
  kind: string,
  media: object | null | undefined,
): IMessageSummary | null => {
  if (!media) return null;
  const caption = getCaption(media);
  return { kind, body: `[${kind}]${caption ? ` ${caption}` : ""}` };
};

const describeAudio = (content: proto.IMessage): IMessageSummary | null => {
  const audio = content.audioMessage;
  if (!audio) return null;
  const seconds = Number(audio.seconds ?? 0);
  const label = audio.ptt ? "voice note" : "audio";
  return {
    kind: "audio",
    body: `[${label}${seconds > 0 ? ` ${seconds}s` : ""}]`,
  };
};

const describeDocument = (content: proto.IMessage): IMessageSummary | null => {
  const document = content.documentMessage;
  if (!document) return null;
  const name = document.fileName ?? "file";
  const caption = document.caption ? ` ${document.caption}` : "";
  return { kind: "document", body: `[document: ${name}]${caption}` };
};

const DESCRIBE: Record<string, IDescribe | undefined> = {
  conversation: (content) => ({
    kind: "text",
    body: content.conversation ?? "",
  }),
  extendedTextMessage: (content) => ({
    kind: "text",
    body: content.extendedTextMessage?.text ?? "",
  }),
  imageMessage: (content) => describeMedia("image", content.imageMessage),
  videoMessage: (content) => describeMedia("video", content.videoMessage),
  stickerMessage: (content) => describeMedia("sticker", content.stickerMessage),
  audioMessage: describeAudio,
  documentMessage: describeDocument,
  locationMessage: () => ({ kind: "location", body: "[location]" }),
  liveLocationMessage: () => ({ kind: "location", body: "[live location]" }),
  contactMessage: (content) => ({
    kind: "contact",
    body: `[contact: ${content.contactMessage?.displayName ?? ""}]`,
  }),
};

export const describeMessage = (message: WAMessage): IMessageSummary | null => {
  const content = normalizeMessageContent(message.message);
  if (!content) return null;
  const type = getContentType(content);
  if (!type) return null;
  return DESCRIBE[type]?.(content) ?? null;
};

const normalizeJid = (value: string | null | undefined): string | null => {
  return value ? jidNormalizedUser(value) : null;
};

const resolveSender = ({
  message,
  chat,
  fromMe,
}: {
  message: WAMessage;
  chat: string;
  fromMe: boolean;
}): string | null => {
  if (fromMe) return "me";
  if (!chat.endsWith("@g.us")) return chat;
  return normalizeJid(message.key.participant ?? message.participant);
};

export const mapMessageRow = (message: WAMessage): IBridgeMessageRow | null => {
  const id = message.key.id;
  const chat = normalizeJid(message.key.remoteJid);
  if (!id || !chat) return null;
  const summary = describeMessage(message);
  if (!summary) return null;
  const fromMe = Boolean(message.key.fromMe);
  return {
    id,
    chat,
    ts: Number(message.messageTimestamp ?? 0),
    fromMe,
    sender: resolveSender({ message, chat, fromMe }),
    kind: summary.kind,
    body: summary.body,
  };
};

export const mapMessageRows = (
  messages: readonly WAMessage[],
): IBridgeMessageRow[] => {
  const rows: IBridgeMessageRow[] = [];
  for (const message of messages) {
    const row = mapMessageRow(message);
    if (row) rows.push(row);
  }
  return rows;
};
