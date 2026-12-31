import {
  getContentType,
  jidNormalizedUser,
  type BaileysEventMap,
  type ConnectionState,
  type proto,
  type WAMessage,
} from "baileys";

import type {
  IBridgeEventDraft,
  IBridgeMessageRow,
  IWebhookEventPayload,
} from "../core/types.ts";
import { describeError, getStatusCode } from "./connection-policy.ts";
import { mapMessageRow } from "./message-format.ts";

type IKeyLike = {
  readonly id?: string | null;
  readonly remoteJid?: string | null;
  readonly fromMe?: boolean | null;
  readonly participant?: string | null;
};

type IChatLike = {
  readonly id?: string | null;
  readonly name?: string | null;
  readonly subject?: string | null;
  readonly unreadCount?: number | null;
  readonly archived?: boolean | null;
};

type IContactLike = {
  readonly id?: string | null;
  readonly name?: string | null;
  readonly notify?: string | null;
  readonly phoneNumber?: string | null;
  readonly status?: string | null;
};

type IGroupLike = {
  readonly id?: string | null;
  readonly subject?: string | null;
  readonly size?: number | null;
  readonly participants?: readonly unknown[] | null;
};

type IPresenceLike = {
  readonly lastKnownPresence: string;
  readonly lastSeen?: number | undefined;
  readonly groupOnlineCount?: number | undefined;
};

export type IOutboundLookup = (args: { chat: string; id: string }) => boolean;

type IEventInput = {
  readonly ts: number;
  readonly kind: string;
  readonly summary: string;
  readonly chat?: string | null;
  readonly sender?: string | null;
  readonly payload?: unknown;
};

export type IChatName = { readonly id: string; readonly name: string };

const MAX_SUMMARY = 400;
const MAX_FIELD = 80;

const HANDLED_EVENTS = new Set([
  "connection.update",
  "creds.update",
  "messaging-history.set",
  "messaging-history.status",
  "lid-mapping.update",
  "messages.upsert",
  "messages.update",
  "messages.delete",
  "messages.reaction",
  "messages.media-update",
  "message-receipt.update",
  "presence.update",
  "chats.upsert",
  "chats.update",
  "chats.delete",
  "chats.lock",
  "contacts.upsert",
  "contacts.update",
  "groups.upsert",
  "groups.update",
  "group-participants.update",
  "group.join-request",
  "group.member-tag.update",
  "call",
]);

const truncate = (text: string, max = MAX_SUMMARY): string => {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

const describeObject = (value: object): string => {
  if (value instanceof Uint8Array) return `[bytes ${value.byteLength}]`;
  if (value instanceof Date) return value.toISOString();
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};

const describe = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (value === null || value === undefined || typeof value !== "object") {
    return String(value);
  }
  return describeObject(value);
};

const summarizeFields = (
  record: object,
  skip: readonly string[] = [],
): string => {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined || skip.includes(key)) continue;
    parts.push(`${key}=${truncate(describe(value), MAX_FIELD)}`);
  }
  return parts.length ? parts.join(", ") : "updated";
};

const normalizeJid = (value: string | null | undefined): string | null => {
  if (!value) return null;
  return jidNormalizedUser(value);
};

const getChatFromKey = (key: IKeyLike | null | undefined): string | null => {
  return normalizeJid(key?.remoteJid);
};

const getSenderFromKey = (key: IKeyLike | null | undefined): string | null => {
  if (!key) return null;
  if (key.fromMe) return "me";
  return normalizeJid(key.participant ?? key.remoteJid);
};

const addEvent = (out: IBridgeEventDraft[], input: IEventInput): void => {
  out.push({
    ts: input.ts,
    kind: input.kind,
    chat: input.chat ?? null,
    sender: input.sender ?? null,
    summary: truncate(input.summary),
    ...(input.payload === undefined ? {} : { payload: input.payload }),
  });
};

const summarizeConnectionClose = (update: Partial<ConnectionState>): string => {
  const code = getStatusCode(update.lastDisconnect?.error);
  const label = code === undefined ? "close" : `close (${code})`;
  return `${label}: ${describeError(update.lastDisconnect?.error)}`;
};

const summarizeConnectionFlags = (
  update: Partial<ConnectionState>,
): string | null => {
  const flags: string[] = [];
  if (update.isNewLogin) flags.push("new login");
  if (update.receivedPendingNotifications) {
    flags.push("pending notifications received");
  }
  return flags.length ? flags.join(", ") : null;
};

const summarizeConnection = (
  update: Partial<ConnectionState>,
): string | null => {
  if (update.connection === "open") return "open";
  if (update.connection === "close") return summarizeConnectionClose(update);
  return update.connection ?? summarizeConnectionFlags(update);
};

const pushConnection = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void => {
  const update = events["connection.update"];
  if (!update) return;
  if (typeof update.qr === "string") {
    addEvent(out, { ts: now, kind: "connection.qr", summary: "QR ready" });
  }
  const summary = summarizeConnection(update);
  if (summary) addEvent(out, { ts: now, kind: "connection", summary });
};

const pushHistory = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void => {
  const history = events["messaging-history.set"];
  if (history) {
    const summary = `chunk: ${history.messages.length} msgs, ${history.chats.length} chats, ${history.contacts.length} contacts, progress ${history.progress ?? "-"}`;
    addEvent(out, { ts: now, kind: "history", summary });
  }
  const status = events["messaging-history.status"];
  if (status) {
    const explicit = status.explicit ? " (explicit)" : "";
    addEvent(out, {
      ts: now,
      kind: "history.status",
      summary: `${status.syncType}: ${status.status}${explicit}`,
    });
  }
};

const pushLidMapping = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void => {
  const mapping = events["lid-mapping.update"];
  if (!mapping) return;
  addEvent(out, {
    ts: now,
    kind: "lid-mapping",
    chat: normalizeJid(mapping.pn),
    sender: normalizeJid(mapping.lid),
    summary: `${mapping.lid} -> ${mapping.pn}`,
  });
};

const getMessageContentType = (message: WAMessage): string => {
  if (!message.message) return "empty";
  return getContentType(message.message) ?? "unknown";
};

const getMessageSender = (message: WAMessage, chat: string): string | null => {
  if (message.key?.fromMe) return "me";
  if (!chat.endsWith("@g.us")) return chat;
  return normalizeJid(message.key?.participant ?? message.participant);
};

type IUpsertSummary = {
  readonly chat: string;
  readonly sender: string | null;
  readonly summary: string;
  readonly row: IBridgeMessageRow | null;
};

const formatUpsertBody = (
  row: IBridgeMessageRow | null,
  type: string,
): string => {
  return row ? `[${row.kind}] ${row.body}` : `[${type}]`;
};

const resolveUpsertSender = (
  message: WAMessage,
  row: IBridgeMessageRow | null,
  chat: string,
): string | null => {
  return row?.sender ?? getMessageSender(message, chat);
};

const summarizeUpsertMessage = (message: WAMessage): IUpsertSummary | null => {
  const type = getMessageContentType(message);
  if (type === "reactionMessage") return null;
  const row = mapMessageRow(message);
  const chat = row?.chat ?? normalizeJid(message.key?.remoteJid);
  if (!chat) return null;
  return {
    chat,
    sender: resolveUpsertSender(message, row, chat),
    summary: formatUpsertBody(row, type),
    row,
  };
};

const getMessageId = (
  row: IBridgeMessageRow | null,
  message: WAMessage,
): string => {
  if (row) return row.id;
  const key = message.key;
  return key?.id ?? "";
};

const getMessageTs = (
  row: IBridgeMessageRow | null,
  message: WAMessage,
): number => {
  if (row) return row.ts;
  return Number(message.messageTimestamp ?? 0);
};

const isMessageFromMe = (
  row: IBridgeMessageRow | null,
  message: WAMessage,
): boolean => {
  if (row) return row.fromMe;
  const key = message.key;
  return Boolean(key?.fromMe);
};

const isSentByBridge = ({
  chat,
  id,
  lookup,
}: {
  chat: string;
  id: string;
  lookup: IOutboundLookup | undefined;
}): boolean => {
  if (!id || !lookup) return false;
  return lookup({ chat, id });
};

const createMessagePayload = ({
  row,
  message,
  chat,
  sender,
  lookup,
}: {
  row: IBridgeMessageRow | null;
  message: WAMessage;
  chat: string;
  sender: string | null;
  lookup: IOutboundLookup | undefined;
}): IWebhookEventPayload => {
  const id = getMessageId(row, message);
  return {
    id,
    chat,
    ts: getMessageTs(row, message),
    fromMe: isMessageFromMe(row, message),
    sender,
    kind: row ? row.kind : getMessageContentType(message),
    body: row ? row.body : "",
    sentByBridge: isSentByBridge({ chat, id, lookup }),
  };
};

const pushMessagesUpsert = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
  lookup: IOutboundLookup | undefined,
): void => {
  const upsert = events["messages.upsert"];
  if (!upsert) return;
  for (const message of upsert.messages) {
    const item = summarizeUpsertMessage(message);
    if (!item) continue;
    addEvent(out, {
      ts: now,
      kind: "message",
      chat: item.chat,
      sender: item.sender,
      summary: `[${upsert.type}] ${item.summary}`,
      payload: createMessagePayload({
        row: item.row,
        message,
        chat: item.chat,
        sender: item.sender,
        lookup,
      }),
    });
  }
};

const describeMessageUpdate = (update: Partial<WAMessage>): string => {
  const fields = Object.keys(update).filter((key) => key !== "status");
  const status = update.status;
  if (status === undefined) return fields.join(", ") || "updated";
  const rest = fields.length ? ` ${fields.join(", ")}` : "";
  return `status=${status}${rest}`;
};

type IMessageRefPayload = {
  readonly id: string;
  readonly chat: string;
  readonly sentByBridge: boolean;
};

const createRefPayload = ({
  id,
  chat,
  lookup,
}: {
  id: string | null | undefined;
  chat: string | null;
  lookup: IOutboundLookup | undefined;
}): IMessageRefPayload | undefined => {
  if (!id || !chat) return undefined;
  return { id, chat, sentByBridge: lookup ? lookup({ chat, id }) : false };
};

const pushMessageUpdates = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
  lookup: IOutboundLookup | undefined,
): void => {
  const updates = events["messages.update"];
  if (!updates) return;
  for (const item of updates) {
    const chat = getChatFromKey(item.key);
    if (!chat) continue;
    addEvent(out, {
      ts: now,
      kind: "message.update",
      chat,
      sender: getSenderFromKey(item.key),
      summary: `${item.key.id ?? "?"}: ${describeMessageUpdate(item.update)}`,
      payload: createRefPayload({ id: item.key.id, chat, lookup }),
    });
  }
};

const pushMessageDeletes = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
  lookup: IOutboundLookup | undefined,
): void => {
  const deletion = events["messages.delete"];
  if (!deletion) return;
  if ("all" in deletion) {
    addEvent(out, {
      ts: now,
      kind: "message.delete",
      chat: normalizeJid(deletion.jid),
      summary: "cleared all messages",
    });
    return;
  }
  for (const key of deletion.keys) {
    const chat = getChatFromKey(key);
    addEvent(out, {
      ts: now,
      kind: "message.delete",
      chat,
      sender: getSenderFromKey(key),
      summary: `deleted ${key.id ?? "?"}`,
      payload: createRefPayload({ id: key.id, chat, lookup }),
    });
  }
};

const pushMessageReactions = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
  lookup: IOutboundLookup | undefined,
): void => {
  const reactions = events["messages.reaction"];
  if (!reactions) return;
  for (const item of reactions) {
    const key = item.key;
    const text = item.reaction.text ?? "";
    const chat = getChatFromKey(key);
    addEvent(out, {
      ts: now,
      kind: "reaction",
      chat,
      sender: getSenderFromKey(item.reaction.key ?? key),
      summary: `${text || "removed"} on ${key.id ?? "?"}`,
      payload: createRefPayload({ id: key.id, chat, lookup }),
    });
  }
};

const pushMessageMedia = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
  lookup: IOutboundLookup | undefined,
): void => {
  const updates = events["messages.media-update"];
  if (!updates) return;
  for (const item of updates) {
    const state = item.media
      ? "media ready"
      : `error ${describeError(item.error)}`;
    const chat = getChatFromKey(item.key);
    addEvent(out, {
      ts: now,
      kind: "message.media",
      chat,
      sender: getSenderFromKey(item.key),
      summary: `${item.key.id ?? "?"}: ${state}`,
      payload: createRefPayload({ id: item.key.id, chat, lookup }),
    });
  }
};

const getReceiptState = (receipt: proto.IUserReceipt): string => {
  if (receipt.playedTimestamp) return "played";
  if (receipt.readTimestamp) return "read";
  if (receipt.receiptTimestamp) return "delivered";
  return "receipt";
};

const pushReceipts = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void => {
  const receipts = events["message-receipt.update"];
  if (!receipts) return;
  for (const item of receipts) {
    addEvent(out, {
      ts: now,
      kind: "receipt",
      chat: getChatFromKey(item.key),
      sender: normalizeJid(item.receipt.userJid ?? item.key.participant),
      summary: `${getReceiptState(item.receipt)} ${item.key.id ?? "?"}`,
    });
  }
};

const getPresenceKind = (presence: string): string => {
  if (presence === "composing") return "typing";
  if (presence === "recording") return "recording";
  return "presence";
};

const getPresenceDetail = (data: IPresenceLike): string => {
  const parts = [data.lastKnownPresence];
  if (data.lastSeen !== undefined) parts.push(`lastSeen=${data.lastSeen}`);
  if (data.groupOnlineCount !== undefined) {
    parts.push(`online=${data.groupOnlineCount}`);
  }
  return parts.join(" ");
};

const pushPresence = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void => {
  const presence = events["presence.update"];
  if (!presence) return;
  const chat = normalizeJid(presence.id) ?? presence.id;
  for (const [participant, data] of Object.entries(presence.presences)) {
    addEvent(out, {
      ts: now,
      kind: getPresenceKind(data.lastKnownPresence),
      chat,
      sender: normalizeJid(participant),
      summary: getPresenceDetail(data),
    });
  }
};

const summarizeChat = (chat: IChatLike): string => {
  const label = chat.name ?? chat.subject ?? chat.id ?? "chat";
  const flags: string[] = [];
  if (chat.unreadCount) flags.push(`unread=${chat.unreadCount}`);
  if (chat.archived) flags.push("archived");
  return flags.length ? `${label} (${flags.join(", ")})` : label;
};

const pushChatUpserts = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void => {
  const upsert = events["chats.upsert"];
  if (upsert) {
    for (const chat of upsert) {
      addEvent(out, {
        ts: now,
        kind: "chat.upsert",
        chat: normalizeJid(chat.id),
        summary: summarizeChat(chat),
      });
    }
  }
  const updates = events["chats.update"];
  if (updates) {
    for (const update of updates) {
      addEvent(out, {
        ts: now,
        kind: "chat.update",
        chat: normalizeJid(update.id),
        summary: summarizeFields(update, ["conditional"]),
      });
    }
  }
};

const pushChatChanges = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void => {
  const deletes = events["chats.delete"];
  if (deletes) {
    for (const id of deletes) {
      addEvent(out, {
        ts: now,
        kind: "chat.delete",
        chat: normalizeJid(id),
        summary: `deleted ${id}`,
      });
    }
  }
  const lock = events["chats.lock"];
  if (lock) {
    addEvent(out, {
      ts: now,
      kind: "chat.lock",
      chat: normalizeJid(lock.id),
      summary: lock.locked ? "locked" : "unlocked",
    });
  }
};

const summarizeContact = (contact: IContactLike): string => {
  const label =
    contact.name ??
    contact.notify ??
    contact.phoneNumber ??
    contact.id ??
    "contact";
  const parts = [label];
  if (contact.phoneNumber && contact.phoneNumber !== contact.id) {
    parts.push(contact.phoneNumber);
  }
  if (contact.status) {
    parts.push(`status=${truncate(contact.status, MAX_FIELD)}`);
  }
  return parts.join(" | ");
};

const pushContacts = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void => {
  const upsert = events["contacts.upsert"];
  if (upsert) {
    for (const contact of upsert) {
      addEvent(out, {
        ts: now,
        kind: "contact.upsert",
        chat: normalizeJid(contact.id),
        summary: summarizeContact(contact),
      });
    }
  }
  const updates = events["contacts.update"];
  if (updates) {
    for (const contact of updates) {
      addEvent(out, {
        ts: now,
        kind: "contact.update",
        chat: normalizeJid(contact.id),
        summary: summarizeContact(contact),
      });
    }
  }
};

const summarizeGroup = (group: IGroupLike): string => {
  const name = group.subject ?? group.id ?? "group";
  const count = group.size ?? group.participants?.length;
  return count === undefined ? name : `${name} (${count} members)`;
};

const pushGroupParticipants = (
  out: IBridgeEventDraft[],
  update: NonNullable<BaileysEventMap["group-participants.update"]>,
  now: number,
): void => {
  const names = update.participants
    .map((p) => p.name ?? p.notify ?? p.phoneNumber ?? p.id)
    .join(", ");
  addEvent(out, {
    ts: now,
    kind: `group.${update.action}`,
    chat: normalizeJid(update.id),
    sender: normalizeJid(update.author ?? update.authorPn),
    summary: `${update.action}: ${names}`,
  });
};

const pushGroupUpserts = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void => {
  const upsert = events["groups.upsert"];
  if (upsert) {
    for (const group of upsert) {
      addEvent(out, {
        ts: now,
        kind: "group.upsert",
        chat: normalizeJid(group.id),
        summary: summarizeGroup(group),
      });
    }
  }
  const updates = events["groups.update"];
  if (updates) {
    for (const group of updates) {
      addEvent(out, {
        ts: now,
        kind: "group.update",
        chat: normalizeJid(group.id),
        sender: normalizeJid(group.author),
        summary: summarizeFields(group, ["participants"]),
      });
    }
  }
};

const pushGroupChanges = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void => {
  const participants = events["group-participants.update"];
  if (participants) pushGroupParticipants(out, participants, now);
  const request = events["group.join-request"];
  if (request) {
    const method = request.method ? ` via ${request.method}` : "";
    addEvent(out, {
      ts: now,
      kind: "group.join-request",
      chat: normalizeJid(request.id),
      sender: normalizeJid(request.author),
      summary: `${request.action} ${request.participant}${method}`,
    });
  }
  const tag = events["group.member-tag.update"];
  if (tag) {
    addEvent(out, {
      ts: now,
      kind: "group.member-tag",
      chat: normalizeJid(tag.groupId),
      sender: normalizeJid(tag.participant),
      summary: tag.label ? `tag=${tag.label}` : "tag cleared",
    });
  }
};

const pushCalls = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void => {
  const calls = events["call"];
  if (!calls) return;
  for (const call of calls) {
    const flags = `${call.isVideo ? " video" : ""}${call.isGroup ? " group" : ""}`;
    addEvent(out, {
      ts: now,
      kind: "call",
      chat: normalizeJid(call.chatId ?? call.groupJid),
      sender: normalizeJid(call.from ?? call.callerPn),
      summary: `${call.status}${flags} id=${call.id}`,
    });
  }
};

const pushCreds = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void => {
  const creds = events["creds.update"];
  if (!creds) return;
  addEvent(out, {
    ts: now,
    kind: "creds",
    summary: `updated: ${Object.keys(creds).join(", ") || "metadata"}`,
  });
};

const pushOther = (
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void => {
  for (const [key, value] of Object.entries(events)) {
    if (value === undefined || HANDLED_EVENTS.has(key)) continue;
    addEvent(out, { ts: now, kind: key, summary: describe(value) });
  }
};

const addChatName = (
  out: IChatName[],
  id: string | null | undefined,
  name: string | null,
): void => {
  const jid = normalizeJid(id);
  if (jid && name) out.push({ id: jid, name });
};

const collectChatNames = (
  out: IChatName[],
  events: Partial<BaileysEventMap>,
): void => {
  for (const chat of events["chats.upsert"] ?? []) {
    addChatName(out, chat.id, chat.name ?? null);
  }
  for (const chat of events["chats.update"] ?? []) {
    addChatName(out, chat.id, chat.name ?? null);
  }
};

const collectGroupNames = (
  out: IChatName[],
  events: Partial<BaileysEventMap>,
): void => {
  for (const group of events["groups.upsert"] ?? []) {
    addChatName(out, group.id, group.subject ?? null);
  }
  for (const group of events["groups.update"] ?? []) {
    addChatName(out, group.id, group.subject ?? null);
  }
};

const pickName = (
  primary: string | null | undefined,
  fallback: string | null | undefined,
): string | null => {
  return primary ?? fallback ?? null;
};

const collectContactNames = (
  out: IChatName[],
  events: Partial<BaileysEventMap>,
): void => {
  for (const contact of events["contacts.upsert"] ?? []) {
    addChatName(out, contact.id, pickName(contact.name, contact.notify));
  }
  for (const contact of events["contacts.update"] ?? []) {
    addChatName(out, contact.id, pickName(contact.name, contact.notify));
  }
};

export const extractChatNames = (
  events: Partial<BaileysEventMap>,
): IChatName[] => {
  const out: IChatName[] = [];
  collectChatNames(out, events);
  collectGroupNames(out, events);
  collectContactNames(out, events);
  return out;
};

export const mapEventDrafts = ({
  events,
  now,
  isOutbound,
}: {
  events: Partial<BaileysEventMap>;
  now: number;
  isOutbound?: IOutboundLookup | undefined;
}): IBridgeEventDraft[] => {
  const out: IBridgeEventDraft[] = [];
  pushConnection(out, events, now);
  pushHistory(out, events, now);
  pushLidMapping(out, events, now);
  pushMessagesUpsert(out, events, now, isOutbound);
  pushMessageUpdates(out, events, now, isOutbound);
  pushMessageDeletes(out, events, now, isOutbound);
  pushMessageReactions(out, events, now, isOutbound);
  pushMessageMedia(out, events, now, isOutbound);
  pushReceipts(out, events, now);
  pushPresence(out, events, now);
  pushChatUpserts(out, events, now);
  pushChatChanges(out, events, now);
  pushContacts(out, events, now);
  pushGroupUpserts(out, events, now);
  pushGroupChanges(out, events, now);
  pushCalls(out, events, now);
  pushCreds(out, events, now);
  pushOther(out, events, now);
  return out;
};
