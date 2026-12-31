import { describe, expect, it } from "bun:test";

import type { IBridgeClient } from "../src/core/client.ts";
import { NO_CAPABILITIES, type IBridgeStatus } from "../src/core/types.ts";
import { createBridgeInbox } from "../src/agents/inbox.ts";
import { createFakeSql } from "./fake-sql.ts";

const STATUS: IBridgeStatus = {
  driver: "wa",
  running: true,
  phase: "open",
  healthy: true,
  paired: true,
  qr: null,
  alarmAt: null,
  boots: 1,
  opens: 1,
  disconnects: 0,
  lastCloseCode: null,
  sockets: 1,
  alarms: 0,
  messages: 0,
  lastOpenAt: null,
  lastMessageAt: null,
  lastFrameAt: null,
  connectedAt: null,
  historyProgress: null,
  lastError: null,
  media: { pending: 0, running: 0, done: 0, error: 0 },
  capabilities: NO_CAPABILITIES,
  events: [],
};

const createFakeClient = (
  overrides: Partial<IBridgeClient> = {},
): IBridgeClient => {
  return {
    status: async () => STATUS,
    start: async () => STATUS,
    stop: async () => STATUS,
    logout: async () => STATUS,
    messages: async () => [],
    chats: async () => [],
    events: async () => ({ events: [], cursor: 0, hasMore: false }),
    eventLog: async () => [],
    send: async () => ({ id: null }),
    edit: async () => ({ id: null }),
    deleteMessage: async () => ({ ok: true }),
    react: async () => ({ ok: true }),
    markRead: async () => ({ ok: true }),
    typing: async () => ({ ok: true }),
    media: async () => [],
    mediaStats: async () => [],
    mediaFile: async () => new Response(""),
    listWebhooks: async () => [],
    subscribe: async () => ({
      id: "w1",
      url: "https://example.test/hook",
      kinds: [],
      cursor: 0,
      attempts: 0,
      nextAttemptAt: null,
      lastAttemptAt: null,
      lastError: null,
      createdAt: 0,
    }),
    unsubscribe: async () => ({ ok: true }),
    ...overrides,
  };
};

describe("createBridgeInbox", () => {
  it("polls from the persisted cursor and advances only on ack", async () => {
    const sql = createFakeSql();
    const inbox = createBridgeInbox({ sql });
    expect(inbox.cursor()).toBe(0);

    const calls: unknown[] = [];
    const client = createFakeClient({
      events: async (args) => {
        calls.push(args);
        return {
          events: [
            {
              seq: 3,
              ts: 10,
              kind: "message",
              chat: "c1",
              sender: "s1",
              summary: "message: hi",
              payload: null,
            },
          ],
          cursor: 3,
          hasMore: false,
        };
      },
    });

    const first = await inbox.poll({ client, limit: 10 });
    expect(calls[0]).toEqual({ since: 0, kinds: ["message"], limit: 10 });
    expect(first.cursor).toBe(3);
    expect(inbox.cursor()).toBe(0);

    inbox.ack(first.cursor);
    expect(inbox.cursor()).toBe(3);

    await inbox.poll({ client });
    expect(calls[1]).toEqual({ since: 3, kinds: ["message"] });
  });

  it("resets the cursor", async () => {
    const sql = createFakeSql();
    const inbox = createBridgeInbox({ sql });
    inbox.ack(42);
    expect(inbox.cursor()).toBe(42);
    inbox.reset();
    expect(inbox.cursor()).toBe(0);
  });
});
