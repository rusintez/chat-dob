import { describe, expect, it } from "bun:test";
import {
  parseMarkdown,
  type AdapterPostableMessage,
  type ChatInstance,
  type EmojiValue,
  type Message,
} from "chat";

import type { IBridgeClient } from "../src/core/client.ts";
import { BridgeUnsupportedError } from "../src/core/errors.ts";
import { signWebhook } from "../src/core/hmac.ts";
import {
  NO_CAPABILITIES,
  type IBridgeCapabilities,
  type IBridgeEventRow,
  type IBridgeMessageRow,
  type IBridgeStatus,
  type IWebhookEventPayload,
} from "../src/core/types.ts";
import { BridgeValidationError } from "../src/chat-sdk/errors.ts";
import { createBridgeChatAdapter } from "../src/chat-sdk/adapter.ts";

const ALL_CAPABILITIES: IBridgeCapabilities = {
  edit: true,
  delete: true,
  react: true,
  read: true,
  typing: true,
  media: true,
  history: true,
};

const createStatus = (capabilities: IBridgeCapabilities): IBridgeStatus => {
  return {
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
    messages: 1,
    lastOpenAt: 1,
    lastMessageAt: 2,
    lastFrameAt: 3,
    connectedAt: 1,
    historyProgress: null,
    lastError: null,
    media: { pending: 0, running: 0, done: 0, error: 0 },
    capabilities,
    events: [],
  };
};

const createFakeClient = (
  overrides: Partial<IBridgeClient> = {},
): IBridgeClient => {
  const status = createStatus(ALL_CAPABILITIES);
  return {
    status: async () => status,
    start: async () => status,
    stop: async () => status,
    logout: async () => status,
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
    mediaFile: async () => new Response(new Uint8Array([1, 2, 3])),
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

type IProcessedMessage = {
  readonly threadId: string;
  readonly message: Message;
  readonly options: unknown;
};

const createFakeChat = () => {
  const processed: IProcessedMessage[] = [];
  const chat = {
    processMessage: async (
      _adapter: unknown,
      threadId: string,
      source: Message | (() => Promise<Message>),
      options?: unknown,
    ) => {
      const message = typeof source === "function" ? await source() : source;
      processed.push({ threadId, message, options });
    },
  };
  return { chat: chat as unknown as ChatInstance, processed };
};

const createPayload = (
  overrides: Partial<IWebhookEventPayload> = {},
): IWebhookEventPayload => {
  return {
    id: "m1",
    chat: "123@s.whatsapp.net",
    ts: 1_700_000_000,
    fromMe: false,
    sender: "alice",
    kind: "text",
    body: "hello",
    sentByBridge: false,
    ...overrides,
  };
};

const createMessageEvent = (
  overrides: Partial<IWebhookEventPayload> = {},
  extra: Record<string, unknown> = {},
): IBridgeEventRow => {
  const payload = { ...createPayload(overrides), ...extra };
  return {
    seq: 1,
    ts: payload.ts * 1000,
    kind: "message",
    chat: payload.chat,
    sender: payload.sender,
    summary: `message: ${payload.body}`,
    payload,
  };
};

const createRow = (
  id: string,
  ts: number,
  overrides: Partial<IBridgeMessageRow> = {},
): IBridgeMessageRow => {
  return {
    id,
    chat: "123@s.whatsapp.net",
    ts,
    fromMe: false,
    sender: "alice",
    kind: "text",
    body: id,
    ...overrides,
  };
};

const THREAD_ID = "wa:default:MTIzQHMud2hhdHNhcHAubmV0";

const ignoreTask = (_task: Promise<unknown>) => {};

describe("ChatBridgeAdapter coverage", () => {
  it("exposes metadata and encodes and decodes thread ids", () => {
    const adapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "wa",
      bridgeId: "default",
      userName: "custom-bot",
      kinds: ["message", "receipt"],
    });
    expect(adapter.name).toBe("wa");
    expect(adapter.userName).toBe("custom-bot");
    expect(adapter.lockScope).toBe("channel");

    const thread = {
      driver: "wa" as const,
      bridgeId: "default",
      chatId: "123@s.whatsapp.net",
    };
    const encoded = adapter.encodeThreadId(thread);
    expect(encoded).toBe(THREAD_ID);
    expect(adapter.decodeThreadId(encoded)).toEqual(thread);
    expect(adapter.channelIdFromThreadId(encoded)).toBe(THREAD_ID);

    const tgAdapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "tg",
      bridgeId: "default",
    });
    expect(tgAdapter.name).toBe("tg");
    expect(tgAdapter.userName).toBe("chat-dob");
    const tgThread = {
      driver: "tg" as const,
      bridgeId: "default",
      chatId: "-100123",
      topicId: "42",
    };
    const tgEncoded = tgAdapter.encodeThreadId(tgThread);
    expect(tgEncoded).toBe("tg:default:-100123:42");
    expect(tgAdapter.decodeThreadId(tgEncoded)).toEqual(tgThread);
    expect(tgAdapter.channelIdFromThreadId(tgEncoded)).toBe(
      "tg:default:-100123",
    );
  });

  it("validates adapter options through the constructor probe", () => {
    expect(() =>
      createBridgeChatAdapter({
        client: createFakeClient(),
        driver: "tg",
        bridgeId: "bad id",
      }),
    ).toThrow(BridgeValidationError);
  });

  it("dispatches message events and ignores other events", async () => {
    const adapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "wa",
      bridgeId: "default",
    });
    const { chat, processed } = createFakeChat();
    await adapter.initialize(chat);

    const echoEvent = createMessageEvent({
      id: "echo",
      fromMe: true,
      sentByBridge: true,
    });
    const receipt = { ...createMessageEvent(), kind: "receipt" };
    const invalid: IBridgeEventRow = {
      ...createMessageEvent(),
      payload: { id: "x" },
    };
    const accepted = await adapter.ingest([
      createMessageEvent(),
      echoEvent,
      receipt,
      invalid,
    ]);

    expect(accepted).toBe(2);
    expect(processed).toHaveLength(2);
    expect(processed[0]?.threadId).toBe(THREAD_ID);
    expect(processed[0]?.options).toEqual({ deduplicate: false });
    expect(processed[0]?.message.id).toBe("m1");
    expect(processed[0]?.message.text).toBe("hello");
    expect(processed[0]?.message.author.isMe).toBe(false);
    expect(processed[1]?.message.id).toBe("echo");
    expect(processed[1]?.message.author.isMe).toBe(true);
    expect(processed[1]?.message.author.isBot).toBe(true);
  });

  it("dispatches Telegram messages with optional topic ids", async () => {
    const adapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "tg",
      bridgeId: "default",
    });
    const { chat, processed } = createFakeChat();
    await adapter.initialize(chat);

    const withTopic = createMessageEvent(
      { chat: "-100123", id: "t1" },
      { topicId: "42" },
    );
    const plain = createMessageEvent({ chat: "-100123", id: "t2" });
    const blankTopic = createMessageEvent(
      { chat: "-100123", id: "t3" },
      { topicId: "" },
    );
    const accepted = await adapter.ingest([withTopic, plain, blankTopic]);

    expect(accepted).toBe(3);
    expect(processed.map((entry) => entry.threadId)).toEqual([
      "tg:default:-100123:42",
      "tg:default:-100123",
      "tg:default:-100123",
    ]);
  });

  it("requires initialize before dispatching events", async () => {
    const adapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "wa",
      bridgeId: "default",
    });
    await expect(adapter.ingest([createMessageEvent()])).rejects.toThrow(
      "ChatBridgeAdapter.initialize(chat) has not been called",
    );
  });

  it("posts every supported postable message variant", async () => {
    let nextId: string | null = "srv-1";
    const sentTexts: string[] = [];
    const client = createFakeClient({
      send: async (args) => {
        sentTexts.push(args.text);
        return { id: nextId };
      },
    });
    const adapter = createBridgeChatAdapter({
      client,
      driver: "wa",
      bridgeId: "default",
    });

    const first = await adapter.postMessage(THREAD_ID, "plain");
    expect(first).toEqual({
      id: "srv-1",
      raw: { id: "srv-1" },
      threadId: THREAD_ID,
    });

    nextId = null;
    const fallback = await adapter.postMessage(THREAD_ID, { raw: "raw text" });
    expect(fallback.id).toBe("");
    await adapter.postMessage(THREAD_ID, { markdown: "**bold**" });
    await adapter.postMessage(THREAD_ID, { ast: parseMarkdown("hi") });
    expect(sentTexts).toEqual(["plain", "raw text", "**bold**", "hi\n"]);

    await expect(
      adapter.postMessage(THREAD_ID, {
        card: {},
      } as unknown as AdapterPostableMessage),
    ).rejects.toBeInstanceOf(BridgeUnsupportedError);
  });

  it("edits messages and falls back to the message id", async () => {
    let nextId: string | null = "e1";
    const edits: { to: string; id: string; text: string }[] = [];
    const client = createFakeClient({
      edit: async (args) => {
        edits.push(args);
        return { id: nextId };
      },
    });
    const adapter = createBridgeChatAdapter({
      client,
      driver: "wa",
      bridgeId: "default",
    });

    const edited = await adapter.editMessage(THREAD_ID, "m1", {
      markdown: "**new**",
    });
    expect(edits).toEqual([
      { to: "123@s.whatsapp.net", id: "m1", text: "**new**" },
    ]);
    expect(edited).toEqual({
      id: "e1",
      raw: { id: "e1" },
      threadId: THREAD_ID,
    });

    nextId = null;
    const fallback = await adapter.editMessage(THREAD_ID, "m2", "second");
    expect(fallback.id).toBe("m2");
    expect(fallback.raw).toEqual({ id: null });
  });

  it("deletes messages through the bridge client", async () => {
    const deletes: { to: string; id: string }[] = [];
    const client = createFakeClient({
      deleteMessage: async (args) => {
        deletes.push(args);
        return { ok: true };
      },
    });
    const adapter = createBridgeChatAdapter({
      client,
      driver: "wa",
      bridgeId: "default",
    });

    await adapter.deleteMessage(THREAD_ID, "m1");
    expect(deletes).toEqual([{ to: "123@s.whatsapp.net", id: "m1" }]);
  });

  it("adds and removes reactions", async () => {
    const reactions: { to: string; id: string; emoji: string | null }[] = [];
    const client = createFakeClient({
      react: async (args) => {
        reactions.push(args);
        return { ok: true };
      },
    });
    const adapter = createBridgeChatAdapter({
      client,
      driver: "wa",
      bridgeId: "default",
    });
    const emojiValue: EmojiValue = {
      name: "thumbs_up",
      toJSON: () => ":thumbs_up:",
      toString: () => "+1",
    };

    await adapter.addReaction(THREAD_ID, "m1", "👍");
    await adapter.addReaction(THREAD_ID, "m2", emojiValue);
    await adapter.removeReaction(THREAD_ID, "m3", "👍");

    expect(reactions).toEqual([
      { to: "123@s.whatsapp.net", id: "m1", emoji: "👍" },
      { to: "123@s.whatsapp.net", id: "m2", emoji: "+1" },
      { to: "123@s.whatsapp.net", id: "m3", emoji: null },
    ]);
  });

  it("toggles typing and marks messages as read", async () => {
    const typingCalls: { to: string; on: boolean }[] = [];
    const readCalls: { to: string; id?: string | null }[] = [];
    const client = createFakeClient({
      typing: async (args) => {
        typingCalls.push(args);
        return { ok: true };
      },
      markRead: async (args) => {
        readCalls.push(args);
        return { ok: true };
      },
    });
    const adapter = createBridgeChatAdapter({
      client,
      driver: "wa",
      bridgeId: "default",
    });

    await adapter.startTyping(THREAD_ID);
    await adapter.endTyping(THREAD_ID);
    await adapter.markAsRead(THREAD_ID, "m1");

    expect(typingCalls).toEqual([
      { to: "123@s.whatsapp.net", on: true },
      { to: "123@s.whatsapp.net", on: false },
    ]);
    expect(readCalls).toEqual([{ to: "123@s.whatsapp.net", id: "m1" }]);
  });

  it("throws unsupported errors for every guarded capability", async () => {
    const adapter = createBridgeChatAdapter({
      client: createFakeClient({
        status: async () => createStatus(NO_CAPABILITIES),
      }),
      driver: "wa",
      bridgeId: "default",
    });

    await expect(
      adapter.editMessage(THREAD_ID, "m1", "hi"),
    ).rejects.toBeInstanceOf(BridgeUnsupportedError);
    await expect(adapter.deleteMessage(THREAD_ID, "m1")).rejects.toBeInstanceOf(
      BridgeUnsupportedError,
    );
    await expect(
      adapter.addReaction(THREAD_ID, "m1", "👍"),
    ).rejects.toBeInstanceOf(BridgeUnsupportedError);
    await expect(
      adapter.removeReaction(THREAD_ID, "m1", "👍"),
    ).rejects.toBeInstanceOf(BridgeUnsupportedError);
    await expect(adapter.startTyping(THREAD_ID)).rejects.toBeInstanceOf(
      BridgeUnsupportedError,
    );
    await expect(adapter.endTyping(THREAD_ID)).rejects.toBeInstanceOf(
      BridgeUnsupportedError,
    );
    await expect(adapter.markAsRead(THREAD_ID, "m1")).rejects.toBeInstanceOf(
      BridgeUnsupportedError,
    );
  });

  it("clamps fetch limits and returns an empty page", async () => {
    const limits: number[] = [];
    const client = createFakeClient({
      messages: async (args) => {
        limits.push(args?.limit ?? -1);
        return [];
      },
    });
    const adapter = createBridgeChatAdapter({
      client,
      driver: "wa",
      bridgeId: "default",
    });

    const page = await adapter.fetchMessages(THREAD_ID);
    expect(page).toEqual({ messages: [] });
    expect(page.nextCursor).toBeUndefined();

    await adapter.fetchMessages(THREAD_ID, { limit: Number.NaN });
    await adapter.fetchMessages(THREAD_ID, { limit: 0 });
    await adapter.fetchMessages(THREAD_ID, { limit: 9999 });
    await adapter.fetchMessages(THREAD_ID, { limit: 2.9 });
    expect(limits).toEqual([50, 50, 1, 200, 2]);
  });

  it("filters messages by direction and cursor", async () => {
    const rows: IBridgeMessageRow[] = [
      createRow("b", 2),
      createRow("a", 2),
      createRow("c", 3),
      createRow("d", 1),
    ];
    const adapter = createBridgeChatAdapter({
      client: createFakeClient({ messages: async () => rows }),
      driver: "wa",
      bridgeId: "default",
    });

    const all = await adapter.fetchMessages(THREAD_ID, { limit: 10 });
    expect(all.messages.map((m) => m.id)).toEqual(["d", "a", "b", "c"]);
    expect(all.nextCursor).toBeUndefined();

    const forward = await adapter.fetchMessages(THREAD_ID, {
      direction: "forward",
      limit: 2,
    });
    expect(forward.messages.map((m) => m.id)).toEqual(["d", "a"]);
    expect(forward.nextCursor).toBe("2");

    const forwardAfter = await adapter.fetchMessages(THREAD_ID, {
      direction: "forward",
      cursor: "2",
      limit: 10,
    });
    expect(forwardAfter.messages.map((m) => m.id)).toEqual(["c"]);
    expect(forwardAfter.nextCursor).toBeUndefined();

    const backwardBefore = await adapter.fetchMessages(THREAD_ID, {
      cursor: "3",
      limit: 2,
    });
    expect(backwardBefore.messages.map((m) => m.id)).toEqual(["a", "b"]);
    expect(backwardBefore.nextCursor).toBe("2");

    await expect(
      adapter.fetchMessages(THREAD_ID, { cursor: "abc" }),
    ).rejects.toBeInstanceOf(BridgeValidationError);
  });

  it("returns thread info for direct chats, groups and topics", async () => {
    const waAdapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "wa",
      bridgeId: "default",
    });
    const dm = await waAdapter.fetchThread(THREAD_ID);
    expect(dm).toEqual({
      id: THREAD_ID,
      channelId: THREAD_ID,
      isDM: true,
      metadata: {
        driver: "wa",
        bridgeId: "default",
        chatId: "123@s.whatsapp.net",
      },
    });

    const groupId = waAdapter.encodeThreadId({
      driver: "wa",
      bridgeId: "default",
      chatId: "123@g.us",
    });
    const group = await waAdapter.fetchThread(groupId);
    expect(group.isDM).toBe(false);
    expect(group.metadata).toEqual({
      driver: "wa",
      bridgeId: "default",
      chatId: "123@g.us",
    });

    const tgAdapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "tg",
      bridgeId: "default",
    });
    const tgGroupId = "tg:default:-100123:42";
    const tgGroup = await tgAdapter.fetchThread(tgGroupId);
    expect(tgGroup).toEqual({
      id: tgGroupId,
      channelId: "tg:default:-100123",
      isDM: false,
      metadata: {
        driver: "tg",
        bridgeId: "default",
        chatId: "-100123",
        topicId: "42",
      },
    });

    const tgDmId = "tg:default:123";
    const tgDm = await tgAdapter.fetchThread(tgDmId);
    expect(tgDm).toEqual({
      id: tgDmId,
      channelId: tgDmId,
      isDM: true,
      metadata: {
        driver: "tg",
        bridgeId: "default",
        chatId: "123",
      },
    });
  });

  it("returns user info by id", async () => {
    const adapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "wa",
      bridgeId: "default",
    });
    expect(await adapter.getUser("")).toBeNull();
    expect(await adapter.getUser("alice")).toEqual({
      userId: "alice",
      userName: "alice",
      fullName: "alice",
      isBot: false,
    });
  });

  it("parses raw messages and rejects invalid ones", () => {
    const adapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "wa",
      bridgeId: "default",
    });
    const payload = createPayload();

    const message = adapter.parseMessage({ threadId: THREAD_ID, payload });
    expect(message.id).toBe("m1");
    expect(message.text).toBe("hello");

    expect(() => adapter.parseMessage(null)).toThrow(BridgeValidationError);
    expect(() => adapter.parseMessage("nope")).toThrow(BridgeValidationError);
    expect(() => adapter.parseMessage({})).toThrow(BridgeValidationError);
    expect(() =>
      adapter.parseMessage({ threadId: THREAD_ID, payload: { id: "x" } }),
    ).toThrow(BridgeValidationError);
    expect(() =>
      adapter.parseMessage({ threadId: "tg:default:1", payload }),
    ).toThrow(BridgeValidationError);
  });

  it("renders formatted content through markdown", () => {
    const adapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "wa",
      bridgeId: "default",
    });
    expect(adapter.renderFormatted(parseMarkdown("**hi**"))).toBe("**hi**\n");
  });

  it("rejects thread ids for another driver or bridge", async () => {
    const sends: string[] = [];
    const adapter = createBridgeChatAdapter({
      client: createFakeClient({
        send: async (args) => {
          sends.push(args.text);
          return { id: "srv" };
        },
      }),
      driver: "wa",
      bridgeId: "default",
    });

    await expect(adapter.postMessage("tg:default:1", "hi")).rejects.toThrow(
      "thread id driver tg does not match adapter wa",
    );
    await expect(adapter.postMessage("wa:other:MQ", "hi")).rejects.toThrow(
      "thread id bridge other does not match default",
    );
    expect(sends).toEqual([]);
  });

  it("handles webhook methods, bad batches and mismatches", async () => {
    const adapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "wa",
      bridgeId: "default",
    });
    const { chat, processed } = createFakeChat();
    await adapter.initialize(chat);
    const url = "https://example.test/webhooks";

    const wrongMethod = await adapter.handleWebhook(
      new Request(url, { method: "GET" }),
    );
    expect(wrongMethod.status).toBe(405);

    const badJson = await adapter.handleWebhook(
      new Request(url, { method: "POST", body: "not-json" }),
    );
    expect(badJson.status).toBe(400);
    expect(await badJson.text()).toBe("invalid batch");

    const badBatch = await adapter.handleWebhook(
      new Request(url, { method: "POST", body: "{}" }),
    );
    expect(badBatch.status).toBe(400);

    const mismatchBridge = JSON.stringify({
      bridgeId: "other",
      driver: "wa",
      events: [],
    });
    const bridgeResponse = await adapter.handleWebhook(
      new Request(url, { method: "POST", body: mismatchBridge }),
    );
    expect(bridgeResponse.status).toBe(400);
    expect(await bridgeResponse.text()).toBe("bridge mismatch");

    const mismatchDriver = JSON.stringify({
      bridgeId: "default",
      driver: "tg",
      events: [],
    });
    const driverResponse = await adapter.handleWebhook(
      new Request(url, { method: "POST", body: mismatchDriver }),
    );
    expect(driverResponse.status).toBe(400);
    expect(await driverResponse.text()).toBe("driver mismatch");

    const batch = {
      bridgeId: "default",
      driver: "wa",
      events: [createMessageEvent()],
    };
    const accepted = await adapter.handleWebhook(
      new Request(url, { method: "POST", body: JSON.stringify(batch) }),
      { waitUntil: ignoreTask },
    );
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ ok: true, accepted: 1 });
    expect(processed).toHaveLength(1);
    expect(processed[0]?.options).toEqual({
      deduplicate: false,
      waitUntil: ignoreTask,
    });
  });

  it("verifies webhook signatures when a secret is configured", async () => {
    const secret = "test-secret";
    const adapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "wa",
      bridgeId: "default",
      webhookSecret: secret,
    });
    const { chat, processed } = createFakeChat();
    await adapter.initialize(chat);
    const url = "https://example.test/webhooks";
    const body = JSON.stringify({
      bridgeId: "default",
      driver: "wa",
      events: [createMessageEvent()],
    });
    const signature = await signWebhook({ secret, body });

    const ok = await adapter.handleWebhook(
      new Request(url, {
        method: "POST",
        body,
        headers: { "x-chat-dob-signature": signature },
      }),
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, accepted: 1 });
    expect(processed).toHaveLength(1);

    const bad = await adapter.handleWebhook(
      new Request(url, {
        method: "POST",
        body,
        headers: { "x-chat-dob-signature": "sha256=deadbeef" },
      }),
    );
    expect(bad.status).toBe(401);

    const missing = await adapter.handleWebhook(
      new Request(url, { method: "POST", body }),
    );
    expect(missing.status).toBe(401);
  });
});
