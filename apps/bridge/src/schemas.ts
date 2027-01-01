import {
  DEFAULT_EVENT_LIMIT,
  DEFAULT_MESSAGE_LIMIT,
  MAX_EVENT_LIMIT,
  MAX_MESSAGE_LIMIT,
} from "@rusintez/chat-dob";
import { z } from "zod";

export const DEFAULT_DRAIN_LIMIT = 10;
export const MAX_DRAIN_LIMIT = 100;

const identifier = z.string().trim().min(1);
const nonBlankText = z.string().refine((value) => value.trim().length > 0);
const optionalTrimmed = z.unknown().transform((value) => {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text.length > 0 ? text : undefined;
});

const createLimitQuery = ({
  fallback,
  max,
}: {
  readonly fallback: number;
  readonly max: number;
}) => {
  return z
    .string()
    .optional()
    .transform((raw) => {
      if (raw === undefined || raw.trim() === "") return fallback;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return fallback;
      return Math.min(max, Math.max(1, Math.floor(parsed)));
    });
};

const chatQuery = z
  .string()
  .optional()
  .transform((raw) => {
    const text = raw?.trim() ?? "";
    return text.length > 0 ? text : null;
  });

const sinceQuery = z
  .string()
  .optional()
  .transform((raw) => {
    if (raw === undefined || raw.trim() === "") return 0;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return 0;
    return Math.max(0, Math.floor(parsed));
  });

const kindsQuery = z
  .string()
  .optional()
  .transform((raw) => {
    if (raw === undefined || raw.trim() === "") return undefined;
    const kinds = raw
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    return kinds.length > 0 ? kinds : undefined;
  });

const messageLimitQuery = createLimitQuery({
  fallback: DEFAULT_MESSAGE_LIMIT,
  max: MAX_MESSAGE_LIMIT,
});
const eventLimitQuery = createLimitQuery({
  fallback: DEFAULT_EVENT_LIMIT,
  max: MAX_EVENT_LIMIT,
});

export const messageQuerySchema = z.object({
  limit: messageLimitQuery,
  chat: chatQuery,
});

export const chatsQuerySchema = z.object({
  limit: messageLimitQuery,
});

export const eventQuerySchema = z.object({
  since: sinceQuery,
  limit: eventLimitQuery,
  kinds: kindsQuery,
  chat: chatQuery,
});

export const eventLogQuerySchema = z.object({
  limit: eventLimitQuery,
});

export const mediaFileQuerySchema = z.object({
  chat: identifier,
  id: identifier,
});

export type IMediaFileQuery = z.infer<typeof mediaFileQuerySchema>;

export const sendBodySchema = z.object({
  to: identifier,
  text: nonBlankText,
});

export const editBodySchema = z.object({
  to: identifier,
  id: identifier,
  text: nonBlankText,
});

export const deleteBodySchema = z.object({
  to: identifier,
  id: identifier,
});

export const reactBodySchema = z.object({
  to: identifier,
  id: identifier,
  emoji: z.union([z.null(), z.string()]).transform((raw) => {
    if (raw === null) return null;
    return raw.trim().length === 0 ? null : raw;
  }),
});

export const readBodySchema = z.object({
  to: identifier,
  id: z
    .union([identifier, z.null()])
    .optional()
    .transform((value) => value ?? null),
});

export const typingBodySchema = z.object({
  to: identifier,
  on: z.boolean(),
});

export const idBodySchema = z.object({
  id: identifier,
});

export const phoneBodySchema = z.object({
  phone: identifier,
});

export const codeBodySchema = z.object({
  code: identifier,
});

export const passwordBodySchema = z.object({
  password: z.string().min(1),
});

export const sessionBodySchema = z.object({
  session: identifier,
});

export const groupBodySchema = z
  .object({
    title: z.string().trim().min(1).max(128),
    description: optionalTrimmed,
  })
  .transform(({ title, description }) => {
    return description === undefined ? { title } : { title, description };
  });

export const sendMediaBodySchema = z
  .object({
    to: identifier,
    kind: z.enum(["photo", "document", "video", "audio", "voice"]),
    dataBase64: identifier,
    fileName: optionalTrimmed,
    mime: optionalTrimmed,
    caption: optionalTrimmed,
  })
  .transform(({ to, kind, dataBase64, fileName, mime, caption }) => {
    return {
      to,
      kind,
      dataBase64,
      ...(fileName === undefined ? {} : { fileName }),
      ...(mime === undefined ? {} : { mime }),
      ...(caption === undefined ? {} : { caption }),
    };
  });

const webhookUrl = z
  .string()
  .trim()
  .transform((value, ctx) => {
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        ctx.addIssue({ code: "custom", message: "invalid url" });
        return z.NEVER;
      }
      return parsed.toString();
    } catch {
      ctx.addIssue({ code: "custom", message: "invalid url" });
      return z.NEVER;
    }
  });

const webhookKinds = z
  .union([z.array(identifier), z.null()])
  .optional()
  .transform((value) => value ?? undefined);

export const webhookBodySchema = z
  .object({
    url: webhookUrl,
    secret: nonBlankText,
    kinds: webhookKinds,
  })
  .transform(({ url, secret, kinds }) => {
    return kinds === undefined ? { url, secret } : { url, secret, kinds };
  });

const drainLimit = z
  .union([z.number(), z.null()])
  .optional()
  .transform((value) => {
    if (value === undefined || value === null) return DEFAULT_DRAIN_LIMIT;
    return Math.min(MAX_DRAIN_LIMIT, Math.max(1, Math.floor(value)));
  });

export const limitBodySchema = z
  .union([z.null(), z.object({ limit: drainLimit })])
  .transform((value) => {
    if (value === null) return DEFAULT_DRAIN_LIMIT;
    return value.limit;
  });

const ragSourceQuery = z
  .string()
  .optional()
  .transform((raw, ctx) => {
    const text = raw?.trim() ?? "";
    if (text.length === 0) return null;
    if (text === "messages" || text === "attachments") return text;
    ctx.addIssue({ code: "custom", message: "invalid source" });
    return z.NEVER;
  });

const monthQuery = z
  .string()
  .optional()
  .transform((raw, ctx) => {
    const text = raw?.trim() ?? "";
    if (text.length === 0) return null;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(text)) {
      ctx.addIssue({ code: "custom", message: "invalid month" });
      return z.NEVER;
    }
    return text;
  });

const ragLimitQuery = createLimitQuery({ fallback: 10, max: 50 });

const optionalQueryText = z
  .string()
  .optional()
  .transform((raw) => {
    const text = raw?.trim() ?? "";
    return text.length > 0 ? text : undefined;
  });

export const ragSearchQuerySchema = z.object({
  q: nonBlankText,
  chat: chatQuery,
  source: ragSourceQuery,
  monthFrom: monthQuery,
  monthTo: monthQuery,
  limit: ragLimitQuery,
});

export type IRagSearchQuery = z.infer<typeof ragSearchQuerySchema>;

export const ragIndexQuerySchema = z.object({
  prefix: optionalQueryText,
});

export type IRagIndexQuery = z.infer<typeof ragIndexQuerySchema>;

export const idQuerySchema = z.object({
  id: identifier,
});

export type IIdQuery = z.infer<typeof idQuerySchema>;

export const corpusObjectQuerySchema = z.object({
  key: identifier,
});

export type ICorpusObjectQuery = z.infer<typeof corpusObjectQuerySchema>;

export const corpusListQuerySchema = z.object({
  prefix: optionalQueryText,
  cursor: optionalQueryText,
  limit: createLimitQuery({ fallback: 50, max: 200 }),
});

export type ICorpusListQuery = z.infer<typeof corpusListQuerySchema>;

export const mediaTestQuerySchema = z.object({
  mode: z
    .enum(["whisper", "ocr"])
    .optional()
    .transform((value) => value ?? "whisper"),
});

export type IMediaTestQuery = z.infer<typeof mediaTestQuerySchema>;
