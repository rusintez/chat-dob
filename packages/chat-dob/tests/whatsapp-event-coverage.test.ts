import { describe, expect, it } from "bun:test";

import {
  proto,
  type BaileysEventMap,
  type WAMessage,
  type WAMessageContent,
} from "baileys";

import {
  extractChatNames,
  mapEventDrafts,
  type IOutboundLookup,
} from "../src/whatsapp/event-format.ts";

const NOW = 1_700_000_000_000;

const createMessage = ({
  content,
  key = {},
  messageTimestamp = 1_700_000_000,
  participant = null,
}: {
  content: WAMessageContent | undefined;
  key?: Partial<WAMessage["key"]>;
  messageTimestamp?: number | null;
  participant?: string | null;
}) => {
  return {
    key: {
      id: "m1",
      remoteJid: "123:4@s.whatsapp.net",
      fromMe: false,
      ...key,
    },
    message: content ?? null,
    messageTimestamp,
    participant,
  };
};

const createDraft = (
  events: Partial<BaileysEventMap>,
  isOutbound?: IOutboundLookup,
) => {
  return mapEventDrafts({ events, now: NOW, isOutbound });
};

const createUnknownEvents = (entries: Record<string, unknown>) => {
  const events: Partial<BaileysEventMap> = {};
  Object.assign(events, entries);
  return events;
};

describe("connection updates coverage", () => {
  it("logs open, connecting, and close summaries", () => {
    expect(
      createDraft({ "connection.update": { connection: "open" } }),
    ).toEqual([
      {
        ts: NOW,
        kind: "connection",
        chat: null,
        sender: null,
        summary: "open",
      },
    ]);
    expect(
      createDraft({ "connection.update": { connection: "connecting" } })[0]
        ?.summary,
    ).toBe("connecting");

    const closeError = Object.assign(new Error("socket died"), {
      statusCode: 440,
    });
    const close = createDraft({
      "connection.update": {
        connection: "close",
        lastDisconnect: { error: closeError, date: new Date(NOW) },
      },
    });
    expect(close).toEqual([
      {
        ts: NOW,
        kind: "connection",
        chat: null,
        sender: null,
        summary: "close (440): socket died",
      },
    ]);

    const plainError = new Error("no code");
    const plainClose = createDraft({
      "connection.update": {
        connection: "close",
        lastDisconnect: { error: plainError, date: new Date(NOW) },
      },
    });
    expect(plainClose[0]?.summary).toBe("close: no code");

    const outputError = Object.assign(new Error("output closed"), {
      output: { statusCode: 401 },
    });
    const outputClose = createDraft({
      "connection.update": {
        connection: "close",
        lastDisconnect: { error: outputError, date: new Date(NOW) },
      },
    });
    expect(outputClose[0]?.summary).toBe("close (401): output closed");
  });

  it("logs flags, QR codes, and ignores empty updates", () => {
    const flags = createDraft({
      "connection.update": {
        isNewLogin: true,
        receivedPendingNotifications: true,
      },
    });
    expect(flags).toEqual([
      {
        ts: NOW,
        kind: "connection",
        chat: null,
        sender: null,
        summary: "new login, pending notifications received",
      },
    ]);
    expect(
      createDraft({
        "connection.update": { receivedPendingNotifications: true },
      })[0]?.summary,
    ).toBe("pending notifications received");
    expect(createDraft({ "connection.update": {} })).toEqual([]);

    const qr = createDraft({
      "connection.update": { qr: "qr-data", connection: "open" },
    });
    expect(qr.map((event) => event.kind)).toEqual([
      "connection.qr",
      "connection",
    ]);
    expect(qr[0]?.summary).toBe("QR ready");
    expect(qr[1]?.summary).toBe("open");
  });
});

describe("history and lid mapping coverage", () => {
  it("summarizes history chunks without progress", () => {
    const events = createDraft({
      "messaging-history.set": { messages: [], chats: [], contacts: [] },
    });
    expect(events).toEqual([
      {
        ts: NOW,
        kind: "history",
        chat: null,
        sender: null,
        summary: "chunk: 0 msgs, 0 chats, 0 contacts, progress -",
      },
    ]);
  });

  it("logs history status with and without explicit completion", () => {
    const syncType = proto.HistorySync.HistorySyncType.RECENT;
    const explicit = createDraft({
      "messaging-history.status": {
        syncType,
        status: "complete",
        explicit: true,
      },
    });
    expect(explicit[0]).toMatchObject({
      kind: "history.status",
      summary: `${syncType}: complete (explicit)`,
    });
    const inferred = createDraft({
      "messaging-history.status": {
        syncType,
        status: "paused",
        explicit: false,
      },
    });
    expect(inferred[0]?.summary).toBe(`${syncType}: paused`);
  });

  it("logs lid mappings", () => {
    const events = createDraft({
      "lid-mapping.update": { lid: "123@lid", pn: "456@s.whatsapp.net" },
    });
    expect(events).toEqual([
      {
        ts: NOW,
        kind: "lid-mapping",
        chat: "456@s.whatsapp.net",
        sender: "123@lid",
        summary: "123@lid -> 456@s.whatsapp.net",
      },
    ]);
  });
});

describe("message upsert coverage", () => {
  it("logs unsupported content with fallback sender and payload fields", () => {
    const events = createDraft({
      "messages.upsert": {
        type: "notify",
        messages: [
          createMessage({ content: { protocolMessage: { type: 0 } } }),
        ],
      },
    });
    expect(events).toEqual([
      {
        ts: NOW,
        kind: "message",
        chat: "123@s.whatsapp.net",
        sender: "123@s.whatsapp.net",
        summary: "[notify] [protocolMessage]",
        payload: {
          id: "m1",
          chat: "123@s.whatsapp.net",
          ts: 1_700_000_000,
          fromMe: false,
          sender: "123@s.whatsapp.net",
          kind: "protocolMessage",
          body: "",
          sentByBridge: false,
        },
      },
    ]);
  });

  it("uses empty and unknown content types", () => {
    const messages = createDraft({
      "messages.upsert": {
        type: "append",
        messages: [
          createMessage({ content: undefined }),
          createMessage({ content: {} }),
        ],
      },
    });
    expect(messages[0]).toMatchObject({
      summary: "[append] [empty]",
      payload: { kind: "empty", body: "" },
    });
    expect(messages[1]).toMatchObject({
      summary: "[append] [unknown]",
      payload: { kind: "unknown", body: "" },
    });
  });

  it("resolves group senders from key participants and top-level participants", () => {
    const group = createDraft({
      "messages.upsert": {
        type: "notify",
        messages: [
          createMessage({
            content: { protocolMessage: { type: 0 } },
            key: {
              remoteJid: "group@g.us",
              participant: "456:2@s.whatsapp.net",
            },
          }),
          createMessage({
            content: { protocolMessage: { type: 0 } },
            key: { remoteJid: "group@g.us" },
            participant: "789:3@s.whatsapp.net",
          }),
          createMessage({
            content: { protocolMessage: { type: 0 } },
            key: { remoteJid: "group@g.us" },
          }),
        ],
      },
    });
    expect(group[0]).toMatchObject({
      chat: "group@g.us",
      sender: "456@s.whatsapp.net",
      payload: { sender: "456@s.whatsapp.net" },
    });
    expect(group[1]).toMatchObject({
      sender: "789@s.whatsapp.net",
      payload: { sender: "789@s.whatsapp.net" },
    });
    expect(group[2]).toMatchObject({ sender: null, payload: { sender: null } });
  });

  it("handles missing ids, timestamps, chats, and reaction upserts", () => {
    const noId = createDraft({
      "messages.upsert": {
        type: "append",
        messages: [
          createMessage({
            content: { protocolMessage: { type: 0 } },
            key: { id: null, fromMe: true },
            messageTimestamp: null,
          }),
        ],
      },
    });
    expect(noId).toEqual([
      {
        ts: NOW,
        kind: "message",
        chat: "123@s.whatsapp.net",
        sender: "me",
        summary: "[append] [protocolMessage]",
        payload: {
          id: "",
          chat: "123@s.whatsapp.net",
          ts: 0,
          fromMe: true,
          sender: "me",
          kind: "protocolMessage",
          body: "",
          sentByBridge: false,
        },
      },
    ]);

    expect(
      createDraft({
        "messages.upsert": {
          type: "notify",
          messages: [
            createMessage({
              content: { protocolMessage: { type: 0 } },
              key: { remoteJid: null },
            }),
          ],
        },
      }),
    ).toEqual([]);

    expect(
      createDraft({
        "messages.upsert": {
          type: "notify",
          messages: [
            createMessage({
              content: {
                reactionMessage: {
                  text: "👍",
                  key: { id: "m1", remoteJid: "123@s.whatsapp.net" },
                },
              },
            }),
          ],
        },
      }),
    ).toEqual([]);
  });

  it("summarizes media messages and checks outbound ids without rows", () => {
    const media = createDraft({
      "messages.upsert": {
        type: "notify",
        messages: [
          createMessage({ content: { imageMessage: { caption: "pic" } } }),
        ],
      },
    });
    expect(media[0]?.summary).toBe("[notify] [image] [image] pic");

    const outbound = createDraft(
      {
        "messages.upsert": {
          type: "notify",
          messages: [
            createMessage({
              content: { protocolMessage: { type: 0 } },
              key: { id: "out2", fromMe: true },
            }),
          ],
        },
      },
      ({ id, chat }) => id === "out2" && chat === "123@s.whatsapp.net",
    );
    expect(outbound[0]?.payload).toMatchObject({
      id: "out2",
      fromMe: true,
      sender: "me",
      sentByBridge: true,
    });
  });
});

describe("message updates, deletes, reactions, and media coverage", () => {
  it("logs message updates with and without status", () => {
    const empty = createDraft({
      "messages.update": [
        {
          key: { id: "m1", remoteJid: "123@s.whatsapp.net" },
          update: {},
        },
      ],
    });
    expect(empty[0]).toMatchObject({
      kind: "message.update",
      chat: "123@s.whatsapp.net",
      sender: "123@s.whatsapp.net",
      summary: "m1: updated",
      payload: {
        id: "m1",
        chat: "123@s.whatsapp.net",
        sentByBridge: false,
      },
    });

    const fields = createDraft({
      "messages.update": [
        {
          key: { id: "m2", remoteJid: "123@s.whatsapp.net", fromMe: true },
          update: { status: 4, messageTimestamp: 2 },
        },
        {
          key: {
            id: "m3",
            remoteJid: "group@g.us",
            participant: "456:2@s.whatsapp.net",
          },
          update: { messageTimestamp: 5 },
        },
        {
          key: { id: "m4" },
          update: { status: 1 },
        },
      ],
    });
    expect(fields[0]).toMatchObject({
      sender: "me",
      summary: "m2: status=4 messageTimestamp",
    });
    expect(fields[1]).toMatchObject({
      chat: "group@g.us",
      sender: "456@s.whatsapp.net",
      summary: "m3: messageTimestamp",
    });
    expect(fields).toHaveLength(2);

    const noId = createDraft({
      "messages.update": [
        {
          key: { remoteJid: "123@s.whatsapp.net" },
          update: { status: 1 },
        },
      ],
    });
    expect(noId[0]).toMatchObject({ summary: "?: status=1" });
    expect(noId[0]?.payload).toBeUndefined();
  });

  it("logs message deletes for keys and clears", () => {
    const deletes = createDraft(
      {
        "messages.delete": {
          keys: [
            { id: "m1", remoteJid: "123@s.whatsapp.net", fromMe: true },
            { remoteJid: "123@s.whatsapp.net" },
          ],
        },
      },
      ({ id }) => id === "m1",
    );
    expect(deletes[0]).toMatchObject({
      kind: "message.delete",
      chat: "123@s.whatsapp.net",
      sender: "me",
      summary: "deleted m1",
      payload: {
        id: "m1",
        chat: "123@s.whatsapp.net",
        sentByBridge: true,
      },
    });
    expect(deletes[1]).toMatchObject({
      sender: "123@s.whatsapp.net",
      summary: "deleted ?",
    });
    expect(deletes[1]?.payload).toBeUndefined();

    const cleared = createDraft({
      "messages.delete": { all: true, jid: "123@s.whatsapp.net" },
    });
    expect(cleared).toEqual([
      {
        ts: NOW,
        kind: "message.delete",
        chat: "123@s.whatsapp.net",
        sender: null,
        summary: "cleared all messages",
      },
    ]);
  });

  it("logs reactions with reaction keys and fallbacks", () => {
    const reactions = createDraft(
      {
        "messages.reaction": [
          {
            key: { id: "m1", remoteJid: "123@s.whatsapp.net" },
            reaction: {
              key: { remoteJid: "456@s.whatsapp.net", fromMe: true },
            },
          },
          {
            key: {
              id: "m2",
              remoteJid: "group@g.us",
              participant: "789@s.whatsapp.net",
            },
            reaction: { text: "👍" },
          },
          {
            key: { remoteJid: "123@s.whatsapp.net" },
            reaction: {},
          },
        ],
      },
      ({ id }) => id === "m2",
    );
    expect(reactions[0]).toMatchObject({
      kind: "reaction",
      chat: "123@s.whatsapp.net",
      sender: "me",
      summary: "removed on m1",
      payload: {
        id: "m1",
        chat: "123@s.whatsapp.net",
        sentByBridge: false,
      },
    });
    expect(reactions[1]).toMatchObject({
      chat: "group@g.us",
      sender: "789@s.whatsapp.net",
      summary: "👍 on m2",
      payload: { sentByBridge: true },
    });
    expect(reactions[2]).toMatchObject({ summary: "removed on ?" });
    expect(reactions[2]?.payload).toBeUndefined();
  });

  it("logs media updates and errors", () => {
    const media = createDraft(
      {
        "messages.media-update": [
          {
            key: { id: "m3", remoteJid: "123@s.whatsapp.net" },
            media: {
              ciphertext: new Uint8Array([1]),
              iv: new Uint8Array([2]),
            },
          },
          {
            key: { id: "m4", remoteJid: "123@s.whatsapp.net" },
          },
          {
            key: {
              remoteJid: "group@g.us",
              fromMe: true,
              participant: "456@s.whatsapp.net",
            },
            media: {
              ciphertext: new Uint8Array([1]),
              iv: new Uint8Array([2]),
            },
          },
        ],
      },
      ({ id }) => id === "m4",
    );
    expect(media[0]).toMatchObject({
      kind: "message.media",
      chat: "123@s.whatsapp.net",
      sender: "123@s.whatsapp.net",
      summary: "m3: media ready",
      payload: {
        id: "m3",
        chat: "123@s.whatsapp.net",
        sentByBridge: false,
      },
    });
    expect(media[1]).toMatchObject({
      summary: "m4: error unknown error",
      payload: {
        id: "m4",
        chat: "123@s.whatsapp.net",
        sentByBridge: true,
      },
    });
    expect(media[2]).toMatchObject({
      chat: "group@g.us",
      sender: "me",
      summary: "?: media ready",
    });
    expect(media[2]?.payload).toBeUndefined();
  });

  it("logs receipt states and senders", () => {
    const receipts = createDraft({
      "message-receipt.update": [
        {
          key: { id: "m1", remoteJid: "123@s.whatsapp.net" },
          receipt: {
            userJid: "123@s.whatsapp.net",
            playedTimestamp: 1,
          },
        },
        {
          key: { id: "m2", remoteJid: "123@s.whatsapp.net" },
          receipt: {
            userJid: "123@s.whatsapp.net",
            receiptTimestamp: 1,
          },
        },
        {
          key: {
            id: "m3",
            remoteJid: "group@g.us",
            participant: "456:2@s.whatsapp.net",
          },
          receipt: {},
        },
        {
          key: { remoteJid: "123@s.whatsapp.net" },
          receipt: { readTimestamp: 1 },
        },
      ],
    });
    expect(receipts.map((event) => event.summary)).toEqual([
      "played m1",
      "delivered m2",
      "receipt m3",
      "read ?",
    ]);
    expect(receipts[2]?.sender).toBe("456@s.whatsapp.net");
    expect(receipts[3]?.sender).toBeNull();
  });

  it("logs presence kinds and details", () => {
    const presence = createDraft({
      "presence.update": {
        id: "123@s.whatsapp.net",
        presences: {
          "123@s.whatsapp.net": {
            lastKnownPresence: "recording",
            lastSeen: 10,
            groupOnlineCount: 3,
          },
          "456@s.whatsapp.net": { lastKnownPresence: "paused" },
          "789@s.whatsapp.net": { lastKnownPresence: "composing" },
        },
      },
    });
    expect(presence[0]).toMatchObject({
      kind: "recording",
      chat: "123@s.whatsapp.net",
      sender: "123@s.whatsapp.net",
      summary: "recording lastSeen=10 online=3",
    });
    expect(presence[1]).toMatchObject({
      kind: "presence",
      sender: "456@s.whatsapp.net",
      summary: "paused",
    });
    expect(presence[2]).toMatchObject({
      kind: "typing",
      sender: "789@s.whatsapp.net",
      summary: "composing",
    });
    expect(
      createDraft({
        "presence.update": { id: "123@s.whatsapp.net", presences: {} },
      }),
    ).toEqual([]);
  });
});

describe("chats, contacts, groups, calls, and creds coverage", () => {
  it("logs chat upserts, updates, deletes, and locks", () => {
    const longName = "x".repeat(200);
    const longId = "y".repeat(500);
    const events = createDraft({
      "chats.upsert": [
        {
          id: "a@s.whatsapp.net",
          name: "Alice",
          unreadCount: 2,
          archived: true,
        },
        { id: "b@s.whatsapp.net" },
        {},
      ],
      "chats.update": [
        {
          id: "a@s.whatsapp.net",
          unreadCount: 4,
          archived: false,
          conditional: () => true,
        },
        { conditional: () => true },
        { id: "b@s.whatsapp.net", name: longName },
      ],
      "chats.delete": ["a@s.whatsapp.net", longId],
      "chats.lock": { id: "a@s.whatsapp.net", locked: true },
    });
    expect(events[0]).toMatchObject({
      kind: "chat.upsert",
      chat: "a@s.whatsapp.net",
      summary: "Alice (unread=2, archived)",
    });
    expect(events[1]).toMatchObject({
      chat: "b@s.whatsapp.net",
      summary: "b@s.whatsapp.net",
    });
    expect(events[2]).toMatchObject({ chat: null, summary: "chat" });
    expect(events[3]).toMatchObject({
      kind: "chat.update",
      chat: "a@s.whatsapp.net",
      summary: "id=a@s.whatsapp.net, unreadCount=4, archived=false",
    });
    expect(events[4]).toMatchObject({ chat: null, summary: "updated" });
    expect(events[5]?.summary).toBe(
      `id=b@s.whatsapp.net, name=${"x".repeat(79)}…`,
    );
    expect(events[6]).toMatchObject({
      kind: "chat.delete",
      chat: "a@s.whatsapp.net",
      summary: "deleted a@s.whatsapp.net",
    });
    expect(events[7]?.summary).toHaveLength(400);
    expect(events[7]?.summary.endsWith("…")).toBe(true);
    expect(events[8]).toMatchObject({
      kind: "chat.lock",
      chat: "a@s.whatsapp.net",
      summary: "locked",
    });

    const unlocked = createDraft({
      "chats.lock": { id: "a@s.whatsapp.net", locked: false },
    });
    expect(unlocked[0]?.summary).toBe("unlocked");
  });

  it("logs contact summaries and truncation", () => {
    const events = createDraft({
      "contacts.upsert": [
        {
          id: "a@s.whatsapp.net",
          name: "Alice",
          phoneNumber: "555@s.whatsapp.net",
          status: "busy",
        },
        { id: "b@s.whatsapp.net", notify: "Bee" },
      ],
      "contacts.update": [
        { id: "a@s.whatsapp.net", phoneNumber: "a@s.whatsapp.net" },
        { status: "s".repeat(200) },
        { id: "c@s.whatsapp.net" },
      ],
    });
    expect(events[0]).toMatchObject({
      kind: "contact.upsert",
      chat: "a@s.whatsapp.net",
      summary: "Alice | 555@s.whatsapp.net | status=busy",
    });
    expect(events[1]).toMatchObject({
      chat: "b@s.whatsapp.net",
      summary: "Bee",
    });
    expect(events[2]).toMatchObject({
      kind: "contact.update",
      chat: "a@s.whatsapp.net",
      summary: "a@s.whatsapp.net",
    });
    expect(events[3]).toMatchObject({
      chat: null,
      summary: `contact | status=${"s".repeat(79)}…`,
    });
    expect(events[4]).toMatchObject({
      chat: "c@s.whatsapp.net",
      summary: "c@s.whatsapp.net",
    });
  });

  it("logs group upserts and updates", () => {
    const events = createDraft({
      "groups.upsert": [
        {
          id: "g@g.us",
          owner: undefined,
          subject: "Team",
          size: 5,
          participants: [],
        },
        {
          id: "h@g.us",
          owner: undefined,
          subject: "Crew",
          participants: [{ id: "1@s.whatsapp.net" }],
        },
        {
          id: "i@g.us",
          owner: undefined,
          subject: "Empty",
          participants: [],
        },
      ],
      "groups.update": [
        {
          id: "g@g.us",
          author: "admin@s.whatsapp.net",
          subject: "Renamed",
          participants: [],
        },
        {},
      ],
    });
    expect(events[0]).toMatchObject({
      kind: "group.upsert",
      chat: "g@g.us",
      summary: "Team (5 members)",
    });
    expect(events[1]).toMatchObject({ summary: "Crew (1 members)" });
    expect(events[2]).toMatchObject({ summary: "Empty (0 members)" });
    expect(events[3]).toMatchObject({
      kind: "group.update",
      chat: "g@g.us",
      sender: "admin@s.whatsapp.net",
      summary: "id=g@g.us, author=admin@s.whatsapp.net, subject=Renamed",
    });
    expect(events[4]).toMatchObject({
      kind: "group.update",
      chat: null,
      sender: null,
      summary: "updated",
    });
  });

  it("logs group participants, join requests, and member tags", () => {
    const events = createDraft({
      "group-participants.update": {
        id: "group@g.us",
        author: "admin@s.whatsapp.net",
        participants: [
          { id: "1@s.whatsapp.net", name: "A" },
          { id: "2@s.whatsapp.net", notify: "B" },
          { id: "3@s.whatsapp.net", phoneNumber: "444" },
          { id: "4@s.whatsapp.net" },
        ],
        action: "promote",
      },
      "group.join-request": {
        id: "group@g.us",
        author: "789@s.whatsapp.net",
        participant: "456@s.whatsapp.net",
        action: "revoked",
        method: undefined,
      },
      "group.member-tag.update": {
        groupId: "group@g.us",
        participant: "456@s.whatsapp.net",
        label: "vip",
      },
    });
    expect(events[0]).toEqual({
      ts: NOW,
      kind: "group.promote",
      chat: "group@g.us",
      sender: "admin@s.whatsapp.net",
      summary: "promote: A, B, 444, 4@s.whatsapp.net",
    });
    expect(events[1]).toEqual({
      ts: NOW,
      kind: "group.join-request",
      chat: "group@g.us",
      sender: "789@s.whatsapp.net",
      summary: "revoked 456@s.whatsapp.net",
    });
    expect(events[2]).toEqual({
      ts: NOW,
      kind: "group.member-tag",
      chat: "group@g.us",
      sender: "456@s.whatsapp.net",
      summary: "tag=vip",
    });

    const cleared = createDraft({
      "group.member-tag.update": {
        groupId: "group@g.us",
        participant: "456@s.whatsapp.net",
        label: "",
      },
    });
    expect(cleared[0]?.summary).toBe("tag cleared");
  });

  it("logs calls and credential updates", () => {
    const calls = createDraft({
      call: [
        {
          chatId: "123@s.whatsapp.net",
          from: "123:4@s.whatsapp.net",
          id: "call1",
          date: new Date(NOW),
          status: "offer",
          offline: false,
          isVideo: true,
        },
        {
          chatId: "group@g.us",
          from: "456:2@s.whatsapp.net",
          id: "call2",
          date: new Date(NOW),
          status: "accept",
          offline: true,
          isGroup: true,
        },
      ],
    });
    expect(calls[0]).toMatchObject({
      kind: "call",
      chat: "123@s.whatsapp.net",
      sender: "123@s.whatsapp.net",
      summary: "offer video id=call1",
    });
    expect(calls[1]).toMatchObject({
      chat: "group@g.us",
      sender: "456@s.whatsapp.net",
      summary: "accept group id=call2",
    });

    expect(
      createDraft({ "creds.update": { registered: true } })[0],
    ).toMatchObject({
      kind: "creds",
      chat: null,
      sender: null,
      summary: "updated: registered",
    });
    expect(createDraft({ "creds.update": {} })[0]?.summary).toBe(
      "updated: metadata",
    );
  });
});

describe("unknown events and chat names coverage", () => {
  it("describes unknown event values and truncates summaries", () => {
    const circular: Record<string, unknown> = { name: "loop" };
    circular.self = circular;
    const events = createDraft(
      createUnknownEvents({
        "custom.note": "x".repeat(500),
        "custom.number": 42,
        "custom.null": null,
        "custom.date": new Date(NOW),
        "custom.bytes": new Uint8Array([1, 2, 3]),
        "custom.circular": circular,
        "custom.skip": undefined,
      }),
    );
    expect(events.map((event) => event.kind)).toEqual([
      "custom.note",
      "custom.number",
      "custom.null",
      "custom.date",
      "custom.bytes",
      "custom.circular",
    ]);
    expect(events[0]?.summary).toHaveLength(400);
    expect(events[0]?.summary.endsWith("…")).toBe(true);
    expect(events[1]?.summary).toBe("42");
    expect(events[2]?.summary).toBe("null");
    expect(events[3]?.summary).toBe(new Date(NOW).toISOString());
    expect(events[4]?.summary).toBe("[bytes 3]");
    expect(events[5]?.summary).toBe("[object Object]");
  });

  it("collects chat, group, and contact names from all sources", () => {
    expect(extractChatNames({})).toEqual([]);
    expect(
      extractChatNames({
        "chats.upsert": [
          { id: "a@s.whatsapp.net", name: "Alice" },
          { id: "b@s.whatsapp.net" },
        ],
        "chats.update": [
          { id: "c@s.whatsapp.net", name: "Carol" },
          { id: "d@s.whatsapp.net" },
        ],
        "groups.upsert": [
          {
            id: "g@g.us",
            owner: undefined,
            subject: "Group",
            participants: [],
          },
          {
            id: "h@g.us",
            owner: undefined,
            subject: "",
            participants: [],
          },
        ],
        "groups.update": [
          { id: "i@g.us", subject: "Updated Group" },
          { id: "j@g.us" },
        ],
        "contacts.upsert": [
          { id: "e@s.whatsapp.net", name: "Eve" },
          { id: "f@s.whatsapp.net" },
        ],
        "contacts.update": [
          { id: "g@s.whatsapp.net", notify: "Gus" },
          { id: "h2@s.whatsapp.net", name: "Hal", notify: "Ignored" },
        ],
      }),
    ).toEqual([
      { id: "a@s.whatsapp.net", name: "Alice" },
      { id: "c@s.whatsapp.net", name: "Carol" },
      { id: "g@g.us", name: "Group" },
      { id: "i@g.us", name: "Updated Group" },
      { id: "e@s.whatsapp.net", name: "Eve" },
      { id: "g@s.whatsapp.net", name: "Gus" },
      { id: "h2@s.whatsapp.net", name: "Hal" },
    ]);
  });
});
