import { sanitizeKeyPart } from "../core/key-part.ts";
import { normalizeTenantId } from "../core/tenancy.ts";
import type {
  IBridgeCorpusMediaGroup,
  IBridgeCorpusMediaRow,
  IBridgeCorpusMessageGroup,
} from "../core/types.ts";

export const CORPUS_PREFIX = "corpus";
export const CONVERSION_CACHE_PREFIX = "rag-cache";

export type ICorpusSource = "messages" | "attachments";

export type ICorpusScope = {
  readonly tenantId: string;
  readonly driver: string;
};

export type ICorpusMetadata = {
  readonly tenant: string;
  readonly driver: string;
  readonly chat: string;
  readonly source: ICorpusSource;
  readonly month: string;
};

export type ICorpusDoc = {
  readonly key: string;
  readonly body: string;
  readonly metadata: ICorpusMetadata;
};

export type IAttachmentConversion = {
  readonly text: string | null;
  readonly error: string | null;
};

export type IAttachmentSection = {
  readonly text: string;
  readonly converted: boolean;
};

type IAttachmentNameRow = Pick<
  IBridgeCorpusMediaRow,
  "fileName" | "r2Key" | "messageId"
>;

const formatIsoTime = (tsSeconds: number) => {
  return new Date(tsSeconds * 1000).toISOString();
};

/** UTC month (YYYY-MM) for a unix-seconds timestamp. */
export const getCorpusMonth = (tsSeconds: number) => {
  return formatIsoTime(tsSeconds).slice(0, 7);
};

export const getCorpusScopePrefix = ({ tenantId, driver }: ICorpusScope) => {
  const tenant = sanitizeKeyPart(normalizeTenantId(tenantId));
  return `${CORPUS_PREFIX}/${tenant}/${sanitizeKeyPart(driver)}`;
};

export const getCorpusPrefix = (scope: ICorpusScope) => {
  return `${getCorpusScopePrefix(scope)}/`;
};

export const getMessageDocKey = ({
  scope,
  chat,
  month,
}: {
  readonly scope: ICorpusScope;
  readonly chat: string;
  readonly month: string;
}) => {
  return `${getCorpusScopePrefix(scope)}/chats/${sanitizeKeyPart(chat)}/${month}.md`;
};

export const getAttachmentDocKey = ({
  scope,
  chat,
  month,
}: {
  readonly scope: ICorpusScope;
  readonly chat: string;
  readonly month: string;
}) => {
  return `${getCorpusScopePrefix(scope)}/attachments/${sanitizeKeyPart(chat)}/${month}.md`;
};

export const getConversionCacheKey = ({
  scope,
  chat,
  messageId,
}: {
  readonly scope: ICorpusScope;
  readonly chat: string;
  readonly messageId: string;
}) => {
  const tenant = sanitizeKeyPart(normalizeTenantId(scope.tenantId));
  const driver = sanitizeKeyPart(scope.driver);
  const chatPart = sanitizeKeyPart(chat);
  const messagePart = sanitizeKeyPart(messageId);
  return `${CONVERSION_CACHE_PREFIX}/${tenant}/${driver}/attachments/${chatPart}/${messagePart}.json`;
};

const hasDotDotSegment = (key: string) => {
  return key.split("/").some((part) => part === "..");
};

/** True when an object key is inside the tenant/driver corpus scope. */
export const isKeyWithinCorpusScope = ({
  key,
  scope,
}: {
  readonly key: string;
  readonly scope: ICorpusScope;
}) => {
  if (hasDotDotSegment(key)) return false;
  return key.startsWith(getCorpusPrefix(scope));
};

/** True when a caller-supplied prefix stays inside the corpus scope. */
export const isCorpusPrefixAllowed = ({
  prefix,
  scope,
}: {
  readonly prefix: string;
  readonly scope: ICorpusScope;
}) => {
  const trimmed = prefix.trim();
  if (trimmed.length === 0 || hasDotDotSegment(trimmed)) return false;
  const root = getCorpusScopePrefix(scope);
  return trimmed === root || trimmed.startsWith(`${root}/`);
};

export const getAttachmentFileName = (row: IAttachmentNameRow) => {
  if (row.fileName) return row.fileName;
  const base = row.r2Key?.split("/").pop();
  return base && base.length > 0 ? base : row.messageId;
};

export const getAttachmentExtension = (row: IAttachmentNameRow) => {
  const name = getAttachmentFileName(row);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "";
  const extension = name.slice(dot + 1).toLowerCase();
  return extension ? sanitizeKeyPart(extension) : "";
};

const getSender = (row: {
  readonly fromMe: boolean;
  readonly sender: string | null;
}) => {
  return row.fromMe ? "me" : (row.sender ?? "unknown");
};

const getMessageLine = (row: IBridgeCorpusMessageGroup["rows"][number]) => {
  return `[${formatIsoTime(row.ts)}] ${getSender(row)}: ${row.body}`;
};

const getChatLine = ({
  chat,
  chatName,
}: {
  readonly chat: string;
  readonly chatName: string | null;
}) => {
  return chatName ? `${chatName} (${chat})` : chat;
};

/** One Markdown document per chat per UTC month. */
export const buildMessageGroupDoc = ({
  scope,
  group,
}: {
  readonly scope: ICorpusScope;
  readonly group: IBridgeCorpusMessageGroup;
}): ICorpusDoc => {
  const rows = group.rows.toSorted(
    (a, b) => a.ts - b.ts || a.id.localeCompare(b.id),
  );
  const lines = [
    "# Chat history",
    `Tenant: ${normalizeTenantId(scope.tenantId)}`,
    `Driver: ${scope.driver}`,
    `Chat: ${getChatLine(group)}`,
    `Month (UTC): ${group.month}`,
    `Messages: ${rows.length}`,
    "",
    ...rows.map(getMessageLine),
  ];
  return {
    key: getMessageDocKey({
      scope,
      chat: group.chat,
      month: group.month,
    }),
    body: lines.join("\n"),
    metadata: {
      tenant: normalizeTenantId(scope.tenantId),
      driver: scope.driver,
      chat: group.chat,
      source: "messages",
      month: group.month,
    },
  };
};

const getConversionContent = (conversion: IAttachmentConversion | null) => {
  if (!conversion) {
    return "_No text conversion (unsupported or missing content)._";
  }
  if (conversion.text !== null) return conversion.text;
  return `_No text conversion (${conversion.error ?? "unknown error"})._`;
};

const getAttachmentHeaderLines = (row: IBridgeCorpusMediaRow) => {
  return [
    `## ${row.kind} — ${row.messageId} — ${formatIsoTime(row.ts)}`,
    `MIME: ${row.mime ?? "unknown"}`,
    `Filename: ${getAttachmentFileName(row)}`,
    `Size: ${row.size ?? "unknown"} bytes`,
    `Caption or text: ${row.body ?? "-"}`,
    `Original object: ${row.r2Key ?? "-"}`,
  ];
};

export const buildAttachmentSection = ({
  row,
  conversion,
}: {
  readonly row: IBridgeCorpusMediaRow;
  readonly conversion: IAttachmentConversion | null;
}): IAttachmentSection => {
  const converted = conversion !== null && conversion.text !== null;
  const text = [
    ...getAttachmentHeaderLines(row),
    "",
    "### Converted content",
    "",
    getConversionContent(conversion),
  ].join("\n");
  return { text, converted };
};

export const buildMediaGroupDoc = ({
  scope,
  group,
  sections,
}: {
  readonly scope: ICorpusScope;
  readonly group: IBridgeCorpusMediaGroup;
  readonly sections: readonly IAttachmentSection[];
}): ICorpusDoc => {
  const lines = [
    "# Attachments",
    `Tenant: ${normalizeTenantId(scope.tenantId)}`,
    `Driver: ${scope.driver}`,
    `Chat: ${getChatLine(group)}`,
    `Month (UTC): ${group.month}`,
    `Attachments: ${sections.length}`,
    "",
    sections.map((section) => section.text).join("\n\n---\n\n"),
  ];
  return {
    key: getAttachmentDocKey({
      scope,
      chat: group.chat,
      month: group.month,
    }),
    body: lines.join("\n"),
    metadata: {
      tenant: normalizeTenantId(scope.tenantId),
      driver: scope.driver,
      chat: group.chat,
      source: "attachments",
      month: group.month,
    },
  };
};
