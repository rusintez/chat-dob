import { createDecipheriv, createHmac, timingSafeEqual } from "node:crypto";

import {
  getContentType,
  jidNormalizedUser,
  normalizeMessageContent,
  type proto,
  type WAMessage,
} from "baileys";

import type {
  IBridgeMediaDraft,
  IBridgeMediaJob,
  IBridgeMediaKind,
} from "../core/types.ts";
import type { IWaMediaKind } from "./wa-types.ts";

const CDN = "https://mmg.whatsapp.net";
// WhatsApp's own document ceiling; media streams to R2 so memory is not the limit.
const MAX_MEDIA_BYTES = 2 * 1024 * 1024 * 1024;
const MAC_LENGTH = 10;
const MAX_REDIRECTS = 3;

const MEDIA_INFO: Record<string, string> = {
  image: "WhatsApp Image Keys",
  sticker: "WhatsApp Image Keys",
  video: "WhatsApp Video Keys",
  audio: "WhatsApp Audio Keys",
  document: "WhatsApp Document Keys",
};

const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "application/pdf": "pdf",
  "text/plain": "txt",
};

type IMediaContent = {
  readonly mediaKey?: Uint8Array | null;
  readonly directPath?: string | null;
  readonly url?: string | null;
  readonly mimetype?: string | null;
  readonly fileName?: string | null;
  readonly fileLength?: unknown;
};

type IMediaLookup = {
  readonly kind: IWaMediaKind;
  readonly get: (content: proto.IMessage) => IMediaContent | null | undefined;
};

const MEDIA_LOOKUPS: Record<string, IMediaLookup> = {
  imageMessage: { kind: "image", get: (c) => c.imageMessage },
  videoMessage: { kind: "video", get: (c) => c.videoMessage },
  audioMessage: { kind: "audio", get: (c) => c.audioMessage },
  documentMessage: { kind: "document", get: (c) => c.documentMessage },
  stickerMessage: { kind: "sticker", get: (c) => c.stickerMessage },
};

export class MediaExpiredError extends Error {
  constructor(status: number) {
    super(`media expired (${status})`);
    this.name = "MediaExpiredError";
  }
}

function mediaContent(
  content: proto.IMessage,
): { readonly kind: IWaMediaKind; readonly media: IMediaContent } | null {
  const type = getContentType(content);
  if (!type) return null;
  const lookup = MEDIA_LOOKUPS[type];
  if (!lookup) return null;
  const media = lookup.get(content);
  return media ? { kind: lookup.kind, media } : null;
}

function keyBase64(value: Uint8Array | null | undefined): string | null {
  if (!value || value.length === 0) return null;
  return Buffer.from(value).toString("base64");
}

function sizeOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "object" && value !== null && "toNumber" in value) {
    const toNumber = value.toNumber;
    if (typeof toNumber === "function") {
      const n = Number(toNumber.call(value));
      return Number.isFinite(n) ? n : null;
    }
  }
  return null;
}

function mediaLocation(media: IMediaContent): {
  readonly mediaKey: string;
  readonly directPath: string | null;
  readonly url: string | null;
} | null {
  const mediaKey = keyBase64(media.mediaKey);
  const directPath = media.directPath ?? null;
  const url = media.url ?? null;
  if (!mediaKey || (!directPath && !url)) return null;
  return { mediaKey, directPath, url };
}

function buildDraft({
  identity,
  found,
  ts,
}: {
  identity: {
    readonly chat: string;
    readonly messageId: string;
    readonly fromMe: boolean;
    readonly participant: string | null;
  };
  found: { readonly kind: IWaMediaKind; readonly media: IMediaContent };
  ts: number;
}): IBridgeMediaDraft | null {
  const location = mediaLocation(found.media);
  if (!location) return null;
  return {
    ...identity,
    kind: found.kind,
    mediaKey: location.mediaKey,
    directPath: location.directPath,
    url: location.url,
    mime: found.media.mimetype ?? null,
    fileName: found.media.fileName ?? null,
    size: sizeOf(found.media.fileLength),
    ts: ts || Math.floor(Date.now() / 1000),
  };
}

function participantOf(message: WAMessage): string | null {
  const participant = message.key?.participant ?? message.participant;
  return participant ? jidNormalizedUser(participant) : null;
}

function messageIdentity(message: WAMessage): {
  readonly chat: string;
  readonly messageId: string;
  readonly fromMe: boolean;
  readonly participant: string | null;
} | null {
  const jid = message.key?.remoteJid;
  const id = message.key?.id;
  if (!jid || !id) return null;
  return {
    chat: jidNormalizedUser(jid),
    messageId: id,
    fromMe: Boolean(message.key?.fromMe),
    participant: participantOf(message),
  };
}

/** Extract downloadable media metadata from a Baileys message, if it has any. */
export function extractMedia(message: WAMessage): IBridgeMediaDraft | null {
  const identity = messageIdentity(message);
  if (!identity || !message.message) return null;
  const content = normalizeMessageContent(message.message);
  if (!content) return null;
  const found = mediaContent(content);
  if (!found) return null;
  return buildDraft({
    identity,
    found,
    ts: Number(message.messageTimestamp ?? 0),
  });
}

export async function mediaWorkflowId({
  chat,
  messageId,
}: {
  chat: string;
  messageId: string;
}): Promise<string> {
  const data = new TextEncoder().encode(`${chat}:${messageId}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  const hex = Array.from(digest)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `media-${hex.slice(0, 32)}`;
}

function safePart(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100) || "unknown";
}

function extensionFor(job: IBridgeMediaJob): string {
  const dot = job.fileName?.lastIndexOf(".") ?? -1;
  if (job.fileName && dot > 0) {
    return safePart(job.fileName.slice(dot + 1).toLowerCase());
  }
  return job.mime ? (EXT_BY_MIME[job.mime.toLowerCase()] ?? "") : "";
}

export function mediaObjectKey(job: IBridgeMediaJob): string {
  const ext = extensionFor(job);
  const suffix = ext ? `.${ext}` : "";
  return `media/${safePart(job.chat)}/${safePart(job.messageId)}${suffix}`;
}

function isWhatsAppHost(hostname: string): boolean {
  return hostname === "whatsapp.net" || hostname.endsWith(".whatsapp.net");
}

function parseTrustedUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      !isWhatsAppHost(url.hostname)
    ) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

export function resolveMediaUrl(
  job: Pick<IBridgeMediaJob, "directPath" | "url">,
): URL | null {
  if (
    job.directPath &&
    job.directPath.startsWith("/") &&
    !job.directPath.startsWith("//")
  ) {
    return new URL(`${CDN}${job.directPath}`);
  }
  return job.url ? parseTrustedUrl(job.url) : null;
}

async function fetchMedia(url: URL, redirects = 0): Promise<Response> {
  const response = await fetch(url, {
    headers: { Origin: "https://web.whatsapp.com" },
    redirect: "manual",
  });
  const location = response.headers.get("location");
  if (response.status < 300 || response.status >= 400 || !location) {
    return response;
  }
  if (redirects >= MAX_REDIRECTS) throw new Error("too many media redirects");
  const next = parseTrustedUrl(new URL(location, url).toString());
  if (!next) throw new Error("media redirect left WhatsApp hosts");
  return fetchMedia(next, redirects + 1);
}

type IDecryptKeys = {
  readonly iv: Uint8Array;
  readonly cipherKey: Uint8Array;
  readonly macKey: Uint8Array;
};

function mediaInfoOf(kind: IBridgeMediaKind): string {
  const info = MEDIA_INFO[kind];
  if (!info) throw new Error(`unsupported media kind: ${kind}`);
  return info;
}

async function keysOf(
  mediaKey: Uint8Array,
  kind: IBridgeMediaKind,
): Promise<IDecryptKeys> {
  const base = await crypto.subtle.importKey("raw", mediaKey, "HKDF", false, [
    "deriveBits",
  ]);
  const info = new TextEncoder().encode(mediaInfoOf(kind));
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info },
      base,
      112 * 8,
    ),
  );
  return {
    iv: bits.slice(0, 16),
    cipherKey: bits.slice(16, 48),
    macKey: bits.slice(48, 80),
  };
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

type IDecryptState = {
  readonly hmac: ReturnType<typeof createHmac>;
  readonly decipher: ReturnType<typeof createDecipheriv>;
  pending: Uint8Array;
};

function createDecryptState(keys: IDecryptKeys): IDecryptState {
  return {
    hmac: createHmac("sha256", keys.macKey).update(keys.iv),
    decipher: createDecipheriv("aes-256-cbc", keys.cipherKey, keys.iv),
    pending: new Uint8Array(0),
  };
}

function feedDecrypt({
  state,
  chunk,
}: {
  state: IDecryptState;
  chunk: Uint8Array;
}): Uint8Array | null {
  const combined = concatBytes(state.pending, chunk);
  if (combined.length <= MAC_LENGTH) {
    state.pending = combined;
    return null;
  }
  const bodyPart = combined.subarray(0, combined.length - MAC_LENGTH);
  state.pending = combined.subarray(combined.length - MAC_LENGTH);
  state.hmac.update(bodyPart);
  const out = state.decipher.update(bodyPart);
  return out.length ? new Uint8Array(out) : null;
}

function finishDecrypt(state: IDecryptState): Uint8Array | null {
  if (state.pending.length !== MAC_LENGTH) {
    throw new Error("media file too short");
  }
  const actual = Buffer.from(state.hmac.digest()).subarray(0, MAC_LENGTH);
  if (!timingSafeEqual(actual, Buffer.from(state.pending))) {
    throw new Error("media integrity check failed");
  }
  const tail = state.decipher.final();
  return tail.length ? new Uint8Array(tail) : null;
}

function decryptStream({
  body,
  keys,
  maxBytes,
}: {
  body: ReadableStream<Uint8Array>;
  keys: IDecryptKeys;
  maxBytes: number;
}): ReadableStream<Uint8Array> {
  const state = createDecryptState(keys);
  let total = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.length;
        if (total > maxBytes) {
          controller.error(new Error("media too large"));
          return;
        }
        const out = feedDecrypt({ state, chunk });
        if (out) controller.enqueue(out);
      },
      flush(controller) {
        try {
          const tail = finishDecrypt(state);
          if (tail) controller.enqueue(tail);
        } catch (error) {
          controller.error(error);
        }
      },
    }),
  );
}

/**
 * Open a streaming, MAC-verified decrypted media response. Throws
 * MediaExpiredError when WhatsApp's CDN no longer has the file and the phone
 * must be asked to re-upload it.
 */
export async function openMediaStream(
  job: IBridgeMediaJob,
): Promise<ReadableStream<Uint8Array>> {
  const url = resolveMediaUrl(job);
  if (!url) throw new Error("no trusted media URL");
  const response = await fetchMedia(url);
  if (expiredStatus(response.status)) {
    throw new MediaExpiredError(response.status);
  }
  if (!response.ok) {
    throw new Error(`media download failed (${response.status})`);
  }
  if (!response.body) throw new Error("media response has no body");
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MAX_MEDIA_BYTES + MAC_LENGTH) {
    throw new Error(`media too large (${declared} bytes)`);
  }
  const keys = await keysOf(Buffer.from(job.mediaKey, "base64"), job.kind);
  return decryptStream({
    body: response.body,
    keys,
    maxBytes: MAX_MEDIA_BYTES + MAC_LENGTH,
  });
}

function expiredStatus(status: number): boolean {
  return status === 403 || status === 404 || status === 410;
}
