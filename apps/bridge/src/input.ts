import {
  DEFAULT_EVENT_LIMIT,
  DEFAULT_MESSAGE_LIMIT,
  MAX_EVENT_LIMIT,
  MAX_MESSAGE_LIMIT,
} from "@rusintez/chat-dob";

export {
  DEFAULT_EVENT_LIMIT,
  DEFAULT_MESSAGE_LIMIT,
  MAX_EVENT_LIMIT,
  MAX_MESSAGE_LIMIT,
};

export const DEFAULT_DRAIN_LIMIT = 10;
export const MAX_DRAIN_LIMIT = 100;

export type IJsonParse =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false };

export type IJsonBody =
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false };

export type ISendInput = {
  readonly to: string;
  readonly text: string;
};

export type IEditInput = {
  readonly to: string;
  readonly id: string;
  readonly text: string;
};

export type IDeleteInput = {
  readonly to: string;
  readonly id: string;
};

export type IReactInput = {
  readonly to: string;
  readonly id: string;
  readonly emoji: string | null;
};

export type IReadInput = {
  readonly to: string;
  readonly id: string | null;
};

export type ITypingInput = {
  readonly to: string;
  readonly on: boolean;
};

export type IIdInput = { readonly id: string };

export type IPhoneInput = { readonly phone: string };

export type ISessionInput = { readonly session: string };

export type IGroupInput = {
  readonly title: string;
  readonly description?: string | undefined;
};

export type IMediaSendKind = "photo" | "document" | "video" | "audio" | "voice";

export type ISendMediaInput = {
  readonly to: string;
  readonly kind: IMediaSendKind;
  readonly fileName?: string | undefined;
  readonly mime?: string | undefined;
  readonly dataBase64: string;
  readonly caption?: string | undefined;
};

const MEDIA_SEND_KINDS = new Set<IMediaSendKind>([
  "photo",
  "document",
  "video",
  "audio",
  "voice",
]);

export type ICodeInput = { readonly code: string };

export type IPasswordInput = { readonly password: string };

export type IWebhookInput = {
  readonly url: string;
  readonly secret: string;
  readonly kinds?: readonly string[] | undefined;
};

export type IMediaFileQuery = {
  readonly chat: string;
  readonly id: string;
};

export type ILimitBody =
  | { readonly ok: true; readonly limit: number }
  | { readonly ok: false };

export type IEmojiField =
  | { readonly ok: true; readonly value: string | null }
  | { readonly ok: false };

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const readIdentifier = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const readText = (value: unknown): string | null => {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
};

export const parseQueryLimit = ({
  raw,
  fallback,
  max,
}: {
  readonly raw: string | undefined;
  readonly fallback: number;
  readonly max: number;
}): number => {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(parsed)));
};

export const parseSinceQuery = (raw: string | undefined): number => {
  if (raw === undefined || raw.trim() === "") return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.floor(parsed));
};

export const parseKindsQuery = (
  raw: string | undefined,
): readonly string[] | undefined => {
  if (raw === undefined || raw.trim() === "") return undefined;
  const kinds = raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return kinds.length > 0 ? kinds : undefined;
};

export const parseChatQuery = (raw: string | undefined): string | null => {
  return raw === undefined ? null : readIdentifier(raw);
};

export const parseJsonText = (text: string): IJsonParse => {
  if (text.trim() === "") return { ok: false };
  try {
    const value: unknown = JSON.parse(text);
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
};

export const parseSendInput = (body: unknown): ISendInput | null => {
  if (!isRecord(body)) return null;
  const to = readIdentifier(body.to);
  const text = readText(body.text);
  if (!to || !text) return null;
  return { to, text };
};

export const parseEditInput = (body: unknown): IEditInput | null => {
  if (!isRecord(body)) return null;
  const to = readIdentifier(body.to);
  const id = readIdentifier(body.id);
  const text = readText(body.text);
  if (!to || !id || !text) return null;
  return { to, id, text };
};

export const parseDeleteInput = (body: unknown): IDeleteInput | null => {
  if (!isRecord(body)) return null;
  const to = readIdentifier(body.to);
  const id = readIdentifier(body.id);
  if (!to || !id) return null;
  return { to, id };
};

const readEmojiField = (body: Record<string, unknown>): IEmojiField => {
  if (!("emoji" in body)) return { ok: false };
  const raw = body.emoji;
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const empty = raw.trim().length === 0;
  return { ok: true, value: empty ? null : raw };
};

export const parseReactInput = (body: unknown): IReactInput | null => {
  if (!isRecord(body)) return null;
  const to = readIdentifier(body.to);
  const id = readIdentifier(body.id);
  const emoji = readEmojiField(body);
  if (!to || !id || !emoji.ok) return null;
  return { to, id, emoji: emoji.value };
};

export const parseReadInput = (body: unknown): IReadInput | null => {
  if (!isRecord(body)) return null;
  const to = readIdentifier(body.to);
  if (!to) return null;
  if (!("id" in body) || body.id === null || body.id === undefined) {
    return { to, id: null };
  }
  const id = readIdentifier(body.id);
  return id ? { to, id } : null;
};

export const parseTypingInput = (body: unknown): ITypingInput | null => {
  if (!isRecord(body)) return null;
  const to = readIdentifier(body.to);
  if (!to || typeof body.on !== "boolean") return null;
  return { to, on: body.on };
};

export const parseIdInput = (body: unknown): IIdInput | null => {
  if (!isRecord(body)) return null;
  const id = readIdentifier(body.id);
  return id ? { id } : null;
};

export const parsePhoneInput = (body: unknown): IPhoneInput | null => {
  if (!isRecord(body)) return null;
  const phone = readIdentifier(body.phone);
  return phone ? { phone } : null;
};

export const parseCodeInput = (body: unknown): ICodeInput | null => {
  if (!isRecord(body)) return null;
  const code = readIdentifier(body.code);
  return code ? { code } : null;
};

export const parsePasswordInput = (body: unknown): IPasswordInput | null => {
  if (!isRecord(body)) return null;
  const password = body.password;
  if (typeof password !== "string" || password.length === 0) return null;
  return { password };
};

const readRequiredString = (value: unknown): string | null => {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
};

const readOptionalString = (value: unknown): string | undefined => {
  const text = readRequiredString(value);
  return text === null ? undefined : text;
};

export const parseSessionInput = (body: unknown): ISessionInput | null => {
  if (!isRecord(body)) return null;
  const session = readRequiredString(body.session);
  return session ? { session } : null;
};

export const parseGroupInput = (body: unknown): IGroupInput | null => {
  if (!isRecord(body)) return null;
  const title = readRequiredString(body.title);
  if (!title || title.length > 128) return null;
  const description = readOptionalString(body.description);
  return description === undefined ? { title } : { title, description };
};

const readMediaSendKind = (value: unknown): IMediaSendKind | null => {
  if (typeof value !== "string") return null;
  return MEDIA_SEND_KINDS.has(value as IMediaSendKind)
    ? (value as IMediaSendKind)
    : null;
};

export const parseSendMediaInput = (body: unknown): ISendMediaInput | null => {
  if (!isRecord(body)) return null;
  const to = readIdentifier(body.to);
  const kind = readMediaSendKind(body.kind);
  const dataBase64 = readRequiredString(body.dataBase64);
  if (!to || !kind || !dataBase64) return null;
  const fileName = readOptionalString(body.fileName);
  const mime = readOptionalString(body.mime);
  const caption = readOptionalString(body.caption);
  return {
    to,
    kind,
    dataBase64,
    ...(fileName === undefined ? {} : { fileName }),
    ...(mime === undefined ? {} : { mime }),
    ...(caption === undefined ? {} : { caption }),
  };
};

const readWebhookUrl = (value: unknown): string | null => {
  const raw = readIdentifier(value);
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
};

const readKindsField = (
  value: unknown,
): readonly string[] | undefined | null => {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) return null;
  const kinds: string[] = [];
  for (const item of value) {
    const kind = readIdentifier(item);
    if (!kind) return null;
    kinds.push(kind);
  }
  return kinds;
};

export const parseWebhookInput = (body: unknown): IWebhookInput | null => {
  if (!isRecord(body)) return null;
  const url = readWebhookUrl(body.url);
  const secret = readText(body.secret);
  if (!url || !secret) return null;
  const kinds = readKindsField(body.kinds);
  if (kinds === null) return null;
  if (kinds === undefined) return { url, secret };
  return { url, secret, kinds };
};

export const parseMediaFileQuery = ({
  chat,
  id,
}: {
  readonly chat: string | undefined;
  readonly id: string | undefined;
}): IMediaFileQuery | null => {
  const chatId = readIdentifier(chat);
  const messageId = readIdentifier(id);
  if (!chatId || !messageId) return null;
  return { chat: chatId, id: messageId };
};

const readLimitRecord = (value: unknown): Record<string, unknown> | null => {
  if (value === null) return {};
  return isRecord(value) ? value : null;
};

const clampDrainLimit = (value: unknown): number | null => {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(MAX_DRAIN_LIMIT, Math.max(1, Math.floor(value)));
};

export const parseLimitBody = (text: string): ILimitBody => {
  if (text.trim() === "") return { ok: true, limit: DEFAULT_DRAIN_LIMIT };
  const parsed = parseJsonText(text);
  if (!parsed.ok) return { ok: false };
  const record = readLimitRecord(parsed.value);
  if (record === null) return { ok: false };
  if (record.limit === undefined || record.limit === null) {
    return { ok: true, limit: DEFAULT_DRAIN_LIMIT };
  }
  const limit = clampDrainLimit(record.limit);
  return limit === null ? { ok: false } : { ok: true, limit };
};
