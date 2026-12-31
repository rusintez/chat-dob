import { describe, expect, it } from "bun:test";

import type {
  IBridgeEventDraft,
  IBridgeMediaDraft,
  IBridgeMessageRow,
} from "../src/core/types.ts";
import {
  bumpMeta,
  clampEventLimit,
  clampLimit,
  countMessages,
  createWebhook,
  deleteMessageRow,
  getMediaCounts,
  getMediaKindStats,
  getMediaRecord,
  getMediaRow,
  getMessageRow,
  getMeta,
  getMetaNumber,
  getMetaNumberOrNull,
  getWebhookSecret,
  initBridgeSchema,
  insertEvents,
  insertMedia,
  insertMessages,
  isOutbound,
  listChats,
  listErroredMedia,
  listEventsPage,
  listLatestEvents,
  listLatestMessages,
  listMedia,
  listPendingMedia,
  listRecentChats,
  listWebhooks,
  markMediaDone,
  markMediaError,
  markMediaQueued,
  recordOutbound,
  removeWebhook,
  resetMediaError,
  setMeta,
  setMetaIfChanged,
  updateMediaLocation,
  updateMessageRow,
  updateWebhookDelivery,
  upsertChats,
} from "../src/core/store.ts";
import { createFakeSql } from "./fake-sql.ts";

const createFreshSql = () => {
  const sql = createFakeSql();
  initBridgeSchema(sql);
  return sql;
};

const createMessage = (
  overrides: Partial<IBridgeMessageRow> = {},
): IBridgeMessageRow => ({
  id: "m1",
  chat: "c1",
  ts: 10,
  fromMe: false,
  sender: "s1",
  kind: "text",
  body: "hello",
  ...overrides,
});

const createMediaDraft = (
  overrides: Partial<IBridgeMediaDraft> = {},
): IBridgeMediaDraft => ({
  chat: "c1",
  messageId: "m1",
  kind: "image",
  fromMe: false,
  participant: null,
  mime: "image/jpeg",
  fileName: null,
  size: 10,
  mediaKey: "key",
  directPath: null,
  url: null,
  ts: 10,
  ...overrides,
});

const createEvent = (
  overrides: Partial<IBridgeEventDraft> = {},
): IBridgeEventDraft => ({
  ts: 1,
  kind: "connection",
  chat: null,
  sender: null,
  summary: "open",
  ...overrides,
});

describe("store meta coverage", () => {
  it("clamps limits and falls back on non-finite input", () => {
    expect(clampLimit(0)).toBe(1);
    expect(clampLimit(-5)).toBe(1);
    expect(clampLimit(2.9)).toBe(2);
    expect(clampLimit(500)).toBe(200);
    expect(clampLimit(Number.NaN)).toBe(50);
    expect(clampLimit(Number.POSITIVE_INFINITY)).toBe(50);
    expect(clampEventLimit(0)).toBe(1);
    expect(clampEventLimit(2.9)).toBe(2);
    expect(clampEventLimit(5000)).toBe(1000);
    expect(clampEventLimit(Number.NaN)).toBe(200);
  });

  it("writes meta only when the value changes", () => {
    const sql = createFreshSql();
    expect(setMetaIfChanged({ sql, key: "k", value: "one" })).toBe(true);
    expect(setMetaIfChanged({ sql, key: "k", value: "one" })).toBe(false);
    expect(setMetaIfChanged({ sql, key: "k", value: "two" })).toBe(true);
    expect(getMeta({ sql, key: "k" })).toBe("two");
  });

  it("parses nullable meta numbers and ignores junk", () => {
    const sql = createFreshSql();
    expect(getMetaNumberOrNull({ sql, key: "missing" })).toBeNull();
    setMeta({ sql, key: "empty", value: "" });
    expect(getMetaNumberOrNull({ sql, key: "empty" })).toBeNull();
    setMeta({ sql, key: "bad", value: "abc" });
    expect(getMetaNumberOrNull({ sql, key: "bad" })).toBeNull();
    expect(getMetaNumber({ sql, key: "bad" })).toBe(0);
    setMeta({ sql, key: "good", value: "42" });
    expect(getMetaNumberOrNull({ sql, key: "good" })).toBe(42);
  });

  it("bumps meta by one by default", () => {
    const sql = createFreshSql();
    expect(bumpMeta({ sql, key: "counter" })).toBe(1);
    expect(bumpMeta({ sql, key: "counter" })).toBe(2);
    expect(bumpMeta({ sql, key: "counter", by: 5 })).toBe(7);
  });
});

describe("store messages coverage", () => {
  it("counts and deletes stored messages", () => {
    const sql = createFreshSql();
    expect(countMessages(sql)).toBe(0);
    insertMessages({
      sql,
      rows: [createMessage(), createMessage({ id: "m2", chat: "c2" })],
    });
    expect(countMessages(sql)).toBe(2);
    deleteMessageRow({ sql, chat: "c1", id: "m1" });
    expect(countMessages(sql)).toBe(1);
    expect(getMessageRow({ sql, chat: "c1", id: "m1" })).toBeNull();
  });

  it("returns an empty list and clamps message limits", () => {
    const sql = createFreshSql();
    expect(listLatestMessages({ sql, limit: 10 })).toEqual([]);
    insertMessages({
      sql,
      rows: [
        createMessage({ id: "a", ts: 10 }),
        createMessage({ id: "b", ts: 10 }),
        createMessage({ id: "c", ts: 20 }),
      ],
    });
    expect(listLatestMessages({ sql, limit: 10 }).map((r) => r.id)).toEqual([
      "c",
      "b",
      "a",
    ]);
    expect(listLatestMessages({ sql, limit: 0 }).map((r) => r.id)).toEqual([
      "c",
    ]);
    expect(listLatestMessages({ sql, limit: 999 })).toHaveLength(3);
    expect(listLatestMessages({ sql, limit: 10, chat: "missing" })).toEqual([]);
    expect(listLatestMessages({ sql, limit: 10, chat: null })).toHaveLength(3);
  });

  it("updates message rows and ignores unknown rows", () => {
    const sql = createFreshSql();
    insertMessages({ sql, rows: [createMessage({ body: "before" })] });
    updateMessageRow({ sql, row: createMessage({ body: "after" }) });
    expect(getMessageRow({ sql, chat: "c1", id: "m1" })?.body).toBe("after");
    updateMessageRow({
      sql,
      row: createMessage({ id: "ghost", body: "ignored" }),
    });
    expect(getMessageRow({ sql, chat: "c1", id: "ghost" })).toBeNull();
  });
});

describe("store chats coverage", () => {
  it("upserts named chats and ignores unnamed ones", () => {
    const sql = createFreshSql();
    upsertChats({
      sql,
      chats: [
        { id: "c1", name: "Alice" },
        { id: "c2", name: null },
        { id: "c3", name: "" },
      ],
    });
    insertMessages({ sql, rows: [createMessage({ chat: "c1" })] });
    expect(listChats({ sql, limit: 10 })).toEqual([
      {
        id: "c1",
        name: "Alice",
        lastTs: 10,
        messages: 1,
        preview: "hello",
      },
    ]);
    upsertChats({ sql, chats: [{ id: "c1", name: "Alice B" }] });
    expect(listChats({ sql, limit: 10 })[0]?.name).toBe("Alice B");
  });

  it("lists recent chats newest first and clamps limits", () => {
    const sql = createFreshSql();
    expect(listChats({ sql, limit: 10 })).toEqual([]);
    expect(listRecentChats({ sql, limit: 10 })).toEqual([]);
    insertMessages({
      sql,
      rows: [
        createMessage({ id: "a", chat: "c1", ts: 10 }),
        createMessage({ id: "b", chat: "c2", ts: 30 }),
        createMessage({ id: "c", chat: "c3", ts: 20 }),
      ],
    });
    expect(listRecentChats({ sql, limit: 10 })).toEqual(["c2", "c3", "c1"]);
    expect(listRecentChats({ sql, limit: 0 })).toEqual(["c2"]);
    expect(listChats({ sql, limit: 0 })).toHaveLength(1);
    expect(listChats({ sql, limit: 10 }).map((c) => c.id)).toEqual([
      "c2",
      "c3",
      "c1",
    ]);
  });
});

describe("store events coverage", () => {
  it("returns an empty page with the requested cursor", () => {
    const sql = createFreshSql();
    expect(listLatestEvents({ sql, limit: 10 })).toEqual([]);
    expect(listEventsPage({ sql, since: 7, limit: 10 })).toEqual({
      events: [],
      cursor: 7,
      hasMore: false,
    });
  });

  it("filters kinds, skips blank kinds, and sets the cursor", () => {
    const sql = createFreshSql();
    insertEvents({
      sql,
      events: [
        createEvent({ ts: 1, kind: "message", chat: "c1", summary: "one" }),
        createEvent({ ts: 2, kind: "reaction", chat: "c1", summary: "two" }),
        createEvent({ ts: 3, kind: "connection", summary: "three" }),
      ],
    });
    const blank = listEventsPage({
      sql,
      since: 0,
      limit: 10,
      kinds: ["", "message"],
      chat: "c1",
    });
    expect(blank.events.map((e) => e.kind)).toEqual(["message"]);
    const noKinds = listEventsPage({ sql, since: 0, limit: 10, kinds: [] });
    expect(noKinds.events).toHaveLength(3);
    const allBlank = listEventsPage({
      sql,
      since: 0,
      limit: 10,
      kinds: [""],
    });
    expect(allBlank.events).toHaveLength(3);
    const paged = listEventsPage({ sql, since: 0, limit: 2 });
    expect(paged.hasMore).toBe(true);
    expect(paged.cursor).toBe(2);
    expect(paged.events.map((e) => e.seq)).toEqual([1, 2]);
    const lastPage = listEventsPage({ sql, since: 2, limit: 2 });
    expect(lastPage.hasMore).toBe(false);
    expect(lastPage.cursor).toBe(3);
  });

  it("treats a malformed payload as null", () => {
    const sql = createFreshSql();
    sql
      .exec(
        "INSERT INTO events (ts, kind, chat, sender, summary, payload) VALUES (?, ?, ?, ?, ?, ?)",
        1,
        "message",
        "c1",
        null,
        "bad",
        "{not json",
      )
      .toArray();
    expect(listLatestEvents({ sql, limit: 5 })[0]?.payload).toBeNull();
    expect(listLatestEvents({ sql, limit: Number.NaN })).toHaveLength(1);
  });
});

describe("store media coverage", () => {
  it("dedupes media inserts and lists pending media", () => {
    const sql = createFreshSql();
    expect(listPendingMedia({ sql, limit: 10 })).toEqual([]);
    const draft = createMediaDraft({ messageId: "m1", ts: 10 });
    expect(insertMedia({ sql, items: [draft] })).toBe(1);
    expect(insertMedia({ sql, items: [draft] })).toBe(0);
    insertMedia({
      sql,
      items: [createMediaDraft({ messageId: "m2", ts: 30 })],
    });
    expect(
      listPendingMedia({ sql, limit: 10 }).map((m) => m.messageId),
    ).toEqual(["m2", "m1"]);
    expect(listPendingMedia({ sql, limit: 0 }).map((m) => m.messageId)).toEqual(
      ["m2"],
    );
  });

  it("moves media through queued, error, reset, and done states", () => {
    const sql = createFreshSql();
    insertMedia({ sql, items: [createMediaDraft({ messageId: "m1" })] });
    markMediaQueued({ sql, chat: "c1", id: "m1", workflowId: "wf1" });
    let row = getMediaRow({ sql, chat: "c1", id: "m1" });
    expect(row?.status).toBe("running");
    expect(row?.workflowId).toBe("wf1");
    markMediaQueued({ sql, chat: "c1", id: "m1", workflowId: "wf2" });
    expect(getMediaRow({ sql, chat: "c1", id: "m1" })?.workflowId).toBe("wf1");
    markMediaError({ sql, chat: "c1", id: "m1", error: "x".repeat(600) });
    row = getMediaRow({ sql, chat: "c1", id: "m1" });
    expect(row?.status).toBe("error");
    expect(row?.error).toHaveLength(500);
    expect(listErroredMedia({ sql, limit: 10 })).toEqual([
      { chat: "c1", messageId: "m1", workflowId: "wf1" },
    ]);
    resetMediaError({ sql, chat: "c1", id: "m1" });
    row = getMediaRow({ sql, chat: "c1", id: "m1" });
    expect(row?.status).toBe("pending");
    expect(row?.workflowId).toBeNull();
    expect(row?.error).toBeNull();
    markMediaDone({ sql, chat: "c1", id: "m1", r2Key: "r2/m1" });
    expect(getMediaRow({ sql, chat: "c1", id: "m1" })?.r2Key).toBe("r2/m1");
    expect(listErroredMedia({ sql, limit: 10 })).toEqual([]);
    expect(listPendingMedia({ sql, limit: 10 })).toEqual([]);
  });

  it("updates media location and reads stored records", () => {
    const sql = createFreshSql();
    expect(getMediaRecord({ sql, chat: "c1", id: "m1" })).toBeNull();
    insertMedia({
      sql,
      items: [
        createMediaDraft({
          fromMe: true,
          participant: "p1",
          fileName: "pic.jpg",
          size: 99,
          mediaKey: "mk",
          directPath: "/old",
          url: "https://old",
        }),
      ],
    });
    updateMediaLocation({
      sql,
      chat: "c1",
      id: "m1",
      directPath: "/new",
      url: "https://new",
    });
    expect(getMediaRecord({ sql, chat: "c1", id: "m1" })).toEqual({
      chat: "c1",
      messageId: "m1",
      kind: "image",
      fromMe: true,
      participant: "p1",
      mime: "image/jpeg",
      fileName: "pic.jpg",
      mediaKey: "mk",
      directPath: "/new",
      url: "https://new",
      size: 99,
    });
  });

  it("counts media by status and kind, and filters by chat", () => {
    const sql = createFreshSql();
    expect(getMediaCounts(sql)).toEqual({
      pending: 0,
      running: 0,
      done: 0,
      error: 0,
    });
    expect(getMediaKindStats(sql)).toEqual([]);
    insertMedia({
      sql,
      items: [
        createMediaDraft({ messageId: "m1", kind: "image", ts: 10 }),
        createMediaDraft({ messageId: "m2", kind: "image", ts: 20 }),
        createMediaDraft({
          messageId: "m3",
          kind: "video",
          chat: "c2",
          ts: 30,
        }),
        createMediaDraft({ messageId: "m4", kind: "video", ts: 40 }),
      ],
    });
    markMediaQueued({ sql, chat: "c1", id: "m1", workflowId: "wf" });
    markMediaDone({ sql, chat: "c1", id: "m2", r2Key: "k" });
    markMediaError({ sql, chat: "c1", id: "m4", error: "boom" });
    expect(getMediaCounts(sql)).toEqual({
      pending: 1,
      running: 1,
      done: 1,
      error: 1,
    });
    expect(getMediaKindStats(sql)).toEqual([
      { kind: "image", status: "done", n: 1 },
      { kind: "image", status: "running", n: 1 },
      { kind: "video", status: "error", n: 1 },
      { kind: "video", status: "pending", n: 1 },
    ]);
    expect(
      listMedia({ sql, limit: 10, chat: "c2" }).map((m) => m.messageId),
    ).toEqual(["m3"]);
    expect(listMedia({ sql, limit: 10 })).toHaveLength(4);
    expect(listMedia({ sql, limit: 10, chat: null })).toHaveLength(4);
    expect(listMedia({ sql, limit: 0 })).toHaveLength(1);
    expect(getMediaRow({ sql, chat: "missing", id: "x" })).toBeNull();
  });
});

describe("store outbound coverage", () => {
  it("records and checks outbound message ids", () => {
    const sql = createFreshSql();
    expect(isOutbound({ sql, chat: "c1", id: "m1" })).toBe(false);
    recordOutbound({ sql, chat: "c1", id: "m1" });
    expect(isOutbound({ sql, chat: "c1", id: "m1" })).toBe(true);
    expect(isOutbound({ sql, chat: "c1", id: "m2" })).toBe(false);
  });
});

describe("store webhooks coverage", () => {
  it("creates webhooks and reads the secret by id", () => {
    const sql = createFreshSql();
    expect(listWebhooks({ sql })).toEqual([]);
    expect(getWebhookSecret({ sql, id: "missing" })).toBeNull();
    const hook = createWebhook({
      sql,
      id: "h1",
      url: "https://example.com/a",
      secret: "sec",
      kinds: [],
    });
    expect(hook.kinds).toEqual([]);
    expect(listWebhooks({ sql })).toEqual([hook]);
    expect(getWebhookSecret({ sql, id: "h1" })).toBe("sec");
  });

  it("parses stored kinds defensively and orders by creation", () => {
    const sql = createFreshSql();
    const insertHook = (id: string, kinds: string, createdAt: number) => {
      sql
        .exec(
          "INSERT INTO webhooks (id, url, secret, kinds, created_at) VALUES (?, ?, ?, ?, ?)",
          id,
          `https://example.com/${id}`,
          "sec",
          kinds,
          createdAt,
        )
        .toArray();
    };
    insertHook("h2", "not json", 2);
    insertHook("h3", '{"x":1}', 3);
    insertHook("h1", '[1,"message",null]', 1);
    const hooks = listWebhooks({ sql });
    expect(hooks.map((h) => h.id)).toEqual(["h1", "h2", "h3"]);
    expect(hooks.map((h) => h.kinds)).toEqual([["message"], [], []]);
  });

  it("updates delivery state and removes webhooks", () => {
    const sql = createFreshSql();
    createWebhook({
      sql,
      id: "h1",
      url: "https://example.com/a",
      secret: "sec",
      kinds: ["message"],
    });
    updateWebhookDelivery({
      sql,
      id: "h1",
      delivery: {
        cursor: 5,
        attempts: 2,
        nextAttemptAt: 1000,
        lastAttemptAt: 900,
        lastError: "e".repeat(600),
      },
    });
    let updated = listWebhooks({ sql })[0];
    expect(updated?.cursor).toBe(5);
    expect(updated?.attempts).toBe(2);
    expect(updated?.nextAttemptAt).toBe(1000);
    expect(updated?.lastAttemptAt).toBe(900);
    expect(updated?.lastError).toHaveLength(500);
    updateWebhookDelivery({
      sql,
      id: "h1",
      delivery: {
        cursor: 6,
        attempts: 0,
        nextAttemptAt: null,
        lastAttemptAt: 1100,
        lastError: null,
      },
    });
    updated = listWebhooks({ sql })[0];
    expect(updated?.cursor).toBe(6);
    expect(updated?.lastError).toBeNull();
    expect(removeWebhook({ sql, id: "h1" })).toBe(true);
    expect(removeWebhook({ sql, id: "h1" })).toBe(false);
    expect(listWebhooks({ sql })).toEqual([]);
  });
});
