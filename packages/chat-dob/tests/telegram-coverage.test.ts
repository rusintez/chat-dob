import { describe, expect, it } from "bun:test";

import type { IBridgeMessageRow } from "../src/core/types.ts";
import { classifyTgError } from "../src/telegram/errors.ts";
import {
  buildTgMessageDeleteEvent,
  buildTgMessageEvent,
  buildTgMessageUpdateEvent,
  buildTgReactionEvent,
  buildTgServiceEvent,
  formatTgChatId,
  formatTgMediaSummary,
  normalizeServiceAction,
  normalizeTgMediaDraft,
  normalizeTgMessage,
  parseTgChatId,
  type ITgMediaInput,
  type ITgMessageInput,
} from "../src/telegram/normalize.ts";
import { parseGramjsSessionString } from "../src/telegram/session-string.ts";

type IPrefixedSessionOptions = {
  dcId?: number;
  ip?: string;
  port?: number;
  key?: Uint8Array;
  addressLength?: number;
};

const createKey = (length = 256) => {
  return Uint8Array.from({ length }, (_, index) => index % 256);
};

const encodePrefixedSession = ({
  dcId = 2,
  ip = "149.154.167.51",
  port = 443,
  key = createKey(),
  addressLength,
}: IPrefixedSessionOptions = {}) => {
  const ipBytes = new TextEncoder().encode(ip);
  const length = addressLength ?? ipBytes.length;
  const bytes = new Uint8Array(1 + 2 + ipBytes.length + 2 + key.length);
  bytes[0] = dcId;
  bytes[1] = (length >> 8) & 0xff;
  bytes[2] = length & 0xff;
  bytes.set(ipBytes, 3);
  const portOffset = 3 + ipBytes.length;
  bytes[portOffset] = (port >> 8) & 0xff;
  bytes[portOffset + 1] = port & 0xff;
  bytes.set(key, portOffset + 2);
  return `1${Buffer.from(bytes).toString("base64")}`;
};

const encodeTelethonSession = () => {
  const key = createKey();
  const bytes = new Uint8Array(1 + 4 + 2 + key.length);
  bytes[0] = 2;
  bytes.set([149, 154, 167, 51], 1);
  bytes[5] = 0x01;
  bytes[6] = 0xbb;
  bytes.set(key, 7);
  return `1${Buffer.from(bytes).toString("base64")}`;
};

describe("parseGramjsSessionString edge branches", () => {
  it("strips whitespace inside the base64 payload", () => {
    const encoded = encodePrefixedSession({ dcId: 3 });
    const payload = encoded.slice(1);
    const spaced = `1${payload.slice(0, 8)} ${payload.slice(8)}`;
    const parsed = parseGramjsSessionString(spaced);
    expect(parsed.dcId).toBe(3);
    expect(parsed.ipAddress).toBe("149.154.167.51");
    expect(parsed.port).toBe(443);
  });

  it("parses a valid Telethon IPv4 session", () => {
    const encoded = encodeTelethonSession();
    const parsed = parseGramjsSessionString(encoded);
    expect(parsed.dcId).toBe(2);
    expect(parsed.ipAddress).toBe("149.154.167.51");
    expect(parsed.port).toBe(443);
    expect(parsed.authKey.length).toBe(256);
  });

  it("rejects unsupported prefixes and too-short payloads", () => {
    expect(() => parseGramjsSessionString("2abc")).toThrow("unsupported");
    const short = `1${Buffer.from(new Uint8Array(10)).toString("base64")}`;
    expect(() => parseGramjsSessionString(short)).toThrow("too short");
  });

  it("rejects empty and malformed base64 payloads", () => {
    expect(() => parseGramjsSessionString("1")).toThrow("bad base64");
    expect(() => parseGramjsSessionString("1   ")).toThrow("bad base64");
    expect(() => parseGramjsSessionString("1abc")).toThrow("bad base64");
    expect(() => parseGramjsSessionString("1!!!!")).toThrow("bad base64");
  });

  it("rejects out-of-range DCs and invalid address lengths", () => {
    expect(() =>
      parseGramjsSessionString(encodePrefixedSession({ dcId: 0 })),
    ).toThrow("DC 0");
    expect(() =>
      parseGramjsSessionString(encodePrefixedSession({ dcId: 6 })),
    ).toThrow("DC 6");
    expect(() =>
      parseGramjsSessionString(encodePrefixedSession({ addressLength: 0 })),
    ).toThrow("bad address length");
    expect(() =>
      parseGramjsSessionString(encodePrefixedSession({ addressLength: 101 })),
    ).toThrow("bad address length");
  });

  it("rejects invalid ports and auth key lengths", () => {
    expect(() =>
      parseGramjsSessionString(encodePrefixedSession({ port: 0 })),
    ).toThrow("bad port");
    expect(() =>
      parseGramjsSessionString(encodePrefixedSession({ key: createKey(250) })),
    ).toThrow("bad auth key length");
    expect(() =>
      parseGramjsSessionString(encodePrefixedSession({ key: createKey(257) })),
    ).toThrow("bad auth key length");
  });
});

describe("classifyTgError edge branches", () => {
  it("reads message fields, null and primitive errors", () => {
    expect(classifyTgError({ text: 123, message: "fallback" })).toEqual({
      kind: "other",
      text: "fallback",
      seconds: null,
    });
    expect(classifyTgError(null)).toEqual({
      kind: "other",
      text: "null",
      seconds: null,
    });
    expect(classifyTgError(42)).toEqual({
      kind: "other",
      text: "42",
      seconds: null,
    });
  });

  it("falls back when JSON serialization fails", () => {
    const circular: { self?: unknown } = {};
    circular.self = circular;
    expect(classifyTgError(circular)).toEqual({
      kind: "other",
      text: "unknown error",
      seconds: null,
    });
    const throwing = {
      toJSON: () => {
        throw new Error("nope");
      },
    };
    expect(classifyTgError(throwing)).toEqual({
      kind: "other",
      text: "unknown error",
      seconds: null,
    });
  });

  it("parses all flood wait markers and invalid seconds", () => {
    const premium = classifyTgError("FLOOD_PREMIUM_WAIT_30");
    expect(premium.kind).toBe("flood");
    expect(premium.seconds).toBe(30);
    const testPhone = classifyTgError("FLOOD_TEST_PHONE_WAIT_9");
    expect(testPhone.kind).toBe("flood");
    expect(testPhone.seconds).toBe(9);
    const invalidSeconds = classifyTgError({
      text: "FLOOD_WAIT_20",
      seconds: Number.NaN,
    });
    expect(invalidSeconds.seconds).toBe(20);
    const missingDigits = classifyTgError("FLOOD_WAIT");
    expect(missingDigits.kind).toBe("flood");
    expect(missingDigits.seconds).toBeNull();
    const stringSeconds = classifyTgError({
      text: "FLOOD_WAIT",
      seconds: "30",
    });
    expect(stringSeconds.seconds).toBeNull();
  });
});

const baseMessage: ITgMessageInput = {
  id: "10",
  chatId: -1001234567890,
  ts: 1700000000,
  fromMe: false,
  sender: "Dana",
  text: "hello",
};

describe("normalize edge branches", () => {
  it("formats media summaries for fallback fields and bad durations", () => {
    expect(formatTgMediaSummary({ kind: "video" })).toBe("[video]");
    expect(formatTgMediaSummary({ kind: "video", durationSec: 0 })).toBe(
      "[video]",
    );
    expect(
      formatTgMediaSummary({ kind: "video", durationSec: Number.NaN }),
    ).toBe("[video]");
    expect(formatTgMediaSummary({ kind: "video", durationSec: 1.6 })).toBe(
      "[video 2s]",
    );
    expect(formatTgMediaSummary({ kind: "voice" })).toBe("[voice note]");
    expect(formatTgMediaSummary({ kind: "audio" })).toBe("[audio]");
    expect(formatTgMediaSummary({ kind: "document" })).toBe("[document]");
    expect(formatTgMediaSummary({ kind: "sticker" })).toBe("[sticker]");
    expect(formatTgMediaSummary({ kind: "poll" })).toBe("[poll]");
    const unknown = { kind: "mystery" } as unknown as ITgMediaInput;
    expect(formatTgMediaSummary(unknown)).toBe("[media]");
  });

  it("formats and parses topic chat ids while rejecting bad prefixes", () => {
    expect(formatTgChatId({ chatId: 123, topicId: 42 })).toBe("tg:123:42");
    expect(parseTgChatId("tg:123:42")).toEqual({
      chatId: 123,
      topicId: 42,
    });
    expect(() => parseTgChatId("wa:1")).toThrow("invalid telegram chat id");
  });

  it("formats round videos and animations", () => {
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
  });

  it("normalizes service action slugs with only symbols", () => {
    expect(normalizeServiceAction("!!!")).toBe("service");
    expect(normalizeServiceAction("  ")).toBe("service");
  });

  it("parses chat ids with empty and non-integer parts", () => {
    expect(parseTgChatId("tg:12:")).toEqual({ chatId: 12, topicId: null });
    expect(() => parseTgChatId("tg:abc")).toThrow("invalid telegram chat id");
    expect(() => parseTgChatId("tg:")).toThrow("invalid telegram chat id");
    expect(() => parseTgChatId("tg:12:0")).toThrow("invalid telegram topic id");
    expect(() => parseTgChatId("tg:12.5")).toThrow("invalid telegram chat id");
  });

  it("builds events with truncated bodies and null details", () => {
    const row: IBridgeMessageRow = {
      id: "1",
      chat: "tg:12",
      ts: 1700000000,
      fromMe: false,
      sender: "Dana",
      kind: "text",
      body: "x".repeat(130),
    };
    const messageEvent = buildTgMessageEvent({
      row,
      sentByBridge: false,
      ts: 1700000000000,
    });
    expect(messageEvent.summary).toBe(`message: ${"x".repeat(120)}...`);
    const editWithoutBody = buildTgMessageUpdateEvent({
      chat: "tg:12",
      id: "5",
      sentByBridge: false,
      ts: 1,
    });
    expect(editWithoutBody.summary).toBe("edit: 5");
    const editWithEmpty = buildTgMessageUpdateEvent({
      chat: "tg:12",
      id: "5",
      sentByBridge: false,
      ts: 1,
      body: "",
    });
    expect(editWithEmpty.summary).toBe("edit: 5");
    const editLong = buildTgMessageUpdateEvent({
      chat: "tg:12",
      id: "5",
      sentByBridge: false,
      ts: 1,
      body: "y".repeat(130),
    });
    expect(editLong.summary).toBe(`edit: ${"y".repeat(120)}...`);
    const service = buildTgServiceEvent({
      chat: "tg:12",
      sender: null,
      action: "!!!",
      detail: null,
      ts: 2,
    });
    expect(service.kind).toBe("tg.service");
    expect(service.summary).toBe("service");
    expect(service.payload).toEqual({ action: "service", detail: null });
    const longService = buildTgServiceEvent({
      chat: "tg:12",
      sender: "Dana",
      action: "Member Joined",
      detail: "z".repeat(170),
      ts: 3,
    });
    expect(longService.summary).toBe(`member_joined: ${"z".repeat(160)}...`);
  });

  it("builds delete and reaction reference events", () => {
    const deleted = buildTgMessageDeleteEvent({
      chat: "tg:12",
      id: "6",
      sentByBridge: true,
      ts: 11,
    });
    expect(deleted.kind).toBe("message.delete");
    expect(deleted.summary).toBe("delete: 6");
    expect(deleted.payload).toEqual({
      id: "6",
      chat: "tg:12",
      sentByBridge: true,
    });
    const unknownChat = buildTgMessageDeleteEvent({
      chat: null,
      id: "7",
      sentByBridge: false,
      ts: 12,
    });
    expect(unknownChat.chat).toBeNull();
    const reaction = buildTgReactionEvent({
      chat: "tg:12",
      id: "5",
      emoji: "👍",
      sentByBridge: false,
      ts: 13,
    });
    expect(reaction.kind).toBe("reaction");
    expect(reaction.summary).toBe("reaction 👍 on 5");
    expect(reaction.payload).toEqual({
      id: "5",
      chat: "tg:12",
      sentByBridge: false,
      emoji: "👍",
    });
    const cleared = buildTgReactionEvent({
      chat: "tg:12",
      id: "5",
      emoji: null,
      sentByBridge: false,
      ts: 14,
    });
    expect(cleared.summary).toBe("reaction removed on 5");
  });

  it("normalizes media drafts from explicit media and undefined fields", () => {
    const media: ITgMediaInput = {
      kind: "document",
      fileName: "",
      mime: undefined,
      size: undefined,
      mediaKey: undefined,
      directPath: undefined,
      url: undefined,
    };
    const explicit = normalizeTgMediaDraft({
      message: { ...baseMessage, media: { kind: "image", mime: "image/jpeg" } },
      media,
    });
    expect(explicit).toEqual({
      chat: "tg:-1001234567890",
      messageId: "10",
      kind: "document",
      fromMe: false,
      participant: "Dana",
      mime: null,
      fileName: "",
      size: null,
      mediaKey: "",
      directPath: null,
      url: null,
      ts: 1700000000,
    });
    expect(
      normalizeTgMediaDraft({
        message: baseMessage,
        media: { kind: "poll", question: "Lunch?" },
      }),
    ).toBeNull();
    expect(
      normalizeTgMediaDraft({
        message: { ...baseMessage, media: { kind: "voice" } },
        media: null,
      }),
    ).not.toBeNull();
    expect(
      normalizeTgMediaDraft({
        message: { ...baseMessage, media: null },
        media: null,
      }),
    ).toBeNull();
  });

  it("normalizes messages with media and whitespace captions", () => {
    const withMedia = normalizeTgMessage({
      ...baseMessage,
      text: "  ",
      media: { kind: "poll", question: "Lunch?" },
    });
    expect(withMedia.kind).toBe("poll");
    expect(withMedia.body).toBe("[poll: Lunch?]");
    const trimmed = normalizeTgMessage({
      ...baseMessage,
      text: "  caption  ",
    });
    expect(trimmed.body).toBe("caption");
  });
});
