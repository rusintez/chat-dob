import type { IBridgeMediaRow } from "@rusintez/chat-dob";

const INLINE_KINDS: ReadonlySet<string> = new Set([
  "image",
  "video",
  "audio",
  "sticker",
]);

const isSafeFileNameCode = (code: number): boolean => {
  if (code < 0x20 || code === 0x7f) return false;
  return code !== 0x22 && code !== 0x2f && code !== 0x5c;
};

export const sanitizeFileName = (name: string): string => {
  let out = "";
  for (const char of name) {
    const code = char.codePointAt(0) ?? 0;
    out += isSafeFileNameCode(code) ? char : "_";
  }
  const cleaned = out.trim();
  return cleaned.length > 0 ? cleaned : "media";
};

export const getFileNameFor = (row: {
  readonly fileName: string | null;
  readonly messageId: string;
}): string => {
  return row.fileName ?? row.messageId;
};

export const buildContentDisposition = ({
  fileName,
  inline,
}: {
  readonly fileName: string;
  readonly inline: boolean;
}): string => {
  const safe = sanitizeFileName(fileName);
  const type = inline ? "inline" : "attachment";
  return `${type}; filename="${safe}"`;
};

export const buildMediaHeaders = ({
  row,
  size,
  contentType,
}: {
  readonly row: IBridgeMediaRow;
  readonly size: number;
  readonly contentType?: string | undefined;
}): Headers => {
  const headers = new Headers();
  const mime = contentType ?? row.mime ?? "application/octet-stream";
  headers.set("content-type", mime);
  headers.set("content-length", String(size));
  headers.set(
    "content-disposition",
    buildContentDisposition({
      fileName: getFileNameFor(row),
      inline: INLINE_KINDS.has(row.kind),
    }),
  );
  headers.set("cache-control", "private, no-store");
  headers.set("x-content-type-options", "nosniff");
  return headers;
};
