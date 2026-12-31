import { describe, expect, it } from "bun:test";
import {
  parseMarkdown,
  type AdapterPostableMessage,
  type EmojiValue,
} from "chat";

import type { IBridgeClient } from "../src/core/client.ts";
import { BridgeUnsupportedError } from "../src/core/errors.ts";
import type {
  IBridgeMessageRow,
  IWebhookEventPayload,
} from "../src/core/types.ts";
import { BridgeValidationError } from "../src/chat-sdk/errors.ts";
import {
  createBridgeMessage,
  createBridgeMessageFromRow,
  formatBridgePayloadText,
  parseBridgeRawMessage,
  renderBridgeEmoji,
  renderBridgePostableMessage,
} from "../src/chat-sdk/message.ts";

const fail = async (): Promise<never> => {
  throw new Error("unexpected bridge client call");
};

const createFakeClient = ({
  mediaFile,
}: {
  mediaFile?: IBridgeClient["mediaFile"];
} = {}): IBridgeClient => {
  return {
    status: fail,
    start: fail,
    stop: fail,
    logout: fail,
    messages: fail,
    chats: fail,
    events: fail,
    eventLog: fail,
    send: fail,
    edit: fail,
    deleteMessage: fail,
    react: fail,
    markRead: fail,
    typing: fail,
    media: fail,
    mediaStats: fail,
    mediaFile: mediaFile ?? (async () => new Response(new Uint8Array())),
    listWebhooks: fail,
    subscribe: fail,
    unsubscribe: fail,
  };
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

const renderUnsupported = (value: unknown) => {
  return renderBridgePostableMessage(value as AdapterPostableMessage);
};

describe("bridge message rendering", () => {
  it("formats payload text by kind and body", () => {
    expect(
      formatBridgePayloadText(createPayload({ kind: "text", body: "hi" })),
    ).toBe("hi");
    expect(
      formatBridgePayloadText(createPayload({ kind: "text", body: "" })),
    ).toBe("");
    expect(
      formatBridgePayloadText(
        createPayload({ kind: "image", body: "caption" }),
      ),
    ).toBe("caption");
    expect(
      formatBridgePayloadText(createPayload({ kind: "image", body: "  " })),
    ).toBe("[image]");
  });

  it("renders postable message variants", () => {
    expect(renderBridgePostableMessage("plain")).toBe("plain");
    expect(renderBridgePostableMessage({ raw: "raw text" })).toBe("raw text");
    expect(renderBridgePostableMessage({ markdown: "**bold**" })).toBe(
      "**bold**",
    );
    expect(
      renderBridgePostableMessage({ ast: parseMarkdown("**bold**") }),
    ).toBe("**bold**\n");
  });

  it("rejects cards, files and attachments", () => {
    expect(() => renderUnsupported([])).toThrow(BridgeUnsupportedError);
    expect(() => renderUnsupported(undefined)).toThrow(BridgeUnsupportedError);
    expect(() => renderUnsupported({ card: {} })).toThrow(
      "bridge driver does not support card messages",
    );
    expect(() => renderUnsupported({ raw: "x", files: [{}] })).toThrow(
      "bridge driver does not support file uploads",
    );
    expect(() =>
      renderUnsupported({ raw: "x", attachments: [{ type: "image" }] }),
    ).toThrow("bridge driver does not support attachment uploads");
  });

  it("renders emoji strings and EmojiValue objects", () => {
    const emojiValue: EmojiValue = {
      name: "thumbs_up",
      toJSON: () => ":thumbs_up:",
      toString: () => "+1",
    };
    expect(renderBridgeEmoji("👍")).toBe("👍");
    expect(renderBridgeEmoji(emojiValue)).toBe("+1");
  });

  it("creates authors for senders, echoes and anonymous users", () => {
    const client = createFakeClient();
    const withSender = createBridgeMessage({
      payload: createPayload(),
      threadId: "t1",
      client,
    });
    expect(withSender.author).toEqual({
      userId: "alice",
      userName: "alice",
      fullName: "alice",
      isMe: false,
      isBot: false,
    });

    const echo = createBridgeMessage({
      payload: createPayload({
        sender: null,
        fromMe: true,
        sentByBridge: true,
      }),
      threadId: "t1",
      client,
    });
    expect(echo.author).toEqual({
      userId: "bridge",
      userName: "bridge",
      fullName: "Bridge",
      isMe: true,
      isBot: true,
    });

    const owner = createBridgeMessage({
      payload: createPayload({
        sender: null,
        fromMe: true,
        sentByBridge: false,
      }),
      threadId: "t1",
      client,
    });
    expect(owner.author).toEqual({
      userId: "me",
      userName: "me",
      fullName: "Unknown",
      isMe: false,
      isBot: false,
    });

    const anonymous = createBridgeMessage({
      payload: createPayload({ sender: null, fromMe: false }),
      threadId: "t1",
      client,
    });
    expect(anonymous.author).toEqual({
      userId: "unknown",
      userName: "unknown",
      fullName: "Unknown",
      isMe: false,
      isBot: false,
    });
  });

  it("maps message kinds to lazy attachments and fetches media", async () => {
    const mediaCalls: { chat: string; id: string }[] = [];
    const client = createFakeClient({
      mediaFile: async (args) => {
        mediaCalls.push(args);
        return new Response(new Uint8Array([1, 2, 3]));
      },
    });
    const kinds = [
      ["image", "image"],
      ["sticker", "image"],
      ["video", "video"],
      ["audio", "audio"],
      ["document", "file"],
      ["file", "file"],
    ] as const;

    const attachments = kinds.map(([kind, expectedType]) => {
      const message = createBridgeMessage({
        payload: createPayload({ kind, body: "", id: `${kind}-1` }),
        threadId: "t1",
        client,
      });
      expect(message.text).toBe(`[${kind}]`);
      expect(message.attachments).toHaveLength(1);
      const attachment = message.attachments[0];
      expect(attachment?.type).toBe(expectedType);
      expect(attachment?.name).toBe(`${kind}-${kind}-1`);
      expect(attachment?.fetchMetadata).toEqual({
        chat: "123@s.whatsapp.net",
        id: `${kind}-1`,
      });
      if (kind === "sticker") {
        expect(attachment?.mimeType).toBe("image/webp");
      } else {
        expect(attachment?.mimeType).toBeUndefined();
      }
      return attachment;
    });
    const datasets = await Promise.all(
      attachments.map(async (attachment) => {
        return attachment?.fetchData?.();
      }),
    );
    for (const data of datasets) {
      expect(data?.byteLength).toBe(3);
    }
    expect(mediaCalls).toHaveLength(kinds.length);
    expect(mediaCalls[0]).toEqual({
      chat: "123@s.whatsapp.net",
      id: "image-1",
    });
  });

  it("leaves non-text unsupported kinds without attachments", () => {
    const message = createBridgeMessage({
      payload: createPayload({ kind: "location", body: "", id: "loc-1" }),
      threadId: "t1",
      client: createFakeClient(),
    });
    expect(message.text).toBe("[location]");
    expect(message.attachments).toEqual([]);
  });

  it("builds text messages with metadata and raw payload", () => {
    const payload = createPayload({ ts: 100 });
    const message = createBridgeMessage({
      payload,
      threadId: "t1",
      client: createFakeClient(),
    });
    expect(message.id).toBe("m1");
    expect(message.text).toBe("hello");
    expect(message.attachments).toEqual([]);
    expect(message.raw).toEqual({ payload, threadId: "t1" });
    expect(message.metadata.dateSent.getTime()).toBe(100_000);
    expect(message.metadata.edited).toBe(false);
  });

  it("maps message rows and preserves sentByBridge echoes", () => {
    const client = createFakeClient();
    const row: IBridgeMessageRow = {
      id: "r1",
      chat: "123@s.whatsapp.net",
      ts: 10,
      fromMe: true,
      sender: "bob",
      kind: "text",
      body: "row",
    };

    const plain = createBridgeMessageFromRow({
      row,
      threadId: "t1",
      client,
    });
    expect(plain.author.isMe).toBe(false);
    expect(plain.raw).toEqual({
      payload: { ...row, sentByBridge: false },
      threadId: "t1",
    });

    const echoRow = { ...row, sentByBridge: true };
    const echo = createBridgeMessageFromRow({
      row: echoRow,
      threadId: "t1",
      client,
    });
    expect(echo.author.isMe).toBe(true);
    expect(echo.author.isBot).toBe(true);
    expect(echo.raw).toEqual({
      payload: { ...row, sentByBridge: true },
      threadId: "t1",
    });
  });

  it("parses raw bridge messages and rejects invalid payloads", () => {
    const client = createFakeClient();
    const payload = createPayload({ id: "raw-1", body: "raw body" });
    const message = parseBridgeRawMessage({
      raw: { payload },
      threadId: "t1",
      client,
    });
    expect(message.id).toBe("raw-1");
    expect(message.text).toBe("raw body");
    expect(message.raw).toEqual({ payload, threadId: "t1" });

    expect(() =>
      parseBridgeRawMessage({ raw: {}, threadId: "t1", client }),
    ).toThrow(BridgeValidationError);
    expect(() =>
      parseBridgeRawMessage({ raw: null, threadId: "t1", client }),
    ).toThrow(BridgeValidationError);
    expect(() =>
      parseBridgeRawMessage({
        raw: { payload: { id: "x" } },
        threadId: "t1",
        client,
      }),
    ).toThrow(BridgeValidationError);
  });
});
