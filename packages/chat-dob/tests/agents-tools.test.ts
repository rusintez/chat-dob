import { describe, expect, it } from "bun:test";

import type { ToolRegistration } from "@earendil-works/pi-durable";

import {
  createBridgeExtension,
  createBridgeTools,
} from "../src/agents/tools.ts";
import type { IBridgeClient } from "../src/core/client.ts";
import {
  NO_CAPABILITIES,
  type IBridgeChatRow,
  type IBridgeMessageRow,
  type IBridgeStatus,
} from "../src/core/types.ts";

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

const createFakeClient = (overrides: Partial<IBridgeClient> = {}) => {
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

const findTool = (tools: readonly ToolRegistration[], name: string) => {
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`missing tool: ${name}`);
  return tool;
};

// Bridge tools ignore `api` and `context`, so invoke execute with args only.
const runTool = async (
  tools: readonly ToolRegistration[],
  name: string,
  args: unknown,
): Promise<unknown> => {
  const tool = findTool(tools, name);
  return await Reflect.apply(tool.execute, tool, [args]);
};

const CHATS: IBridgeChatRow[] = [
  {
    id: "c1",
    name: "Alice",
    lastTs: 1,
    messages: 3,
    preview: "hi",
  },
  {
    id: "c2",
    name: null,
    lastTs: 2,
    messages: 1,
    preview: "",
  },
];

const MESSAGE_ROWS: IBridgeMessageRow[] = [
  {
    id: "m1",
    chat: "c1",
    ts: 1,
    fromMe: false,
    sender: "s1",
    kind: "text",
    body: "Hello world",
  },
  {
    id: "m2",
    chat: "c2",
    ts: 2,
    fromMe: false,
    sender: "HelloBot",
    kind: "text",
    body: "unrelated",
  },
  {
    id: "m3",
    chat: "c3",
    ts: 3,
    fromMe: false,
    sender: null,
    kind: "text",
    body: "nothing",
  },
];

describe("createBridgeTools", () => {
  it("exposes the three bridge tools through an extension", () => {
    const tools = createBridgeTools({ client: createFakeClient() });
    expect(tools.map((tool) => tool.name)).toEqual([
      "send_message",
      "list_chats",
      "search_messages",
    ]);

    const extension = createBridgeExtension({ client: createFakeClient() });
    expect(extension.name).toBe("chat-dob-bridge");
    expect(extension.tools?.map((tool) => tool.name)).toEqual([
      "send_message",
      "list_chats",
      "search_messages",
    ]);
  });

  it("sends a message and reports the destination", async () => {
    const sent: unknown[] = [];
    const tools = createBridgeTools({
      client: createFakeClient({
        send: async (args) => {
          sent.push(args);
          return { id: "out-1" };
        },
      }),
    });

    const result = await runTool(tools, "send_message", {
      to: "c1",
      text: "hello",
    });

    expect(result).toEqual({
      output: [{ type: "text", text: "sent message to c1" }],
    });
    expect(sent).toEqual([{ to: "c1", text: "hello" }]);
  });

  it("rejects invalid send_message arguments", async () => {
    const tools = createBridgeTools({ client: createFakeClient() });

    await expect(runTool(tools, "send_message", null)).rejects.toThrow(
      "tool arguments must be an object",
    );
    await expect(runTool(tools, "send_message", "bad")).rejects.toThrow(
      "tool arguments must be an object",
    );
    await expect(runTool(tools, "send_message", {})).rejects.toThrow(
      "missing string argument: to",
    );
    await expect(runTool(tools, "send_message", { to: "c1" })).rejects.toThrow(
      "missing string argument: text",
    );
    await expect(
      runTool(tools, "send_message", { to: "", text: "hello" }),
    ).rejects.toThrow("missing string argument: to");
    await expect(
      runTool(tools, "send_message", { to: "c1", text: "" }),
    ).rejects.toThrow("missing string argument: text");
    await expect(
      runTool(tools, "send_message", { to: 5, text: "hello" }),
    ).rejects.toThrow("missing string argument: to");
  });

  it("lists chats and clamps limits", async () => {
    const limits: (number | undefined)[] = [];
    const tools = createBridgeTools({
      client: createFakeClient({
        chats: async (limit) => {
          limits.push(limit);
          return CHATS;
        },
      }),
    });

    const result = await runTool(tools, "list_chats", {});
    expect(result).toEqual({
      output: [
        {
          type: "text",
          text: "c1: Alice (3 messages)\nc2: (unnamed) (1 messages)",
        },
      ],
    });

    await runTool(tools, "list_chats", { limit: 7.9 });
    await runTool(tools, "list_chats", { limit: 0 });
    await runTool(tools, "list_chats", { limit: 500 });
    await runTool(tools, "list_chats", { limit: "5" });
    await runTool(tools, "list_chats", { limit: Number.POSITIVE_INFINITY });
    await runTool(tools, "list_chats", "bad");
    await runTool(tools, "list_chats", { limit: Number.NaN });

    expect(limits).toEqual([20, 7, 1, 100, 20, 20, 20, 20]);
  });

  it("reports empty chat lists", async () => {
    const tools = createBridgeTools({
      client: createFakeClient({ chats: async () => [] }),
    });

    expect(await runTool(tools, "list_chats", {})).toEqual({
      output: [{ type: "text", text: "no chats" }],
    });
  });

  it("searches messages by body and sender", async () => {
    const calls: unknown[] = [];
    const tools = createBridgeTools({
      client: createFakeClient({
        messages: async (args) => {
          calls.push(args);
          return MESSAGE_ROWS;
        },
      }),
    });

    const result = await runTool(tools, "search_messages", {
      query: "HELLO",
    });
    expect(result).toEqual({
      output: [
        { type: "text", text: "[c1#m1] Hello world\n[c2#m2] unrelated" },
      ],
    });

    await runTool(tools, "search_messages", {
      query: "HELLO",
      chat: "c1",
      limit: 3,
    });
    await runTool(tools, "search_messages", {
      query: "Hello",
      chat: "",
    });

    expect(calls).toEqual([
      { limit: 50 },
      { limit: 3, chat: "c1" },
      { limit: 50 },
    ]);
  });

  it("reports no matching messages", async () => {
    const tools = createBridgeTools({
      client: createFakeClient({ messages: async () => MESSAGE_ROWS }),
    });

    expect(await runTool(tools, "search_messages", { query: "zzz" })).toEqual({
      output: [{ type: "text", text: "no matching messages" }],
    });
  });

  it("rejects invalid search_messages arguments", async () => {
    const tools = createBridgeTools({ client: createFakeClient() });

    await expect(runTool(tools, "search_messages", null)).rejects.toThrow(
      "tool arguments must be an object",
    );
    await expect(runTool(tools, "search_messages", {})).rejects.toThrow(
      "missing string argument: query",
    );
    await expect(
      runTool(tools, "search_messages", { query: "" }),
    ).rejects.toThrow("missing string argument: query");
    await expect(
      runTool(tools, "search_messages", { query: 5 }),
    ).rejects.toThrow("missing string argument: query");
  });
});
