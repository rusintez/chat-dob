import { describe, expect, it } from "bun:test";

import {
  DEFAULT_EVENT_LIMIT,
  DEFAULT_MESSAGE_LIMIT,
  MAX_EVENT_LIMIT,
  MAX_MESSAGE_LIMIT,
} from "@rusintez/chat-dob";

import {
  DEFAULT_DRAIN_LIMIT,
  MAX_DRAIN_LIMIT,
  chatsQuerySchema,
  codeBodySchema,
  deleteBodySchema,
  editBodySchema,
  eventLogQuerySchema,
  eventQuerySchema,
  groupBodySchema,
  idBodySchema,
  limitBodySchema,
  mediaFileQuerySchema,
  messageQuerySchema,
  passwordBodySchema,
  phoneBodySchema,
  reactBodySchema,
  readBodySchema,
  sendBodySchema,
  sendMediaBodySchema,
  sessionBodySchema,
  typingBodySchema,
  webhookBodySchema,
} from "../src/schemas.ts";

const parseMessageLimit = (raw: string | undefined) => {
  const input = raw === undefined ? {} : { limit: raw };
  return messageQuerySchema.parse(input).limit;
};

describe("query schemas", () => {
  it("applies and clamps message limits", () => {
    expect(parseMessageLimit(undefined)).toBe(DEFAULT_MESSAGE_LIMIT);
    expect(parseMessageLimit("  ")).toBe(DEFAULT_MESSAGE_LIMIT);
    expect(parseMessageLimit("abc")).toBe(DEFAULT_MESSAGE_LIMIT);
    expect(parseMessageLimit("10")).toBe(10);
    expect(parseMessageLimit("0")).toBe(1);
    expect(parseMessageLimit("-5")).toBe(1);
    expect(parseMessageLimit("99999")).toBe(MAX_MESSAGE_LIMIT);
    expect(parseMessageLimit("12.9")).toBe(12);
    expect(chatsQuerySchema.parse({}).limit).toBe(DEFAULT_MESSAGE_LIMIT);
  });

  it("parses event limits, since, kinds and chat", () => {
    expect(DEFAULT_EVENT_LIMIT).toBe(200);
    const empty = eventQuerySchema.parse({});
    expect(empty).toEqual({
      since: 0,
      limit: DEFAULT_EVENT_LIMIT,
      kinds: undefined,
      chat: null,
    });
    expect(eventQuerySchema.parse({ since: "nope" }).since).toBe(0);
    expect(eventQuerySchema.parse({ since: "-4" }).since).toBe(0);
    expect(eventQuerySchema.parse({ since: "42.8" }).since).toBe(42);
    expect(eventQuerySchema.parse({ limit: "99999" }).limit).toBe(
      MAX_EVENT_LIMIT,
    );
    expect(
      eventQuerySchema.parse({ kinds: "message, connection" }).kinds,
    ).toEqual(["message", "connection"]);
    expect(eventQuerySchema.parse({ kinds: " , " }).kinds).toBeUndefined();
    expect(eventQuerySchema.parse({ chat: " chat-1 " }).chat).toBe("chat-1");
    expect(eventQuerySchema.parse({ chat: "  " }).chat).toBeNull();
    expect(eventLogQuerySchema.parse({ limit: "3" }).limit).toBe(3);
    expect(eventLogQuerySchema.parse({}).limit).toBe(DEFAULT_EVENT_LIMIT);
  });

  it("requires chat and id for media file queries", () => {
    expect(mediaFileQuerySchema.parse({ chat: " c ", id: " m " })).toEqual({
      chat: "c",
      id: "m",
    });
    expect(mediaFileQuerySchema.safeParse({ chat: "c" }).success).toBe(false);
    expect(mediaFileQuerySchema.safeParse({ chat: " ", id: "m" }).success).toBe(
      false,
    );
  });
});

describe("message command schemas", () => {
  it("parses and validates send, edit and delete bodies", () => {
    expect(sendBodySchema.parse({ to: " chat-1 ", text: "hi" })).toEqual({
      to: "chat-1",
      text: "hi",
    });
    expect(sendBodySchema.safeParse({ to: "chat-1" }).success).toBe(false);
    expect(
      sendBodySchema.safeParse({ to: "chat-1", text: "   " }).success,
    ).toBe(false);
    expect(sendBodySchema.safeParse(null).success).toBe(false);
    expect(sendBodySchema.safeParse([]).success).toBe(false);
    expect(editBodySchema.parse({ to: "c", id: "m", text: "new" })).toEqual({
      to: "c",
      id: "m",
      text: "new",
    });
    expect(editBodySchema.safeParse({ to: "c", text: "new" }).success).toBe(
      false,
    );
    expect(deleteBodySchema.parse({ to: "c", id: "m" })).toEqual({
      to: "c",
      id: "m",
    });
    expect(deleteBodySchema.safeParse({ to: "c" }).success).toBe(false);
  });

  it("parses react, read and typing bodies", () => {
    expect(reactBodySchema.parse({ to: "c", id: "m", emoji: "hi" })).toEqual({
      to: "c",
      id: "m",
      emoji: "hi",
    });
    expect(reactBodySchema.parse({ to: "c", id: "m", emoji: null }).emoji).toBe(
      null,
    );
    expect(reactBodySchema.parse({ to: "c", id: "m", emoji: "  " }).emoji).toBe(
      null,
    );
    expect(reactBodySchema.safeParse({ to: "c", id: "m" }).success).toBe(false);
    expect(
      reactBodySchema.safeParse({ to: "c", id: "m", emoji: 5 }).success,
    ).toBe(false);
    expect(readBodySchema.parse({ to: "c" })).toEqual({ to: "c", id: null });
    expect(readBodySchema.parse({ to: "c", id: null })).toEqual({
      to: "c",
      id: null,
    });
    expect(readBodySchema.parse({ to: "c", id: "m" })).toEqual({
      to: "c",
      id: "m",
    });
    expect(readBodySchema.safeParse({ to: "c", id: 5 }).success).toBe(false);
    expect(readBodySchema.safeParse({ to: "c", id: " " }).success).toBe(false);
    expect(typingBodySchema.parse({ to: "c", on: true })).toEqual({
      to: "c",
      on: true,
    });
    expect(typingBodySchema.safeParse({ to: "c", on: "yes" }).success).toBe(
      false,
    );
    expect(idBodySchema.parse({ id: "wh-1" })).toEqual({ id: "wh-1" });
    expect(idBodySchema.safeParse({ id: "" }).success).toBe(false);
  });
});

describe("webhook schema", () => {
  it("normalizes url and trims kinds", () => {
    expect(
      webhookBodySchema.parse({
        url: "https://example.com/hook",
        secret: "s",
      }),
    ).toEqual({ url: "https://example.com/hook", secret: "s" });
    expect(
      webhookBodySchema.parse({
        url: "https://example.com/hook",
        secret: "s",
        kinds: [" message "],
      }),
    ).toEqual({
      url: "https://example.com/hook",
      secret: "s",
      kinds: ["message"],
    });
    expect(
      webhookBodySchema.safeParse({ url: "ftp://example.com", secret: "s" })
        .success,
    ).toBe(false);
    expect(
      webhookBodySchema.safeParse({ url: "not a url", secret: "s" }).success,
    ).toBe(false);
    expect(
      webhookBodySchema.safeParse({ url: "https://example.com", secret: "" })
        .success,
    ).toBe(false);
    expect(
      webhookBodySchema.safeParse({
        url: "https://example.com",
        secret: "s",
        kinds: "message",
      }).success,
    ).toBe(false);
    expect(
      webhookBodySchema.safeParse({
        url: "https://example.com",
        secret: "s",
        kinds: [""],
      }).success,
    ).toBe(false);
  });
});

describe("telegram schemas", () => {
  it("validates login bodies", () => {
    expect(phoneBodySchema.parse({ phone: " +15551234567 " }).phone).toBe(
      "+15551234567",
    );
    expect(phoneBodySchema.safeParse({ phone: "" }).success).toBe(false);
    expect(codeBodySchema.parse({ code: " 12345 " }).code).toBe("12345");
    expect(codeBodySchema.safeParse({ code: " " }).success).toBe(false);
    expect(passwordBodySchema.parse({ password: "s3cret pass" }).password).toBe(
      "s3cret pass",
    );
    expect(passwordBodySchema.safeParse({ password: "" }).success).toBe(false);
    expect(sessionBodySchema.parse({ session: " 1abc " }).session).toBe("1abc");
    expect(sessionBodySchema.safeParse({ session: "  " }).success).toBe(false);
  });

  it("validates group titles and optional description", () => {
    const group = groupBodySchema.parse({
      title: "  chat-dob e2e  ",
      description: " bridge test ",
    });
    expect(group.title).toBe("chat-dob e2e");
    expect(group.description).toBe("bridge test");
    expect(groupBodySchema.safeParse({ title: "x".repeat(129) }).success).toBe(
      false,
    );
    expect(groupBodySchema.safeParse({}).success).toBe(false);
    expect(
      groupBodySchema.parse({ title: "t", description: "  " }).description,
    ).toBeUndefined();
  });

  it("validates media sends", () => {
    const parsed = sendMediaBodySchema.parse({
      to: " tg:-100123 ",
      kind: "photo",
      fileName: "pic.png",
      mime: "image/png",
      dataBase64: "aGVsbG8=",
      caption: "hello",
    });
    expect(parsed).toEqual({
      to: "tg:-100123",
      kind: "photo",
      fileName: "pic.png",
      mime: "image/png",
      dataBase64: "aGVsbG8=",
      caption: "hello",
    });
    expect(
      sendMediaBodySchema.safeParse({
        to: "tg:-100123",
        kind: "sticker",
        dataBase64: "aGVsbG8=",
      }).success,
    ).toBe(false);
    expect(
      sendMediaBodySchema.safeParse({
        to: "tg:-100123",
        kind: "photo",
        dataBase64: "",
      }).success,
    ).toBe(false);
  });
});

describe("limit body schema", () => {
  it("defaults and clamps limits", () => {
    expect(limitBodySchema.parse({})).toBe(DEFAULT_DRAIN_LIMIT);
    expect(limitBodySchema.parse(null)).toBe(DEFAULT_DRAIN_LIMIT);
    expect(limitBodySchema.parse({ limit: null })).toBe(DEFAULT_DRAIN_LIMIT);
    expect(limitBodySchema.parse({ limit: 25 })).toBe(25);
    expect(limitBodySchema.parse({ limit: 999 })).toBe(MAX_DRAIN_LIMIT);
    expect(limitBodySchema.parse({ limit: 0 })).toBe(1);
    expect(limitBodySchema.safeParse({ limit: "x" }).success).toBe(false);
    expect(limitBodySchema.safeParse([]).success).toBe(false);
  });
});
