import { describe, expect, it } from "bun:test";

import {
  bumpMeta,
  createWebhook,
  deleteMessageRow,
  getMediaRow,
  getMessageRow,
  getMeta,
  getWebhookSecret,
  initBridgeSchema,
  insertEvents,
  insertMedia,
  insertMessages,
  isOutbound,
  listLatestEvents,
  listLatestMessages,
  listChats,
  listEventsPage,
  listMedia,
  listPendingMedia,
  listWebhooks,
  markMediaDone,
  getMediaCounts,
  getMetaNumber,
  recordOutbound,
  removeWebhook,
  setMeta,
  updateMessageRow,
} from "../src/core/store.ts";
import { createFakeSql } from "./fake-sql.ts";

const createFreshSql = () => {
  const sql = createFakeSql();
  initBridgeSchema(sql);
  return sql;
};

describe("store meta", () => {
  it("reads and writes meta values", () => {
    const sql = createFreshSql();
    expect(getMeta({ sql, key: "x" })).toBeNull();
    setMeta({ sql, key: "x", value: "5" });
    expect(getMeta({ sql, key: "x" })).toBe("5");
    expect(getMetaNumber({ sql, key: "x" })).toBe(5);
    expect(getMetaNumber({ sql, key: "missing" })).toBe(0);
    expect(bumpMeta({ sql, key: "x", by: 2 })).toBe(7);
  });
});

describe("messages", () => {
  it("inserts, dedupes, and lists newest first", () => {
    const sql = createFreshSql();
    const rows = [
      {
        id: "a",
        chat: "c1",
        ts: 10,
        fromMe: false,
        sender: "s1",
        kind: "text",
        body: "one",
      },
      {
        id: "b",
        chat: "c1",
        ts: 20,
        fromMe: true,
        sender: "me",
        kind: "text",
        body: "two",
      },
      {
        id: "c",
        chat: "c2",
        ts: 15,
        fromMe: false,
        sender: "s2",
        kind: "image",
        body: "[image]",
      },
    ];
    expect(insertMessages({ sql, rows })).toBe(3);
    expect(insertMessages({ sql, rows })).toBe(0);
    expect(listLatestMessages({ sql, limit: 10 }).map((r) => r.id)).toEqual([
      "b",
      "c",
      "a",
    ]);
    expect(
      listLatestMessages({ sql, limit: 10, chat: "c1" }).map((r) => r.id),
    ).toEqual(["b", "a"]);
  });

  it("looks up a stored message by chat and id", () => {
    const sql = createFreshSql();
    insertMessages({
      sql,
      rows: [
        {
          id: "a",
          chat: "c1",
          ts: 10,
          fromMe: true,
          sender: "me",
          kind: "text",
          body: "own",
        },
      ],
    });
    expect(getMessageRow({ sql, chat: "c1", id: "a" })).toEqual({
      id: "a",
      chat: "c1",
      ts: 10,
      fromMe: true,
      sender: "me",
      kind: "text",
      body: "own",
    });
    expect(getMessageRow({ sql, chat: "c2", id: "a" })).toBeNull();
  });

  it("updates and deletes stored message rows", () => {
    const sql = createFreshSql();
    const original = {
      id: "a",
      chat: "c1",
      ts: 10,
      fromMe: true,
      sender: "me",
      kind: "text",
      body: "before",
    };
    insertMessages({ sql, rows: [original] });
    updateMessageRow({
      sql,
      row: { ...original, body: "after", kind: "image" },
    });
    expect(getMessageRow({ sql, chat: "c1", id: "a" })).toMatchObject({
      body: "after",
      kind: "image",
    });
    deleteMessageRow({ sql, chat: "c1", id: "a" });
    expect(getMessageRow({ sql, chat: "c1", id: "a" })).toBeNull();
  });

  it("lists chats with previews", () => {
    const sql = createFreshSql();
    insertMessages({
      sql,
      rows: [
        {
          id: "a",
          chat: "c1",
          ts: 10,
          fromMe: false,
          sender: "s",
          kind: "text",
          body: "old",
        },
        {
          id: "b",
          chat: "c2",
          ts: 30,
          fromMe: false,
          sender: "s",
          kind: "text",
          body: "new",
        },
      ],
    });
    const chats = listChats({ sql, limit: 10 });
    expect(chats.map((c) => c.id)).toEqual(["c2", "c1"]);
    expect(chats[0]?.preview).toBe("new");
  });
});

describe("event log", () => {
  it("stores payloads and pages by cursor, kind, and chat", () => {
    const sql = createFreshSql();
    insertEvents({
      sql,
      events: [
        {
          ts: 1,
          kind: "connection",
          chat: null,
          sender: null,
          summary: "open",
        },
        {
          ts: 2,
          kind: "message",
          chat: "c1",
          sender: "s",
          summary: "hi",
          payload: { id: "m1", chat: "c1" },
        },
        {
          ts: 3,
          kind: "message",
          chat: "c2",
          sender: "s",
          summary: "yo",
          payload: { id: "m2" },
        },
      ],
    });
    const all = listEventsPage({ sql, since: 0, limit: 10 });
    expect(all.events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(all.events[1]?.payload).toEqual({ id: "m1", chat: "c1" });
    expect(all.hasMore).toBe(false);
    const messages = listEventsPage({
      sql,
      since: 0,
      limit: 10,
      kinds: ["message"],
    });
    expect(
      messages.events.map((e) => (e.payload as { id: string }).id),
    ).toEqual(["m1", "m2"]);
    const c1 = listEventsPage({ sql, since: 0, limit: 10, chat: "c1" });
    expect(c1.events.map((e) => e.seq)).toEqual([2]);
    const page = listEventsPage({ sql, since: 1, limit: 1 });
    expect(page.events.map((e) => e.seq)).toEqual([2]);
    expect(page.cursor).toBe(2);
    expect(page.hasMore).toBe(true);
    expect(listLatestEvents({ sql, limit: 2 }).map((e) => e.seq)).toEqual([
      3, 2,
    ]);
  });
});

describe("outbound", () => {
  it("records outbound message ids", () => {
    const sql = createFreshSql();
    expect(isOutbound({ sql, chat: "c", id: "m" })).toBe(false);
    recordOutbound({ sql, chat: "c", id: "m" });
    expect(isOutbound({ sql, chat: "c", id: "m" })).toBe(true);
    expect(isOutbound({ sql, chat: "other", id: "m" })).toBe(false);
  });
});

describe("media", () => {
  it("queues pending media and marks it done", () => {
    const sql = createFreshSql();
    insertMedia({
      sql,
      items: [
        {
          chat: "c",
          messageId: "m1",
          kind: "image",
          fromMe: false,
          participant: null,
          mime: "image/jpeg",
          fileName: null,
          size: 10,
          mediaKey: "k",
          directPath: "/p",
          url: null,
          ts: 5,
        },
      ],
    });
    expect(
      listPendingMedia({ sql, limit: 10 }).map((m) => m.messageId),
    ).toEqual(["m1"]);
    markMediaDone({ sql, chat: "c", id: "m1", r2Key: "media/c/m1.jpg" });
    expect(getMediaCounts(sql).done).toBe(1);
    expect(listMedia({ sql, limit: 10 })[0]?.r2Key).toBe("media/c/m1.jpg");
    expect(getMediaRow({ sql, chat: "c", id: "m1" })?.r2Key).toBe(
      "media/c/m1.jpg",
    );
    expect(getMediaRow({ sql, chat: "c", id: "missing" })).toBeNull();
    expect(listPendingMedia({ sql, limit: 10 })).toEqual([]);
  });
});

describe("webhooks", () => {
  it("creates, lists, and removes webhooks without leaking secrets", () => {
    const sql = createFreshSql();
    const hook = createWebhook({
      sql,
      id: "h1",
      url: "https://example.com/hook",
      secret: "s3cret",
      kinds: ["message"],
    });
    expect(hook.kinds).toEqual(["message"]);
    expect(listWebhooks({ sql })).toEqual([hook]);
    expect(getWebhookSecret({ sql, id: "h1" })).toBe("s3cret");
    expect(removeWebhook({ sql, id: "h1" })).toBe(true);
    expect(removeWebhook({ sql, id: "h1" })).toBe(false);
  });
});
