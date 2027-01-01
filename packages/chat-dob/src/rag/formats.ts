import { getAttachmentExtension } from "./corpus.ts";

export type IConversionMode =
  | "text"
  | "to-markdown"
  | "audio"
  | "rtf"
  | "pptx"
  | "odp"
  | "skip";

export type IConversionPlan = {
  readonly mode: IConversionMode;
  readonly reason: string | null;
  readonly extension: string;
  readonly mime: string | null;
};

export type IAttachmentDescriptor = {
  readonly kind: string;
  readonly mime: string | null;
  readonly fileName: string | null;
  readonly r2Key: string | null;
  readonly size: number | null;
};

const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_TO_MARKDOWN_BYTES = 4 * 1024 * 1024;
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
const MAX_RTF_BYTES = 2 * 1024 * 1024;
const MAX_ZIP_DOCUMENT_BYTES = 10 * 1024 * 1024;

const MODE_LIMITS: Record<IConversionMode, number | null> = {
  text: MAX_TEXT_BYTES,
  "to-markdown": MAX_TO_MARKDOWN_BYTES,
  audio: MAX_AUDIO_BYTES,
  rtf: MAX_RTF_BYTES,
  pptx: MAX_ZIP_DOCUMENT_BYTES,
  odp: MAX_ZIP_DOCUMENT_BYTES,
  skip: null,
};

const TO_MARKDOWN_EXTENSIONS: ReadonlySet<string> = new Set([
  "pdf",
  "jpeg",
  "jpg",
  "png",
  "webp",
  "svg",
  "gif",
  "bmp",
  "html",
  "htm",
  "xml",
  "csv",
  "xlsx",
  "xlsm",
  "xlsb",
  "xls",
  "et",
  "docx",
  "ods",
  "odt",
  "numbers",
]);

const TO_MARKDOWN_MIMES: ReadonlySet<string> = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/svg+xml",
  "image/gif",
  "image/bmp",
  "text/html",
  "application/xhtml+xml",
  "application/xml",
  "text/xml",
  "text/csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel.sheet.macroenabled.12",
  "application/vnd.ms-excel.sheet.binary.macroenabled.12",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.apple.numbers",
]);

const AUDIO_EXTENSIONS: ReadonlySet<string> = new Set([
  "ogg",
  "opus",
  "oga",
  "mp3",
  "m4a",
  "wav",
  "flac",
  "aac",
  "amr",
]);

const PPTX_MIMES: ReadonlySet<string> = new Set([
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

const ODP_MIMES: ReadonlySet<string> = new Set([
  "application/vnd.oasis.opendocument.presentation",
]);

const RTF_MIMES: ReadonlySet<string> = new Set(["application/rtf", "text/rtf"]);

const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  "txt",
  "text",
  "md",
  "markdown",
  "mdx",
  "log",
  "json",
  "jsonl",
  "ndjson",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "env",
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "py",
  "rb",
  "go",
  "rs",
  "java",
  "kt",
  "kts",
  "swift",
  "c",
  "h",
  "cc",
  "cpp",
  "hpp",
  "cs",
  "php",
  "sh",
  "bash",
  "zsh",
  "sql",
  "graphql",
  "gql",
  "css",
  "scss",
  "sass",
  "less",
  "vue",
  "svelte",
  "astro",
  "dockerfile",
  "makefile",
  "gradle",
  "tex",
  "diff",
  "patch",
]);

const TEXT_MIMES: ReadonlySet<string> = new Set([
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "application/json",
  "text/json",
  "application/x-ndjson",
  "application/yaml",
  "text/yaml",
  "application/x-yaml",
  "application/toml",
  "text/toml",
  "application/javascript",
  "text/javascript",
  "application/typescript",
  "text/x-typescript",
  "application/x-sh",
  "text/x-shellscript",
  "application/sql",
  "text/x-sql",
  "text/x-python",
  "text/x-c",
  "text/x-c++src",
  "text/x-java-source",
  "text/x-go",
  "text/x-rust",
  "text/x-ruby",
  "text/x-php",
  "text/css",
]);

const SKIPPED_KINDS: ReadonlySet<string> = new Set(["video", "poll", "other"]);

export const normalizeMime = (value: string | null | undefined) => {
  const raw = value ?? "";
  return (raw.split(";")[0] ?? "").trim().toLowerCase();
};

const isAudio = ({
  kind,
  mime,
  extension,
}: {
  readonly kind: string;
  readonly mime: string;
  readonly extension: string;
}) => {
  if (kind === "audio" || kind === "voice") return true;
  return mime.startsWith("audio/") || AUDIO_EXTENSIONS.has(extension);
};

type IModeInput = {
  readonly kind: string;
  readonly mime: string;
  readonly extension: string;
};

type IModeMatcher = {
  readonly mode: IConversionMode;
  readonly matches: (input: IModeInput) => boolean;
};

const MODE_MATCHERS: readonly IModeMatcher[] = [
  { mode: "audio", matches: isAudio },
  {
    mode: "rtf",
    matches: ({ mime, extension }) =>
      RTF_MIMES.has(mime) || extension === "rtf",
  },
  {
    mode: "pptx",
    matches: ({ mime, extension }) =>
      PPTX_MIMES.has(mime) || extension === "pptx",
  },
  {
    mode: "odp",
    matches: ({ mime, extension }) =>
      ODP_MIMES.has(mime) || extension === "odp",
  },
  {
    mode: "to-markdown",
    matches: ({ mime, extension }) =>
      TO_MARKDOWN_EXTENSIONS.has(extension) || TO_MARKDOWN_MIMES.has(mime),
  },
  {
    mode: "text",
    matches: ({ mime, extension }) =>
      TEXT_EXTENSIONS.has(extension) ||
      TEXT_MIMES.has(mime) ||
      mime.startsWith("text/"),
  },
];

const getSupportedMode = (input: IModeInput): IConversionMode | null => {
  return MODE_MATCHERS.find((matcher) => matcher.matches(input))?.mode ?? null;
};

const getSkipReason = ({
  kind,
  extension,
}: {
  readonly kind: string;
  readonly extension: string;
}) => {
  if (SKIPPED_KINDS.has(kind)) {
    return `${kind} attachments are metadata only`;
  }
  const suffix = extension.length > 0 ? `: .${extension}` : "";
  return `unsupported attachment format${suffix}`;
};

const getSizePlan = ({
  descriptor,
  mode,
  extension,
  mime,
}: {
  readonly descriptor: IAttachmentDescriptor;
  readonly mode: IConversionMode;
  readonly extension: string;
  readonly mime: string | null;
}): IConversionPlan => {
  const limit = MODE_LIMITS[mode];
  if (limit === null || descriptor.size === null || descriptor.size <= limit) {
    return { mode, reason: null, extension, mime };
  }
  return {
    mode: "skip",
    reason: `too large (${descriptor.size} > ${limit} bytes)`,
    extension,
    mime,
  };
};

export const getConversionPlan = (
  descriptor: IAttachmentDescriptor,
): IConversionPlan => {
  const mime = normalizeMime(descriptor.mime);
  const extension = getAttachmentExtension({
    fileName: descriptor.fileName,
    r2Key: descriptor.r2Key,
    messageId: "",
  });
  const supported = SKIPPED_KINDS.has(descriptor.kind)
    ? null
    : getSupportedMode({
        kind: descriptor.kind,
        mime,
        extension,
      });
  if (supported === null) {
    return {
      mode: "skip",
      reason: getSkipReason({ kind: descriptor.kind, extension }),
      extension,
      mime: mime || null,
    };
  }
  return getSizePlan({
    descriptor,
    mode: supported,
    extension,
    mime: mime || null,
  });
};

export const decodeTextAttachment = ({
  bytes,
}: {
  readonly bytes: Uint8Array;
}) => {
  const text = new TextDecoder("utf-8").decode(bytes);
  return text.replace(/^\uFEFF/, "").trim();
};
