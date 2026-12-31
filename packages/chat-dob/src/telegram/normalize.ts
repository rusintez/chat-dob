import type {
  IBridgeEventDraft,
  IBridgeMediaDraft,
  IBridgeMessageRow,
  IWebhookEventPayload,
} from "../core/types.ts";

export type ITgMediaKind =
  | "image"
  | "video"
  | "audio"
  | "voice"
  | "document"
  | "sticker"
  | "poll"
  | "other";

/**
 * Plain media descriptor produced from a mtcute message. Download coordinates
 * are kept as strings so a later workflow can resolve them without mtcute.
 */
export type ITgMediaInput = {
  readonly kind: ITgMediaKind;
  readonly durationSec?: number | null | undefined;
  readonly fileName?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly emoji?: string | null | undefined;
  readonly question?: string | null | undefined;
  readonly isRound?: boolean | undefined;
  readonly isAnimation?: boolean | undefined;
  readonly mime?: string | null | undefined;
  readonly size?: number | null | undefined;
  readonly mediaKey?: string | null | undefined;
  readonly directPath?: string | null | undefined;
  readonly url?: string | null | undefined;
};

/** Plain message input so normalization can be tested without mtcute objects. */
export type ITgMessageInput = {
  readonly id: string;
  readonly chatId: string | number;
  readonly topicId?: string | number | null | undefined;
  /** Unix seconds, matching Telegram and `IBridgeMessageRow.ts`. */
  readonly ts: number;
  readonly fromMe: boolean;
  readonly sender: string | null;
  readonly text: string;
  readonly media?: ITgMediaInput | null | undefined;
};

export type ITgServiceInput = {
  readonly chatId: string | number;
  readonly topicId?: string | number | null | undefined;
  readonly ts: number;
  readonly action: string;
  readonly sender: string | null;
  readonly detail?: string | null | undefined;
};

const MEDIA_KIND_BY_TYPE: Record<string, ITgMediaKind> = {
  photo: "image",
  video: "video",
  audio: "audio",
  voice: "voice",
  document: "document",
  sticker: "sticker",
  poll: "poll",
};

export const getMediaKindFromType = (type: string): ITgMediaKind => {
  return MEDIA_KIND_BY_TYPE[type] ?? "other";
};

/** Build `tg:<chatId>[:<topicId>]` from marked Telegram peer ids. */
export const formatTgChatId = ({
  chatId,
  topicId,
}: {
  chatId: string | number;
  topicId?: string | number | null | undefined;
}): string => {
  const base = `tg:${String(chatId)}`;
  if (topicId === null || topicId === undefined || topicId === "") return base;
  return `${base}:${String(topicId)}`;
};

const parseChatPart = (value: string, part: string): number => {
  const chatId = Number(part);
  if (!Number.isInteger(chatId) || chatId === 0) {
    throw new Error(`invalid telegram chat id: ${value}`);
  }
  return chatId;
};

const parseTopicPart = (
  value: string,
  part: string | undefined,
): number | null => {
  if (part === undefined || part === "") return null;
  const topicId = Number(part);
  if (!Number.isInteger(topicId) || topicId <= 0) {
    throw new Error(`invalid telegram topic id: ${value}`);
  }
  return topicId;
};

export const parseTgChatId = (
  value: string,
): {
  readonly chatId: number;
  readonly topicId: number | null;
} => {
  if (!value.startsWith("tg:")) {
    throw new Error(`invalid telegram chat id: ${value}`);
  }
  const parts = value.slice(3).split(":");
  if (parts.length > 2) throw new Error(`invalid telegram chat id: ${value}`);
  return {
    chatId: parseChatPart(value, parts[0] ?? ""),
    topicId: parseTopicPart(value, parts[1]),
  };
};

const formatDurationSuffix = (value: number | null | undefined): string => {
  if (value === null || value === undefined) return "";
  if (!Number.isFinite(value) || value <= 0) return "";
  return ` ${Math.max(1, Math.round(value))}s`;
};

const formatOther = (): string => {
  return "[media]";
};

const MEDIA_FORMATTERS: Record<ITgMediaKind, (media: ITgMediaInput) => string> =
  {
    image: () => "[image]",
    video: (media) => {
      const label = media.isRound
        ? "video note"
        : media.isAnimation
          ? "gif"
          : "video";
      return `[${label}${formatDurationSuffix(media.durationSec)}]`;
    },
    audio: (media) => {
      const title = media.title ? ` ${media.title}` : "";
      return `[audio${title}${formatDurationSuffix(media.durationSec)}]`;
    },
    voice: (media) => `[voice note${formatDurationSuffix(media.durationSec)}]`,
    document: (media) => {
      const name = media.fileName ? ` ${media.fileName}` : "";
      return `[document${name}]`;
    },
    sticker: (media) => {
      const emoji = media.emoji ? ` ${media.emoji}` : "";
      return `[sticker${emoji}]`;
    },
    poll: (media) => {
      const question = media.question ? `: ${media.question}` : "";
      return `[poll${question}]`;
    },
    other: formatOther,
  };

export const formatTgMediaSummary = (media: ITgMediaInput): string => {
  const formatter = MEDIA_FORMATTERS[media.kind] ?? formatOther;
  return formatter(media);
};

const truncate = (text: string, max: number): string => {
  return text.length > max ? `${text.slice(0, max)}...` : text;
};

/** Normalize a non-service Telegram message into the bridge message row. */
export const normalizeTgMessage = (
  input: ITgMessageInput,
): IBridgeMessageRow => {
  const chat = formatTgChatId({
    chatId: input.chatId,
    topicId: input.topicId,
  });
  const media = input.media ?? null;
  const label = media ? formatTgMediaSummary(media) : "";
  const text = input.text.trim();
  const parts = [label, text].filter((part) => part.length > 0);
  return {
    id: input.id,
    chat,
    ts: input.ts,
    fromMe: input.fromMe,
    sender: input.sender,
    kind: media ? media.kind : "text",
    body: parts.length > 0 ? parts.join(" ") : "[empty]",
  };
};

/** Live `"message"` event with the `IWebhookEventPayload` shape. */
export const buildTgMessageEvent = ({
  row,
  sentByBridge,
  ts,
}: {
  row: IBridgeMessageRow;
  sentByBridge: boolean;
  ts: number;
}): IBridgeEventDraft => {
  const payload: IWebhookEventPayload = { ...row, sentByBridge };
  return {
    ts,
    kind: "message",
    chat: row.chat,
    sender: row.sender,
    summary: `message: ${truncate(row.body, 120)}`,
    payload,
  };
};

export const buildTgMessageUpdateEvent = ({
  chat,
  id,
  sentByBridge,
  ts,
  body,
}: {
  chat: string;
  id: string;
  sentByBridge: boolean;
  ts: number;
  body?: string | null | undefined;
}): IBridgeEventDraft => {
  const summary = body ? `edit: ${truncate(body, 120)}` : `edit: ${id}`;
  return {
    ts,
    kind: "message.update",
    chat,
    sender: null,
    summary,
    payload: { id, chat, sentByBridge },
  };
};

export const buildTgMessageDeleteEvent = ({
  chat,
  id,
  sentByBridge,
  ts,
}: {
  chat: string | null;
  id: string;
  sentByBridge: boolean;
  ts: number;
}): IBridgeEventDraft => {
  return {
    ts,
    kind: "message.delete",
    chat,
    sender: null,
    summary: `delete: ${id}`,
    payload: { id, chat, sentByBridge },
  };
};

export const buildTgReactionEvent = ({
  chat,
  id,
  emoji,
  sentByBridge,
  ts,
}: {
  chat: string;
  id: string;
  emoji: string | null;
  sentByBridge: boolean;
  ts: number;
}): IBridgeEventDraft => {
  const label = emoji ?? "removed";
  return {
    ts,
    kind: "reaction",
    chat,
    sender: null,
    summary: `reaction ${label} on ${id}`,
    payload: { id, chat, sentByBridge, emoji },
  };
};

/** Lowercase slug used for `tg.*` service event kinds. */
export const normalizeServiceAction = (action: string): string => {
  const slug = action
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug.length > 0 ? slug : "service";
};

export const buildTgServiceEvent = ({
  chat,
  sender,
  action,
  detail,
  ts,
}: {
  chat: string;
  sender: string | null;
  action: string;
  detail?: string | null | undefined;
  ts: number;
}): IBridgeEventDraft => {
  const slug = normalizeServiceAction(action);
  const summary = detail ? `${slug}: ${truncate(detail, 160)}` : slug;
  return {
    ts,
    kind: `tg.${slug}`,
    chat,
    sender,
    summary,
    payload: { action: slug, detail: detail ?? null },
  };
};

const normalizeNullableText = (
  value: string | null | undefined,
): string | null => {
  return value ?? null;
};

const normalizeNullableSize = (
  value: number | null | undefined,
): number | null => {
  return value ?? null;
};

const normalizeTextOrEmpty = (value: string | null | undefined): string => {
  return value ?? "";
};

const buildMediaDraft = ({
  message,
  media,
}: {
  message: ITgMessageInput;
  media: ITgMediaInput;
}): IBridgeMediaDraft => {
  return {
    chat: formatTgChatId({ chatId: message.chatId, topicId: message.topicId }),
    messageId: message.id,
    kind: media.kind,
    fromMe: message.fromMe,
    participant: message.sender,
    mime: normalizeNullableText(media.mime),
    fileName: normalizeNullableText(media.fileName),
    size: normalizeNullableSize(media.size),
    mediaKey: normalizeTextOrEmpty(media.mediaKey),
    directPath: normalizeNullableText(media.directPath),
    url: normalizeNullableText(media.url),
    ts: message.ts,
  };
};

/** Media draft for live rows; polls have no downloadable file. */
export const normalizeTgMediaDraft = ({
  message,
  media,
}: {
  message: ITgMessageInput;
  media?: ITgMediaInput | null | undefined;
}): IBridgeMediaDraft | null => {
  const chosen = media ?? message.media ?? null;
  if (!chosen || chosen.kind === "poll") return null;
  return buildMediaDraft({ message, media: chosen });
};
