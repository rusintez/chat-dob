import { describe, expect, it } from "bun:test";

import {
  initBridgeSchema,
  insertMessages,
  recordOutbound,
} from "../src/core/store.ts";
import { isOwnTarget } from "../src/whatsapp/outbound-target.ts";
import { createFakeSql } from "./fake-sql.ts";

describe("isOwnTarget", () => {
  it("prefers the stored message row over the outbound table", () => {
    const sql = createFakeSql();
    initBridgeSchema(sql);
    insertMessages({
      sql,
      rows: [
        {
          id: "inbound",
          chat: "c",
          ts: 1,
          fromMe: false,
          sender: "them",
          kind: "text",
          body: "hi",
        },
        {
          id: "own",
          chat: "c",
          ts: 2,
          fromMe: true,
          sender: "me",
          kind: "text",
          body: "mine",
        },
      ],
    });
    expect(isOwnTarget({ sql, chat: "c", id: "inbound" })).toBe(false);
    expect(isOwnTarget({ sql, chat: "c", id: "own" })).toBe(true);
  });

  it("falls back to outbound ids for messages not stored yet", () => {
    const sql = createFakeSql();
    initBridgeSchema(sql);
    recordOutbound({ sql, chat: "c", id: "sent" });
    expect(isOwnTarget({ sql, chat: "c", id: "sent" })).toBe(true);
    expect(isOwnTarget({ sql, chat: "c", id: "unknown" })).toBe(false);
  });
});
