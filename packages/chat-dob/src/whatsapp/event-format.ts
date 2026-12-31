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
import { describeError, statusCodeOf } from "./connection-policy.ts";
import { toMessageRow } from "./message-format.ts";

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

function truncate(text: string, max = MAX_SUMMARY): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function describeObject(value: object): string {
  if (value instanceof Uint8Array) return `[bytes ${value.byteLength}]`;
  if (value instanceof Date) return value.toISOString();
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function describe(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined || typeof value !== "object") {
    return String(value);
  }
  return describeObject(value);
}

function summarizeFields(record: object, skip: readonly string[] = []): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined || skip.includes(key)) continue;
    parts.push(`${key}=${truncate(describe(value), MAX_FIELD)}`);
  }
  return parts.length ? parts.join(", ") : "updated";
}

function normalizeJid(value: string | null | undefined): string | null {
  if (!value) return null;
  return jidNormalizedUser(value);
}

function chatOfKey(key: IKeyLike | null | undefined): string | null {
  return normalizeJid(key?.remoteJid);
}

function senderOfKey(key: IKeyLike | null | undefined): string | null {
  if (!key) return null;
  if (key.fromMe) return "me";
  return normalizeJid(key.participant ?? key.remoteJid);
}

function addEvent(out: IBridgeEventDraft[], input: IEventInput): void {
  out.push({
    ts: input.ts,
    kind: input.kind,
    chat: input.chat ?? null,
    sender: input.sender ?? null,
    summary: truncate(input.summary),
    ...(input.payload === undefined ? {} : { payload: input.payload }),
  });
}

function summarizeConnectionClose(update: Partial<ConnectionState>): string {
  const code = statusCodeOf(update.lastDisconnect?.error);
  const label = code === undefined ? "close" : `close (${code})`;
  return `${label}: ${describeError(update.lastDisconnect?.error)}`;
}

function summarizeConnectionFlags(
  update: Partial<ConnectionState>,
): string | null {
  const flags: string[] = [];
  if (update.isNewLogin) flags.push("new login");
  if (update.receivedPendingNotifications) {
    flags.push("pending notifications received");
  }
  return flags.length ? flags.join(", ") : null;
}

function summarizeConnection(update: Partial<ConnectionState>): string | null {
  if (update.connection === "open") return "open";
  if (update.connection === "close") return summarizeConnectionClose(update);
  return update.connection ?? summarizeConnectionFlags(update);
}

function pushConnection(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void {
  const update = events["connection.update"];
  if (!update) return;
  if (typeof update.qr === "string") {
    addEvent(out, { ts: now, kind: "connection.qr", summary: "QR ready" });
  }
  const summary = summarizeConnection(update);
  if (summary) addEvent(out, { ts: now, kind: "connection", summary });
}

function pushHistory(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void {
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
}

function pushLidMapping(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void {
  const mapping = events["lid-mapping.update"];
  if (!mapping) return;
  addEvent(out, {
    ts: now,
    kind: "lid-mapping",
    chat: normalizeJid(mapping.pn),
    sender: normalizeJid(mapping.lid),
    summary: `${mapping.lid} -> ${mapping.pn}`,
  });
}

function contentTypeOf(message: WAMessage): string {
  if (!message.message) return "empty";
  return getContentType(message.message) ?? "unknown";
}

function senderOfMessage(message: WAMessage, chat: string): string | null {
  if (message.key?.fromMe) return "me";
  if (!chat.endsWith("@g.us")) return chat;
  return normalizeJid(message.key?.participant ?? message.participant);
}

type IUpsertSummary = {
  readonly chat: string;
  readonly sender: string | null;
  readonly summary: string;
  readonly row: IBridgeMessageRow | null;
};

function formatUpsertBody(row: IBridgeMessageRow | null, type: string): string {
  return row ? `[${row.kind}] ${row.body}` : `[${type}]`;
}

function resolveUpsertSender(
  message: WAMessage,
  row: IBridgeMessageRow | null,
  chat: string,
): string | null {
  return row?.sender ?? senderOfMessage(message, chat);
}

function summarizeUpsertMessage(message: WAMessage): IUpsertSummary | null {
  const type = contentTypeOf(message);
  if (type === "reactionMessage") return null;
  const row = toMessageRow(message);
  const chat = row?.chat ?? normalizeJid(message.key?.remoteJid);
  if (!chat) return null;
  return {
    chat,
    sender: resolveUpsertSender(message, row, chat),
    summary: formatUpsertBody(row, type),
    row,
  };
}

function messageIdOf(
  row: IBridgeMessageRow | null,
  message: WAMessage,
): string {
  if (row) return row.id;
  const key = message.key;
  return key?.id ?? "";
}

function messageTsOf(
  row: IBridgeMessageRow | null,
  message: WAMessage,
): number {
  if (row) return row.ts;
  return Number(message.messageTimestamp ?? 0);
}

function messageFromMeOf(
  row: IBridgeMessageRow | null,
  message: WAMessage,
): boolean {
  if (row) return row.fromMe;
  const key = message.key;
  return Boolean(key?.fromMe);
}

function sentByBridgeOf({
  chat,
  id,
  lookup,
}: {
  chat: string;
  id: string;
  lookup: IOutboundLookup | undefined;
}): boolean {
  if (!id || !lookup) return false;
  return lookup({ chat, id });
}

function messagePayload({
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
}): IWebhookEventPayload {
  const id = messageIdOf(row, message);
  return {
    id,
    chat,
    ts: messageTsOf(row, message),
    fromMe: messageFromMeOf(row, message),
    sender,
    kind: row ? row.kind : contentTypeOf(message),
    body: row ? row.body : "",
    sentByBridge: sentByBridgeOf({ chat, id, lookup }),
  };
}

function pushMessagesUpsert(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
  lookup: IOutboundLookup | undefined,
): void {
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
      payload: messagePayload({
        row: item.row,
        message,
        chat: item.chat,
        sender: item.sender,
        lookup,
      }),
    });
  }
}

function messageUpdateDetail(update: Partial<WAMessage>): string {
  const fields = Object.keys(update).filter((key) => key !== "status");
  const status = update.status;
  if (status === undefined) return fields.join(", ") || "updated";
  const rest = fields.length ? ` ${fields.join(", ")}` : "";
  return `status=${status}${rest}`;
}

type IMessageRefPayload = {
  readonly id: string;
  readonly chat: string;
  readonly sentByBridge: boolean;
};

function refPayload({
  id,
  chat,
  lookup,
}: {
  id: string | null | undefined;
  chat: string | null;
  lookup: IOutboundLookup | undefined;
}): IMessageRefPayload | undefined {
  if (!id || !chat) return undefined;
  return { id, chat, sentByBridge: lookup ? lookup({ chat, id }) : false };
}

function pushMessageUpdates(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
  lookup: IOutboundLookup | undefined,
): void {
  const updates = events["messages.update"];
  if (!updates) return;
  for (const item of updates) {
    const chat = chatOfKey(item.key);
    if (!chat) continue;
    addEvent(out, {
      ts: now,
      kind: "message.update",
      chat,
      sender: senderOfKey(item.key),
      summary: `${item.key.id ?? "?"}: ${messageUpdateDetail(item.update)}`,
      payload: refPayload({ id: item.key.id, chat, lookup }),
    });
  }
}

function pushMessageDeletes(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
  lookup: IOutboundLookup | undefined,
): void {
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
    const chat = chatOfKey(key);
    addEvent(out, {
      ts: now,
      kind: "message.delete",
      chat,
      sender: senderOfKey(key),
      summary: `deleted ${key.id ?? "?"}`,
      payload: refPayload({ id: key.id, chat, lookup }),
    });
  }
}

function pushMessageReactions(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
  lookup: IOutboundLookup | undefined,
): void {
  const reactions = events["messages.reaction"];
  if (!reactions) return;
  for (const item of reactions) {
    const key = item.key;
    const text = item.reaction.text ?? "";
    const chat = chatOfKey(key);
    addEvent(out, {
      ts: now,
      kind: "reaction",
      chat,
      sender: senderOfKey(item.reaction.key ?? key),
      summary: `${text || "removed"} on ${key.id ?? "?"}`,
      payload: refPayload({ id: key.id, chat, lookup }),
    });
  }
}

function pushMessageMedia(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
  lookup: IOutboundLookup | undefined,
): void {
  const updates = events["messages.media-update"];
  if (!updates) return;
  for (const item of updates) {
    const state = item.media
      ? "media ready"
      : `error ${describeError(item.error)}`;
    const chat = chatOfKey(item.key);
    addEvent(out, {
      ts: now,
      kind: "message.media",
      chat,
      sender: senderOfKey(item.key),
      summary: `${item.key.id ?? "?"}: ${state}`,
      payload: refPayload({ id: item.key.id, chat, lookup }),
    });
  }
}

function receiptState(receipt: proto.IUserReceipt): string {
  if (receipt.playedTimestamp) return "played";
  if (receipt.readTimestamp) return "read";
  if (receipt.receiptTimestamp) return "delivered";
  return "receipt";
}

function pushReceipts(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void {
  const receipts = events["message-receipt.update"];
  if (!receipts) return;
  for (const item of receipts) {
    addEvent(out, {
      ts: now,
      kind: "receipt",
      chat: chatOfKey(item.key),
      sender: normalizeJid(item.receipt.userJid ?? item.key.participant),
      summary: `${receiptState(item.receipt)} ${item.key.id ?? "?"}`,
    });
  }
}

function presenceKind(presence: string): string {
  if (presence === "composing") return "typing";
  if (presence === "recording") return "recording";
  return "presence";
}

function presenceDetail(data: IPresenceLike): string {
  const parts = [data.lastKnownPresence];
  if (data.lastSeen !== undefined) parts.push(`lastSeen=${data.lastSeen}`);
  if (data.groupOnlineCount !== undefined) {
    parts.push(`online=${data.groupOnlineCount}`);
  }
  return parts.join(" ");
}

function pushPresence(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void {
  const presence = events["presence.update"];
  if (!presence) return;
  const chat = normalizeJid(presence.id) ?? presence.id;
  for (const [participant, data] of Object.entries(presence.presences)) {
    addEvent(out, {
      ts: now,
      kind: presenceKind(data.lastKnownPresence),
      chat,
      sender: normalizeJid(participant),
      summary: presenceDetail(data),
    });
  }
}

function summarizeChat(chat: IChatLike): string {
  const label = chat.name ?? chat.subject ?? chat.id ?? "chat";
  const flags: string[] = [];
  if (chat.unreadCount) flags.push(`unread=${chat.unreadCount}`);
  if (chat.archived) flags.push("archived");
  return flags.length ? `${label} (${flags.join(", ")})` : label;
}

function pushChatUpserts(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void {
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
}

function pushChatChanges(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void {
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
}

function summarizeContact(contact: IContactLike): string {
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
}

function pushContacts(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void {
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
}

function summarizeGroup(group: IGroupLike): string {
  const name = group.subject ?? group.id ?? "group";
  const count = group.size ?? group.participants?.length;
  return count === undefined ? name : `${name} (${count} members)`;
}

function pushGroupParticipants(
  out: IBridgeEventDraft[],
  update: NonNullable<BaileysEventMap["group-participants.update"]>,
  now: number,
): void {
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
}

function pushGroupUpserts(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void {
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
}

function pushGroupChanges(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void {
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
}

function pushCalls(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void {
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
}

function pushCreds(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void {
  const creds = events["creds.update"];
  if (!creds) return;
  addEvent(out, {
    ts: now,
    kind: "creds",
    summary: `updated: ${Object.keys(creds).join(", ") || "metadata"}`,
  });
}

function pushOther(
  out: IBridgeEventDraft[],
  events: Partial<BaileysEventMap>,
  now: number,
): void {
  for (const [key, value] of Object.entries(events)) {
    if (value === undefined || HANDLED_EVENTS.has(key)) continue;
    addEvent(out, { ts: now, kind: key, summary: describe(value) });
  }
}

function addChatName(
  out: IChatName[],
  id: string | null | undefined,
  name: string | null,
): void {
  const jid = normalizeJid(id);
  if (jid && name) out.push({ id: jid, name });
}

function collectChatNames(
  out: IChatName[],
  events: Partial<BaileysEventMap>,
): void {
  for (const chat of events["chats.upsert"] ?? []) {
    addChatName(out, chat.id, chat.name ?? null);
  }
  for (const chat of events["chats.update"] ?? []) {
    addChatName(out, chat.id, chat.name ?? null);
  }
}

function collectGroupNames(
  out: IChatName[],
  events: Partial<BaileysEventMap>,
): void {
  for (const group of events["groups.upsert"] ?? []) {
    addChatName(out, group.id, group.subject ?? null);
  }
  for (const group of events["groups.update"] ?? []) {
    addChatName(out, group.id, group.subject ?? null);
  }
}

function pickName(
  primary: string | null | undefined,
  fallback: string | null | undefined,
): string | null {
  return primary ?? fallback ?? null;
}

function collectContactNames(
  out: IChatName[],
  events: Partial<BaileysEventMap>,
): void {
  for (const contact of events["contacts.upsert"] ?? []) {
    addChatName(out, contact.id, pickName(contact.name, contact.notify));
  }
  for (const contact of events["contacts.update"] ?? []) {
    addChatName(out, contact.id, pickName(contact.name, contact.notify));
  }
}

export function extractChatNames(
  events: Partial<BaileysEventMap>,
): IChatName[] {
  const out: IChatName[] = [];
  collectChatNames(out, events);
  collectGroupNames(out, events);
  collectContactNames(out, events);
  return out;
}

export function toEventDrafts({
  events,
  now,
  isOutbound,
}: {
  events: Partial<BaileysEventMap>;
  now: number;
  isOutbound?: IOutboundLookup | undefined;
}): IBridgeEventDraft[] {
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
}
