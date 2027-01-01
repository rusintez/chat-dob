import { describe, expect, it } from "bun:test";

import type {
  IBridgeMediaDraft,
  IBridgeMessageRow,
} from "../src/core/types.ts";
import {
  exportMediaGroups,
  exportMessageGroups,
  initBridgeSchema,
  insertMedia,
  insertMessages,
  mediaConversionStats,
  setMediaConversion,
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
  ts: 1_704_067_200,
  fromMe: false,
  sender: "s1",
  kind: "text",
  body: "hello",
  ...overrides,
});

const createMedia = (
  overrides: Partial<IBridgeMediaDraft> = {},
): IBridgeMediaDraft => ({
  chat: "c1",
  messageId: "m1",
  kind: "image",
  fromMe: false,
  participant: null,
  mime: "image/png",
  fileName: "a.png",
  size: 10,
  mediaKey: "key",
  directPath: null,
  url: null,
  ts: 1_704_067_200,
  ...overrides,
});

const getColumns = (sql: ReturnType<typeof createFreshSql>) => {
  return sql
    .exec<{ name: string }>("PRAGMA table_info(media)")
    .toArray()
    .map((row) => row.name);
};

describe("store conversion columns", () => {
  it("migrates existing media tables with conversion columns", () => {
    const sql = createFakeSql();
    sql.exec(
      `CREATE TABLE media (
        chat TEXT NOT NULL,
        id TEXT NOT NULL,
        kind TEXT NOT NULL,
        from_me INTEGER NOT NULL DEFAULT 0,
        participant TEXT,
        mime TEXT,
        filename TEXT,
        media_key TEXT NOT NULL DEFAULT '',
        direct_path TEXT,
        url TEXT,
        size INTEGER,
        status TEXT NOT NULL DEFAULT 'pending',
        workflow_id TEXT,
        r2_key TEXT,
        error TEXT,
        ts INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (chat, id)
      )`,
    );
    expect(getColumns(sql)).not.toContain("conversion_status");
    initBridgeSchema(sql);
    expect(getColumns(sql)).toEqual(
      expect.arrayContaining([
        "conversion_status",
        "conversion_tokens",
        "conversion_error",
        "conversion_model",
      ]),
    );
  });

  it("stores conversion results and aggregates stats", () => {
    const sql = createFreshSql();
    insertMedia({
      sql,
      items: [
        createMedia({ messageId: "m1" }),
        createMedia({ messageId: "m2" }),
        createMedia({ messageId: "m3" }),
      ],
    });
    expect(mediaConversionStats(sql)).toEqual([
      { status: "none", n: 3, tokens: 0 },
    ]);
    setMediaConversion({
      sql,
      chat: "c1",
      id: "m1",
      status: "done",
      tokens: 12,
      error: null,
      model: "toMarkdown",
    });
    setMediaConversion({
      sql,
      chat: "c1",
      id: "m2",
      status: "done",
      tokens: 8,
      error: null,
      model: "text",
    });
    setMediaConversion({
      sql,
      chat: "c1",
      id: "m3",
      status: "error",
      tokens: null,
      error: "x".repeat(600),
      model: "toMarkdown",
    });
    expect(mediaConversionStats(sql)).toEqual([
      { status: "done", n: 2, tokens: 20 },
      { status: "error", n: 1, tokens: 0 },
    ]);
    const stored = sql
      .exec<{ conversion_error: string }>(
        "SELECT conversion_error FROM media WHERE id = 'm3'",
      )
      .toArray()[0];
    expect(stored?.conversion_error).toHaveLength(500);
    setMediaConversion({
      sql,
      chat: "c1",
      id: "missing",
      status: "skipped",
      tokens: null,
      error: "video",
      model: "none",
    });
    expect(mediaConversionStats(sql)).toHaveLength(2);
  });
});

describe("store corpus message groups", () => {
  it("groups messages by chat and UTC month with cursor paging", () => {
    const sql = createFreshSql();
    upsertChats({
      sql,
      chats: [
        { id: "c1", name: "Chat One" },
        { id: "c2", name: null },
      ],
    });
    insertMessages({
      sql,
      rows: [
        createMessage({
          id: "m2",
          chat: "c1",
          ts: 1_704_153_600,
          body: "second",
          fromMe: true,
        }),
        createMessage({ id: "m1", chat: "c1", body: "first" }),
        createMessage({
          id: "m3",
          chat: "c1",
          ts: 1_706_745_600,
          body: "february",
        }),
        createMessage({
          id: "m4",
          chat: "c2",
          ts: 1_704_067_200,
          sender: null,
          body: "other chat",
        }),
      ],
    });
    const first = exportMessageGroups({ sql, cursor: null, limit: 1 });
    expect(first.done).toBe(false);
    expect(first.cursor).toEqual({ chat: "c1", month: "2024-01" });
    expect(first.groups).toEqual([
      {
        chat: "c1",
        chatName: "Chat One",
        month: "2024-01",
        rows: [
          {
            id: "m1",
            chat: "c1",
            ts: 1_704_067_200,
            fromMe: false,
            sender: "s1",
            kind: "text",
            body: "first",
            chatName: "Chat One",
          },
          {
            id: "m2",
            chat: "c1",
            ts: 1_704_153_600,
            fromMe: true,
            sender: "s1",
            kind: "text",
            body: "second",
            chatName: "Chat One",
          },
        ],
      },
    ]);
    const second = exportMessageGroups({
      sql,
      cursor: first.cursor,
      limit: 10,
    });
    expect(second.done).toBe(true);
    expect(second.groups.map((group) => group.month)).toEqual([
      "2024-02",
      "2024-01",
    ]);
    expect(second.groups[1]?.chat).toBe("c2");
    expect(second.groups[1]?.chatName).toBeNull();
    expect(second.groups[1]?.rows[0]?.sender).toBeNull();
    const capped = exportMessageGroups({ sql, cursor: null, limit: 100 });
    expect(capped.groups).toHaveLength(3);
    const empty = exportMessageGroups({ sql, cursor: null, limit: 10 });
    expect(empty.done).toBe(true);
    expect(
      exportMessageGroups({ sql: createFreshSql(), cursor: null, limit: 10 }),
    ).toEqual({
      groups: [],
      cursor: null,
      done: true,
    });
  });
});

describe("store corpus media groups", () => {
  it("exports stored attachments and any convertible rows for telegram", () => {
    const sql = createFreshSql();
    upsertChats({ sql, chats: [{ id: "c1", name: "Chat One" }] });
    insertMessages({
      sql,
      rows: [createMessage({ id: "m1", body: "caption" })],
    });
    insertMedia({
      sql,
      items: [
        createMedia({ messageId: "m1" }),
        createMedia({ messageId: "m2", kind: "video", ts: 1_704_153_600 }),
        createMedia({ messageId: "m3", kind: "poll", ts: 1_704_153_600 }),
        createMedia({ messageId: "m4", kind: "other", ts: 1_704_153_600 }),
        createMedia({
          messageId: "m5",
          kind: "document",
          ts: 1_706_745_600,
          chat: "c2",
        }),
      ],
    });
    sql
      .exec(
        "UPDATE media SET status = 'done', r2_key = 'media/alpha/c1/m1.png' WHERE id = 'm1'",
      )
      .toArray();
    const stored = exportMediaGroups({ sql, cursor: null, limit: 10 });
    expect(stored.done).toBe(true);
    expect(stored.groups).toHaveLength(1);
    expect(stored.groups[0]).toMatchObject({
      chat: "c1",
      chatName: "Chat One",
      month: "2024-01",
    });
    expect(stored.groups[0]?.rows).toEqual([
      {
        chat: "c1",
        chatName: "Chat One",
        messageId: "m1",
        kind: "image",
        mime: "image/png",
        fileName: "a.png",
        size: 10,
        r2Key: "media/alpha/c1/m1.png",
        ts: 1_704_067_200,
        fromMe: false,
        participant: null,
        body: "caption",
      },
    ]);
    const any = exportMediaGroups({
      sql,
      cursor: null,
      limit: 10,
      storedOnly: false,
    });
    expect(any.groups).toHaveLength(2);
    expect(any.groups[0]?.rows.map((row) => row.messageId)).toEqual([
      "m1",
      "m2",
    ]);
    expect(any.groups[1]?.rows.map((row) => row.messageId)).toEqual(["m5"]);
    const first = exportMediaGroups({ sql, cursor: null, limit: 1 });
    expect(first.cursor).toEqual({ chat: "c1", month: "2024-01" });
    expect(
      exportMediaGroups({ sql: createFreshSql(), cursor: null, limit: 10 }),
    ).toEqual({ groups: [], cursor: null, done: true });
  });
});
