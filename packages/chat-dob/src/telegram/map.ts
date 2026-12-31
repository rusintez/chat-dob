import { getMarkedPeerId } from "@mtcute/core";
import type {
  Audio,
  Document,
  Message,
  MessageMedia,
  Photo,
  Poll,
  RawDocument,
  RawUpdateInfo,
  Sticker,
  Video,
  Voice,
  tl,
} from "@mtcute/web";

import type {
  ITgMediaInput,
  ITgMessageInput,
  ITgServiceInput,
} from "./normalize.ts";
import { mediaKindFromType } from "./normalize.ts";

export type ITgMappedReaction = {
  readonly chatId: number;
  readonly topicId: number | null;
  readonly id: string;
  readonly emoji: string | null;
};

export type ITgMediaFileMeta = {
  readonly mime: string | null;
  readonly fileName: string | null;
  readonly size: number | null;
};

function serializeMediaKey(fileId: string): string {
  return JSON.stringify({ fileId });
}

function mapDocumentMedia(media: RawDocument): ITgMediaInput {
  return {
    kind: mediaKindFromType(media.type),
    mediaKey: serializeMediaKey(media.fileId),
    mime: media.mimeType || null,
    fileName: media.fileName,
    size: media.fileSize ?? null,
  };
}

function mapPhoto(media: Photo): ITgMediaInput {
  return {
    kind: "image",
    mediaKey: serializeMediaKey(media.fileId),
    mime: "image/jpeg",
    fileName: null,
    size: media.fileSize ?? null,
  };
}

function mapVideo(media: Video): ITgMediaInput {
  return {
    ...mapDocumentMedia(media),
    kind: "video",
    durationSec: media.duration,
    isRound: media.isRound,
    isAnimation: media.isAnimation,
  };
}

function mapVoice(media: Voice): ITgMediaInput {
  return {
    ...mapDocumentMedia(media),
    kind: "voice",
    durationSec: media.duration,
  };
}

function mapAudio(media: Audio): ITgMediaInput {
  return {
    ...mapDocumentMedia(media),
    kind: "audio",
    durationSec: media.duration,
    title: media.title,
  };
}

function mapSticker(media: Sticker): ITgMediaInput {
  return { ...mapDocumentMedia(media), kind: "sticker", emoji: media.emoji };
}

function mapDocument(media: Document): ITgMediaInput {
  return { ...mapDocumentMedia(media), kind: "document" };
}

function mapPoll(media: Poll): ITgMediaInput {
  return { kind: "poll", question: media.question };
}

function mapVisualMedia(
  media: Exclude<NonNullable<MessageMedia>, { type: "webpage" }>,
): ITgMediaInput | null {
  if (media.type === "photo") return mapPhoto(media);
  if (media.type === "video") return mapVideo(media);
  if (media.type === "voice") return mapVoice(media);
  if (media.type === "audio") return mapAudio(media);
  return null;
}

function mapOtherMedia(
  media: Exclude<NonNullable<MessageMedia>, { type: "webpage" }>,
): ITgMediaInput {
  if (media.type === "sticker") return mapSticker(media);
  if (media.type === "document") return mapDocument(media);
  if (media.type === "poll") return mapPoll(media);
  return { kind: "other" };
}

export function mapMessageMedia(media: MessageMedia): ITgMediaInput | null {
  if (!media) return null;
  if (media.type === "webpage") return null;
  return mapVisualMedia(media) ?? mapOtherMedia(media);
}

export function readMediaDownloadMeta(
  media: Exclude<MessageMedia, null>,
): ITgMediaFileMeta {
  const mapped = mapMessageMedia(media);
  return {
    mime: mapped?.mime ?? null,
    fileName: mapped?.fileName ?? null,
    size: mapped?.size ?? null,
  };
}

function mapTopicId(message: Message): number | null {
  if (!message.isTopicMessage) return null;
  return message.replyToMessage?.threadId ?? null;
}

export function mapMessage(message: Message): ITgMessageInput {
  const topicId = mapTopicId(message);
  return {
    id: String(message.id),
    chatId: message.chat.id,
    ...(topicId !== null ? { topicId } : {}),
    ts: Math.floor(message.date.getTime() / 1000),
    fromMe: message.isOutgoing,
    sender: message.sender.displayName,
    text: message.text,
    media: mapMessageMedia(message.media),
  };
}

function readActionDetail(action: unknown): string | null {
  if (typeof action !== "object" || action === null) return null;
  const record = action as Record<string, unknown>;
  const title = record["title"];
  if (typeof title === "string") return title;
  const users = record["users"];
  if (Array.isArray(users)) return `${users.length} user(s)`;
  return null;
}

export function mapServiceMessage(message: Message): ITgServiceInput {
  const topicId = mapTopicId(message);
  const action = message.action;
  return {
    chatId: message.chat.id,
    ...(topicId !== null ? { topicId } : {}),
    ts: Math.floor(message.date.getTime() / 1000),
    action: action?.type ?? "service",
    sender: message.sender.displayName,
    detail: readActionDetail(action),
  };
}

function formatReactionEmoji(reaction: tl.TypeReaction): string | null {
  if (reaction._ === "reactionEmoji") return reaction.emoticon;
  if (reaction._ === "reactionCustomEmoji") {
    return `custom:${String(reaction.documentId)}`;
  }
  return null;
}

function formatReactionEmojiList(
  reactions: tl.TypeMessageReactions,
): string | null {
  const chosen = reactions.results.filter(
    (item) => item.chosenOrder !== undefined,
  );
  const active = chosen.length > 0 ? chosen : reactions.results;
  const emojis = active
    .map((item) => formatReactionEmoji(item.reaction))
    .filter((value): value is string => value !== null);
  return emojis.length > 0 ? emojis.join(" ") : null;
}

export function mapReactionUpdate(
  info: RawUpdateInfo,
): ITgMappedReaction | null {
  const update = info.update;
  if (update._ !== "updateMessageReactions") return null;
  return {
    chatId: getMarkedPeerId(update.peer),
    topicId: update.topMsgId ?? null,
    id: String(update.msgId),
    emoji: formatReactionEmojiList(update.reactions),
  };
}
