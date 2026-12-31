import { describe, expect, it } from "bun:test";
import { createModels } from "@earendil-works/pi-ai/models";
import { MemoryStorage, createRegistry } from "@earendil-works/pi-durable";

import type { IBridgeClient } from "../src/core/client.ts";
import {
  NO_CAPABILITIES,
  type IBridgeEventRow,
  type IBridgeStatus,
  type IWebhookEventPayload,
} from "../src/core/types.ts";
import { createBridgeHarness } from "../src/agents/harness.ts";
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
    send: async () => ({ id: "out-1" }),
    edit: async () => ({ id: "edit-1" }),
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

const createMessageEvent = (
  overrides: Partial<IWebhookEventPayload> = {},
): IBridgeEventRow => {
  const payload: IWebhookEventPayload = {
    id: "m1",
    chat: "c1",
    ts: 1,
    fromMe: false,
    sender: "s1",
    kind: "text",
    body: "hello",
    sentByBridge: false,
    ...overrides,
  };
  return {
    seq: 1,
    ts: 1_000,
    kind: "message",
    chat: payload.chat,
    sender: payload.sender,
    summary: "message: hello",
    payload,
  };
};

describe("createBridgeHarness", () => {
  it("skips echoes without calling the model", async () => {
    const sent: unknown[] = [];
    const client = createFakeClient({
      send: async (args) => {
        sent.push(args);
        return { id: "s1" };
      },
    });
    const harness = await createBridgeHarness({
      storage: new MemoryStorage(),
      models: createModels(),
      registry: createRegistry(),
      client,
      includeTools: false,
    });

    const echo = createMessageEvent({ fromMe: true, sentByBridge: true });
    const nonMessage = { ...createMessageEvent(), kind: "receipt" };
    const delivered = await harness.deliver([echo, nonMessage]);

    expect(delivered).toBe(0);
    expect(sent).toHaveLength(0);
    await harness.close();
  });

  it("polls the inbox and acks delivered cursor", async () => {
    const sql = createFakeSql();
    const inbox = createBridgeInbox({ sql });
    const echo = createMessageEvent({ fromMe: true, sentByBridge: true });
    const client = createFakeClient({
      events: async () => ({ events: [echo], cursor: 7, hasMore: false }),
    });
    const harness = await createBridgeHarness({
      storage: new MemoryStorage(),
      models: createModels(),
      registry: createRegistry(),
      client,
      inbox,
      includeTools: false,
    });

    const result = await harness.poll({ limit: 5 });

    expect(result).toEqual({ delivered: 0, cursor: 7 });
    expect(inbox.cursor()).toBe(7);
    await harness.close();
  });
});
