import { describe, expect, it } from "bun:test";

import type { WAMessage, WAMessageContent } from "baileys";

import {
  extractChatNames,
  mapEventDrafts,
} from "../src/whatsapp/event-format.ts";

const NOW = 1_700_000_000_000;

type ILookup = (args: { chat: string; id: string }) => boolean;

const createMessage = ({
  content,
  key = {},
}: {
  content: WAMessageContent | undefined;
  key?: Partial<WAMessage["key"]>;
}): WAMessage => {
  return {
    key: {
      id: "m1",
      remoteJid: "123@s.whatsapp.net",
      fromMe: false,
      ...key,
    },
    message: content ?? null,
    messageTimestamp: 1_700_000_000,
  };
};

const createDraft = (
  events: Parameters<typeof mapEventDrafts>[0]["events"],
  isOutbound?: ILookup,
) => {
  return mapEventDrafts({ events, now: NOW, isOutbound });
};

describe("mapEventDrafts messages", () => {
  it("logs live messages with chat, sender, body, and payload", () => {
    const events = createDraft({
      "messages.upsert": {
        type: "notify",
        messages: [createMessage({ content: { conversation: "hello" } })],
      },
    });
    expect(events).toEqual([
      {
        ts: NOW,
        kind: "message",
        chat: "123@s.whatsapp.net",
        sender: "123@s.whatsapp.net",
        summary: "[notify] [text] hello",
        payload: {
          id: "m1",
          chat: "123@s.whatsapp.net",
          ts: 1_700_000_000,
          fromMe: false,
          sender: "123@s.whatsapp.net",
          kind: "text",
          body: "hello",
          sentByBridge: false,
        },
      },
    ]);
  });

  it("sets sentByBridge only for outbound ids", () => {
    const events = createDraft(
      {
        "messages.upsert": {
          type: "notify",
          messages: [
            createMessage({
              content: { conversation: "mine" },
              key: { id: "out1", fromMe: true },
            }),
            createMessage({
              content: { conversation: "user" },
              key: { id: "in1", fromMe: true },
            }),
          ],
        },
      },
      ({ chat, id }) => chat === "123@s.whatsapp.net" && id === "out1",
    );
    expect(events[0]?.payload).toMatchObject({
      id: "out1",
      fromMe: true,
      sender: "me",
      sentByBridge: true,
    });
    expect(events[1]?.payload).toMatchObject({
      id: "in1",
      fromMe: true,
      sender: "me",
      sentByBridge: false,
    });
  });

  it("logs message updates, deletes, reactions, and media refs", () => {
    const events = createDraft(
      {
        "messages.update": [
          {
            key: { id: "m1", remoteJid: "123@s.whatsapp.net" },
            update: { status: 4 },
          },
        ],
        "messages.delete": {
          keys: [{ id: "m2", remoteJid: "123@s.whatsapp.net" }],
        },
        "messages.reaction": [
          {
            key: { id: "m1", remoteJid: "123@s.whatsapp.net" },
            reaction: { text: "👍", key: { remoteJid: "456@s.whatsapp.net" } },
          },
        ],
        "messages.media-update": [
          {
            key: { id: "m3", remoteJid: "123@s.whatsapp.net" },
            media: { ciphertext: new Uint8Array([1]), iv: new Uint8Array([2]) },
          },
        ],
      },
      ({ id }) => id === "m2",
    );
    expect(events.map((event) => event.kind)).toEqual([
      "message.update",
      "message.delete",
      "reaction",
      "message.media",
    ]);
    expect(events[0]?.summary).toBe("m1: status=4");
    expect(events[1]?.summary).toBe("deleted m2");
    expect(events[2]?.summary).toBe("👍 on m1");
    expect(events[3]?.summary).toBe("m3: media ready");
    expect(events.map((event) => event.payload)).toEqual([
      { id: "m1", chat: "123@s.whatsapp.net", sentByBridge: false },
      { id: "m2", chat: "123@s.whatsapp.net", sentByBridge: true },
      { id: "m1", chat: "123@s.whatsapp.net", sentByBridge: false },
      { id: "m3", chat: "123@s.whatsapp.net", sentByBridge: false },
    ]);
  });

  it("omits the ref payload when clearing all messages", () => {
    const events = createDraft({
      "messages.delete": { all: true, jid: "123@s.whatsapp.net" },
    });
    expect(events).toEqual([
      {
        ts: NOW,
        kind: "message.delete",
        chat: "123@s.whatsapp.net",
        sender: null,
        summary: "cleared all messages",
      },
    ]);
  });
});

describe("mapEventDrafts presence and receipts", () => {
  it("logs typing and presence updates", () => {
    const events = createDraft({
      "presence.update": {
        id: "123@s.whatsapp.net",
        presences: {
          "123@s.whatsapp.net": {
            lastKnownPresence: "composing",
            lastSeen: 1_700_000_000,
          },
          "456@s.whatsapp.net": { lastKnownPresence: "available" },
        },
      },
    });
    expect(events[0]).toEqual({
      ts: NOW,
      kind: "typing",
      chat: "123@s.whatsapp.net",
      sender: "123@s.whatsapp.net",
      summary: "composing lastSeen=1700000000",
    });
    expect(events[1]?.kind).toBe("presence");
    expect(events[1]?.sender).toBe("456@s.whatsapp.net");
  });

  it("logs read receipts", () => {
    const events = createDraft({
      "message-receipt.update": [
        {
          key: { id: "m1", remoteJid: "123@s.whatsapp.net" },
          receipt: { userJid: "123@s.whatsapp.net", readTimestamp: 1 },
        },
      ],
    });
    expect(events).toEqual([
      {
        ts: NOW,
        kind: "receipt",
        chat: "123@s.whatsapp.net",
        sender: "123@s.whatsapp.net",
        summary: "read m1",
      },
    ]);
  });
});

describe("mapEventDrafts groups and chats", () => {
  it("logs group joins, leaves, and join requests", () => {
    const events = createDraft({
      "group-participants.update": {
        id: "group@g.us",
        author: "admin@s.whatsapp.net",
        participants: [{ id: "456@s.whatsapp.net", name: "Bob" }],
        action: "add",
      },
      "group.join-request": {
        id: "group@g.us",
        author: "789@s.whatsapp.net",
        participant: "456@s.whatsapp.net",
        action: "created",
        method: "invite_link",
      },
    });
    expect(events[0]).toMatchObject({
      kind: "group.add",
      chat: "group@g.us",
      sender: "admin@s.whatsapp.net",
      summary: "add: Bob",
    });
    expect(events[1]).toMatchObject({
      kind: "group.join-request",
      chat: "group@g.us",
      summary: "created 456@s.whatsapp.net via invite_link",
    });
  });

  it("logs chat and contact updates, settings, and calls", () => {
    const events = createDraft({
      "chats.update": [
        {
          id: "123@s.whatsapp.net",
          unreadCount: 3,
          archived: true,
        },
      ],
      "contacts.update": [{ id: "123@s.whatsapp.net", status: "busy" }],
      "settings.update": { setting: "locale", value: "en_US" },
      call: [
        {
          chatId: "123@s.whatsapp.net",
          from: "123@s.whatsapp.net",
          id: "call1",
          date: new Date(NOW),
          status: "offer",
          offline: false,
          isVideo: true,
        },
      ],
    });
    expect(
      events.find((event) => event.kind === "chat.update")?.summary,
    ).toContain("unreadCount=3");
    expect(
      events.find((event) => event.kind === "contact.update")?.summary,
    ).toContain("status=busy");
    expect(
      events.find((event) => event.kind === "settings.update")?.summary,
    ).toContain("locale");
    expect(events.find((event) => event.kind === "call")?.summary).toBe(
      "offer video id=call1",
    );
  });
});

describe("extractChatNames", () => {
  it("collects chat, group, and contact names", () => {
    expect(
      extractChatNames({
        "chats.upsert": [{ id: "a@s.whatsapp.net", name: "Alice" }],
        "groups.upsert": [
          {
            id: "group@g.us",
            owner: undefined,
            subject: "Test",
            participants: [],
          },
        ],
        "contacts.update": [{ id: "b@s.whatsapp.net", notify: "Bob" }],
      }),
    ).toEqual([
      { id: "a@s.whatsapp.net", name: "Alice" },
      { id: "group@g.us", name: "Test" },
      { id: "b@s.whatsapp.net", name: "Bob" },
    ]);
  });
});

describe("mapEventDrafts connection and history", () => {
  it("logs connection changes, QR, and summarized history", () => {
    const events = createDraft({
      "connection.update": {
        qr: "qr-data",
      },
      "messaging-history.set": {
        chats: [],
        contacts: [],
        messages: [createMessage({ content: { conversation: "old" } })],
        progress: 50,
      },
    });
    expect(events.map((event) => event.kind)).toEqual([
      "connection.qr",
      "history",
    ]);
    expect(events[0]).toMatchObject({ kind: "connection.qr" });
    expect(events[1]).toMatchObject({
      kind: "history",
      summary: "chunk: 1 msgs, 0 chats, 0 contacts, progress 50",
    });
    expect(events[1]?.payload).toBeUndefined();
    expect(events.some((event) => event.kind === "message")).toBe(false);
  });
});
