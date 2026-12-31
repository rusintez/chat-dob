import { describe, expect, it } from "bun:test";

import { parseMessagePayload, parseMessageRef } from "../src/core/payload.ts";
import type { IBridgeMessageRow } from "../src/core/types.ts";
import {
  buildTgMessageDeleteEvent,
  buildTgMessageEvent,
  buildTgMessageUpdateEvent,
  buildTgReactionEvent,
  buildTgServiceEvent,
  formatTgChatId,
  formatTgMediaSummary,
  getMediaKindFromType,
  normalizeServiceAction,
  normalizeTgMediaDraft,
  normalizeTgMessage,
  parseTgChatId,
  type ITgMessageInput,
} from "../src/telegram/normalize.ts";

const baseMessage: ITgMessageInput = {
  id: "10",
  chatId: -1001234567890,
  topicId: 42,
  ts: 1700000000,
  fromMe: false,
  sender: "Dana",
  text: "hello",
};

describe("telegram chat ids", () => {
  it("formats raw and topic chat ids", () => {
    expect(formatTgChatId({ chatId: -1001234567890 })).toBe(
      "tg:-1001234567890",
    );
    expect(formatTgChatId({ chatId: -1001234567890, topicId: 42 })).toBe(
      "tg:-1001234567890:42",
    );
    expect(formatTgChatId({ chatId: 123, topicId: null })).toBe("tg:123");
    expect(formatTgChatId({ chatId: 123, topicId: "" })).toBe("tg:123");
  });

  it("parses chat ids roundtrip and rejects malformed input", () => {
    expect(parseTgChatId("tg:-1001234567890:42")).toEqual({
      chatId: -1001234567890,
      topicId: 42,
    });
    expect(parseTgChatId("tg:123")).toEqual({ chatId: 123, topicId: null });
    expect(() => parseTgChatId("wa:1")).toThrow("invalid telegram chat id");
    expect(() => parseTgChatId("tg:0")).toThrow("invalid telegram chat id");
    expect(() => parseTgChatId("tg:12:34:56")).toThrow(
      "invalid telegram chat id",
    );
    expect(() => parseTgChatId("tg:12:abc")).toThrow(
      "invalid telegram topic id",
    );
  });
});

describe("telegram message normalization", () => {
  it("normalizes a plain text message", () => {
    expect(normalizeTgMessage(baseMessage)).toEqual({
      id: "10",
      chat: "tg:-1001234567890:42",
      ts: 1700000000,
      fromMe: false,
      sender: "Dana",
      kind: "text",
      body: "hello",
    });
  });

  it("formats media summaries with and without captions", () => {
    const voice = normalizeTgMessage({
      ...baseMessage,
      text: "listen",
      media: { kind: "voice", durationSec: 5, mediaKey: '{"fileId":"v"}' },
    });
    expect(voice.kind).toBe("voice");
    expect(voice.body).toBe("[voice note 5s] listen");

    const document = normalizeTgMessage({
      ...baseMessage,
      text: "",
      media: { kind: "document", fileName: "file.pdf" },
    });
    expect(document.kind).toBe("document");
    expect(document.body).toBe("[document file.pdf]");

    const image = normalizeTgMessage({
      ...baseMessage,
      text: "caption",
      media: { kind: "image", mime: "image/jpeg" },
    });
    expect(image.kind).toBe("image");
    expect(image.body).toBe("[image] caption");

    const empty = normalizeTgMessage({ ...baseMessage, text: "  " });
    expect(empty.body).toBe("[empty]");
  });

  it("maps media kinds and labels", () => {
    expect(getMediaKindFromType("photo")).toBe("image");
    expect(getMediaKindFromType("voice")).toBe("voice");
    expect(getMediaKindFromType("sticker")).toBe("sticker");
    expect(getMediaKindFromType("webpage")).toBe("other");
    expect(getMediaKindFromType("unknown")).toBe("other");
    expect(
      formatTgMediaSummary({ kind: "video", durationSec: 12, isRound: true }),
    ).toBe("[video note 12s]");
    expect(
      formatTgMediaSummary({
        kind: "video",
        durationSec: 3,
        isAnimation: true,
      }),
    ).toBe("[gif 3s]");
    expect(formatTgMediaSummary({ kind: "audio", title: "Song" })).toBe(
      "[audio Song]",
    );
    expect(formatTgMediaSummary({ kind: "sticker", emoji: "😀" })).toBe(
      "[sticker 😀]",
    );
    expect(formatTgMediaSummary({ kind: "poll", question: "Lunch?" })).toBe(
      "[poll: Lunch?]",
    );
    expect(formatTgMediaSummary({ kind: "other" })).toBe("[media]");
  });
});

describe("telegram event drafts", () => {
  it("builds message events with sentByBridge payloads", () => {
    const row: IBridgeMessageRow = {
      id: "10",
      chat: "tg:-1001234567890:42",
      ts: 1700000000,
      fromMe: true,
      sender: "Me",
      kind: "text",
      body: "hello",
    };
    const event = buildTgMessageEvent({
      row,
      sentByBridge: true,
      ts: 1700000000000,
    });
    expect(event.kind).toBe("message");
    expect(event.ts).toBe(1700000000000);
    expect(event.chat).toBe(row.chat);
    expect(event.sender).toBe("Me");
    expect(event.summary).toBe("message: hello");
    expect(parseMessagePayload(event.payload)).toEqual({
      ...row,
      sentByBridge: true,
    });

    const userAuthored = buildTgMessageEvent({
      row,
      sentByBridge: false,
      ts: 1,
    });
    expect(parseMessagePayload(userAuthored.payload)?.sentByBridge).toBe(false);
  });

  it("builds edit, delete and reaction reference payloads", () => {
    const edit = buildTgMessageUpdateEvent({
      chat: "tg:1",
      id: "5",
      sentByBridge: false,
      ts: 10,
      body: "updated text",
    });
    expect(edit.kind).toBe("message.update");
    expect(edit.summary).toBe("edit: updated text");
    expect(parseMessageRef(edit.payload)).toEqual({
      chat: "tg:1",
      id: "5",
      sentByBridge: false,
    });

    const removed = buildTgMessageDeleteEvent({
      chat: "tg:-1001234",
      id: "6",
      sentByBridge: true,
      ts: 11,
    });
    expect(removed.kind).toBe("message.delete");
    expect(removed.summary).toBe("delete: 6");
    expect(parseMessageRef(removed.payload)).toEqual({
      chat: "tg:-1001234",
      id: "6",
      sentByBridge: true,
    });

    const unknownChat = buildTgMessageDeleteEvent({
      chat: null,
      id: "7",
      sentByBridge: false,
      ts: 12,
    });
    expect(parseMessageRef(unknownChat.payload)).toEqual({
      chat: null,
      id: "7",
      sentByBridge: false,
    });

    const reaction = buildTgReactionEvent({
      chat: "tg:1",
      id: "5",
      emoji: "👍",
      sentByBridge: false,
      ts: 13,
    });
    expect(reaction.kind).toBe("reaction");
    expect(reaction.summary).toBe("reaction 👍 on 5");
    expect(parseMessageRef(reaction.payload)).toEqual({
      chat: "tg:1",
      id: "5",
      sentByBridge: false,
    });
    expect(reaction.payload).toEqual({
      id: "5",
      chat: "tg:1",
      sentByBridge: false,
      emoji: "👍",
    });

    const cleared = buildTgReactionEvent({
      chat: "tg:1",
      id: "5",
      emoji: null,
      sentByBridge: false,
      ts: 14,
    });
    expect(cleared.summary).toBe("reaction removed on 5");
  });

  it("builds tg.* service events", () => {
    expect(normalizeServiceAction("  Member Joined!! ")).toBe("member_joined");
    expect(normalizeServiceAction("")).toBe("service");
    const event = buildTgServiceEvent({
      chat: "tg:-1001",
      sender: "Alice",
      action: "Member Joined",
      detail: "Bob",
      ts: 5,
    });
    expect(event.kind).toBe("tg.member_joined");
    expect(event.summary).toBe("member_joined: Bob");
    expect(event.sender).toBe("Alice");
    expect(event.payload).toEqual({ action: "member_joined", detail: "Bob" });
  });
});

describe("telegram media drafts", () => {
  it("fills download coordinates and metadata", () => {
    const message: ITgMessageInput = {
      ...baseMessage,
      media: {
        kind: "voice",
        durationSec: 5,
        mediaKey: '{"fileId":"voice-id"}',
        directPath: null,
        url: null,
        mime: "audio/ogg",
        size: 1234,
      },
    };
    expect(normalizeTgMediaDraft({ message })).toEqual({
      chat: "tg:-1001234567890:42",
      messageId: "10",
      kind: "voice",
      fromMe: false,
      participant: "Dana",
      mime: "audio/ogg",
      fileName: null,
      size: 1234,
      mediaKey: '{"fileId":"voice-id"}',
      directPath: null,
      url: null,
      ts: 1700000000,
    });
  });

  it("returns null for text-only and poll messages", () => {
    expect(normalizeTgMediaDraft({ message: baseMessage })).toBeNull();
    const poll: ITgMessageInput = {
      ...baseMessage,
      media: { kind: "poll", question: "Lunch?" },
    };
    expect(normalizeTgMediaDraft({ message: poll })).toBeNull();
  });
});
