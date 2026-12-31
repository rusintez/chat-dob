import { describe, expect, it } from "bun:test";
import type { ChatInstance, Message } from "chat";

import type { IBridgeClient } from "../src/core/client.ts";
import { BridgeUnsupportedError } from "../src/core/errors.ts";
import { signWebhook } from "../src/core/hmac.ts";
import {
  NO_CAPABILITIES,
  type IBridgeCapabilities,
  type IBridgeEventRow,
  type IBridgeStatus,
  type IBridgeWebhookBatch,
  type IWebhookEventPayload,
} from "../src/core/types.ts";
import {
  ChatBridgeAdapter,
  createBridgeChatAdapter,
} from "../src/chat-sdk/adapter.ts";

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

const ALL_CAPABILITIES: IBridgeCapabilities = {
  edit: true,
  delete: true,
  react: true,
  read: true,
  typing: true,
  media: true,
  history: true,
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

const createFakeChat = (): {
  readonly chat: ChatInstance;
  readonly processed: IProcessedMessage[];
} => {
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

const createMessageEvent = (
  overrides: Partial<IWebhookEventPayload> = {},
): IBridgeEventRow => {
  const payload: IWebhookEventPayload = {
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
  return {
    seq: 1,
    ts: 1_700_000_000_000,
    kind: "message",
    chat: payload.chat,
    sender: payload.sender,
    summary: "message: hello",
    payload,
  };
};

const THREAD_ID = "wa:default:MTIzQHMud2hhdHNhcHAubmV0";

describe("ChatBridgeAdapter", () => {
  it("exposes driver metadata", () => {
    const adapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "wa",
      bridgeId: "default",
    });
    expect(adapter).toBeInstanceOf(ChatBridgeAdapter);
    expect(adapter.name).toBe("wa");
    expect(adapter.lockScope).toBe("channel");
  });

  it("dispatches message events to the Chat instance", async () => {
    const adapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "wa",
      bridgeId: "default",
    });
    const { chat, processed } = createFakeChat();
    await adapter.initialize(chat);

    const accepted = await adapter.ingest([createMessageEvent()]);

    expect(accepted).toBe(1);
    expect(processed).toHaveLength(1);
    expect(processed[0]?.threadId).toBe(THREAD_ID);
    expect(processed[0]?.options).toEqual({ deduplicate: false });
    const message = processed[0]?.message;
    expect(message?.id).toBe("m1");
    expect(message?.text).toBe("hello");
    expect(message?.author.userId).toBe("alice");
    expect(message?.author.isMe).toBe(false);
    expect(message?.author.isBot).toBe(false);
    expect(message?.isMention).toBeUndefined();
    expect(message?.metadata.edited).toBe(false);
  });

  it("maps sentByBridge echoes to isMe and isBot", async () => {
    const adapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "wa",
      bridgeId: "default",
    });
    const { chat, processed } = createFakeChat();
    await adapter.initialize(chat);

    await adapter.ingest([
      createMessageEvent({ fromMe: true, sentByBridge: true, id: "echo" }),
      createMessageEvent({ fromMe: true, sentByBridge: false, id: "owner" }),
    ]);

    expect(processed[0]?.message.author.isMe).toBe(true);
    expect(processed[0]?.message.author.isBot).toBe(true);
    expect(processed[1]?.message.author.isMe).toBe(false);
    expect(processed[1]?.message.author.isBot).toBe(false);
  });

  it("ignores non-message events and invalid payloads", async () => {
    const adapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "wa",
      bridgeId: "default",
    });
    const { chat, processed } = createFakeChat();
    await adapter.initialize(chat);

    const receipt = { ...createMessageEvent(), kind: "receipt" };
    const invalid: IBridgeEventRow = {
      ...createMessageEvent(),
      payload: { id: "x" },
    };
    const accepted = await adapter.ingest([receipt, invalid]);

    expect(accepted).toBe(0);
    expect(processed).toHaveLength(0);
  });

  it("verifies webhook signatures", async () => {
    const secret = "test-secret";
    const adapter = createBridgeChatAdapter({
      client: createFakeClient(),
      driver: "wa",
      bridgeId: "default",
      webhookSecret: secret,
    });
    const { chat, processed } = createFakeChat();
    await adapter.initialize(chat);
    const batch: IBridgeWebhookBatch = {
      bridgeId: "default",
      driver: "wa",
      events: [createMessageEvent()],
    };
    const body = JSON.stringify(batch);
    const signature = await signWebhook({ secret, body });
    const url = "https://example.test/webhooks/wa";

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

  it("throws clear unsupported errors when capabilities are false", async () => {
    const client = createFakeClient({
      status: async () => createStatus(NO_CAPABILITIES),
    });
    const adapter = createBridgeChatAdapter({
      client,
      driver: "wa",
      bridgeId: "default",
    });
    const { chat } = createFakeChat();
    await adapter.initialize(chat);

    await expect(adapter.deleteMessage(THREAD_ID, "m1")).rejects.toBeInstanceOf(
      BridgeUnsupportedError,
    );
    await expect(
      adapter.addReaction(THREAD_ID, "m1", "👍"),
    ).rejects.toBeInstanceOf(BridgeUnsupportedError);
    await expect(adapter.startTyping(THREAD_ID)).rejects.toBeInstanceOf(
      BridgeUnsupportedError,
    );
    await expect(adapter.markAsRead(THREAD_ID, "m1")).rejects.toBeInstanceOf(
      BridgeUnsupportedError,
    );
  });

  it("wires postMessage to the bridge client", async () => {
    const calls: { to: string; text: string }[] = [];
    const client = createFakeClient({
      send: async (args) => {
        calls.push(args);
        return { id: "srv-1" };
      },
    });
    const adapter = createBridgeChatAdapter({
      client,
      driver: "wa",
      bridgeId: "default",
    });

    const result = await adapter.postMessage(THREAD_ID, {
      markdown: "**hi**",
    });

    expect(calls).toEqual([{ to: "123@s.whatsapp.net", text: "**hi**" }]);
    expect(result.id).toBe("srv-1");
    expect(result.threadId).toBe(THREAD_ID);
  });

  it("maps non-text kinds to lazy attachments", async () => {
    const mediaCalls: { chat: string; id: string }[] = [];
    const client = createFakeClient({
      mediaFile: async (args) => {
        mediaCalls.push(args);
        return new Response(new Uint8Array([1, 2, 3]));
      },
    });
    const adapter = createBridgeChatAdapter({
      client,
      driver: "wa",
      bridgeId: "default",
    });
    const { chat, processed } = createFakeChat();
    await adapter.initialize(chat);

    await adapter.ingest([
      createMessageEvent({ kind: "image", body: "", id: "img-1" }),
    ]);

    const message = processed[0]?.message;
    expect(message?.text).toBe("[image]");
    expect(message?.attachments).toHaveLength(1);
    expect(message?.attachments[0]?.type).toBe("image");
    const data = await message?.attachments[0]?.fetchData?.();
    expect(mediaCalls).toEqual([{ chat: "123@s.whatsapp.net", id: "img-1" }]);
    expect(data?.byteLength).toBe(3);
  });

  it("fetches messages in chronological order with a cursor", async () => {
    const rows = [
      {
        id: "c",
        chat: "123",
        ts: 3,
        fromMe: false,
        sender: "s",
        kind: "text",
        body: "c",
      },
      {
        id: "a",
        chat: "123",
        ts: 1,
        fromMe: false,
        sender: "s",
        kind: "text",
        body: "a",
      },
      {
        id: "b",
        chat: "123",
        ts: 2,
        fromMe: false,
        sender: "s",
        kind: "text",
        body: "b",
      },
    ];
    let requestedLimit: number | undefined;
    const client = createFakeClient({
      messages: async (args) => {
        requestedLimit = args?.limit;
        return rows;
      },
    });
    const adapter = createBridgeChatAdapter({
      client,
      driver: "wa",
      bridgeId: "default",
    });

    const page = await adapter.fetchMessages(THREAD_ID, { limit: 2 });

    expect(requestedLimit).toBe(2);
    expect(page.messages.map((m) => m.id)).toEqual(["b", "c"]);
    expect(page.nextCursor).toBe("2");

    const thread = await adapter.fetchThread(THREAD_ID);
    expect(thread.channelId).toBe(THREAD_ID);
    expect(thread.isDM).toBe(true);
  });
});
