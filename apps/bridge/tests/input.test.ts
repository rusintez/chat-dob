import { describe, expect, it } from "bun:test";

import {
  DEFAULT_DRAIN_LIMIT,
  DEFAULT_EVENT_LIMIT,
  DEFAULT_MESSAGE_LIMIT,
  MAX_DRAIN_LIMIT,
  MAX_EVENT_LIMIT,
  MAX_MESSAGE_LIMIT,
  parseChatQuery,
  parseDeleteInput,
  parseEditInput,
  parseIdInput,
  parseJsonText,
  parseKindsQuery,
  parseLimitBody,
  parseMediaFileQuery,
  parseQueryLimit,
  parseReactInput,
  parseReadInput,
  parseSendInput,
  parseSinceQuery,
  parseTypingInput,
  parseWebhookInput,
} from "../src/input.ts";

describe("parseQueryLimit", () => {
  it("falls back when raw is missing, blank, or not a number", () => {
    const fallback = DEFAULT_MESSAGE_LIMIT;
    const max = MAX_MESSAGE_LIMIT;
    expect(parseQueryLimit({ raw: undefined, fallback, max })).toBe(fallback);
    expect(parseQueryLimit({ raw: "  ", fallback, max })).toBe(fallback);
    expect(parseQueryLimit({ raw: "abc", fallback, max })).toBe(fallback);
  });

  it("clamps values into range", () => {
    const fallback = DEFAULT_EVENT_LIMIT;
    const max = MAX_EVENT_LIMIT;
    expect(parseQueryLimit({ raw: "10", fallback, max })).toBe(10);
    expect(parseQueryLimit({ raw: "0", fallback, max })).toBe(1);
    expect(parseQueryLimit({ raw: "-5", fallback, max })).toBe(1);
    expect(parseQueryLimit({ raw: "99999", fallback, max })).toBe(max);
    expect(parseQueryLimit({ raw: "12.9", fallback, max })).toBe(12);
  });

  it("exposes the event default", () => {
    expect(DEFAULT_EVENT_LIMIT).toBe(200);
  });
});

describe("parseSinceQuery", () => {
  it("defaults to zero and floors positive values", () => {
    expect(parseSinceQuery(undefined)).toBe(0);
    expect(parseSinceQuery("")).toBe(0);
    expect(parseSinceQuery("nope")).toBe(0);
    expect(parseSinceQuery("-4")).toBe(0);
    expect(parseSinceQuery("42.8")).toBe(42);
  });
});

describe("parseKindsQuery", () => {
  it("splits a comma list and drops blanks", () => {
    expect(parseKindsQuery("message, connection")).toEqual([
      "message",
      "connection",
    ]);
    expect(parseKindsQuery(" , ")).toBeUndefined();
    expect(parseKindsQuery(undefined)).toBeUndefined();
  });
});

describe("parseChatQuery", () => {
  it("returns null for missing or blank chat", () => {
    expect(parseChatQuery(undefined)).toBeNull();
    expect(parseChatQuery("  ")).toBeNull();
    expect(parseChatQuery(" chat-1 ")).toBe("chat-1");
  });
});

describe("parseJsonText", () => {
  it("accepts valid JSON and rejects empty or invalid text", () => {
    expect(parseJsonText('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseJsonText("")).toEqual({ ok: false });
    expect(parseJsonText("{")).toEqual({ ok: false });
  });
});

describe("message command inputs", () => {
  it("parses send bodies", () => {
    expect(parseSendInput({ to: " chat-1 ", text: "hi" })).toEqual({
      to: "chat-1",
      text: "hi",
    });
    expect(parseSendInput({ to: "chat-1" })).toBeNull();
    expect(parseSendInput({ to: "chat-1", text: "   " })).toBeNull();
    expect(parseSendInput(null)).toBeNull();
    expect(parseSendInput([])).toBeNull();
  });

  it("parses edit and delete bodies", () => {
    expect(parseEditInput({ to: "c", id: "m", text: "new" })).toEqual({
      to: "c",
      id: "m",
      text: "new",
    });
    expect(parseEditInput({ to: "c", text: "new" })).toBeNull();
    expect(parseDeleteInput({ to: "c", id: "m" })).toEqual({
      to: "c",
      id: "m",
    });
    expect(parseDeleteInput({ to: "c" })).toBeNull();
  });

  it("parses react bodies with null, string, blank, or missing emoji", () => {
    expect(parseReactInput({ to: "c", id: "m", emoji: "hi" })).toEqual({
      to: "c",
      id: "m",
      emoji: "hi",
    });
    expect(parseReactInput({ to: "c", id: "m", emoji: null })).toEqual({
      to: "c",
      id: "m",
      emoji: null,
    });
    expect(parseReactInput({ to: "c", id: "m", emoji: "  " })).toEqual({
      to: "c",
      id: "m",
      emoji: null,
    });
    expect(parseReactInput({ to: "c", id: "m" })).toBeNull();
    expect(parseReactInput({ to: "c", id: "m", emoji: 5 })).toBeNull();
  });

  it("parses read and typing bodies", () => {
    expect(parseReadInput({ to: "c" })).toEqual({ to: "c", id: null });
    expect(parseReadInput({ to: "c", id: null })).toEqual({
      to: "c",
      id: null,
    });
    expect(parseReadInput({ to: "c", id: "m" })).toEqual({ to: "c", id: "m" });
    expect(parseReadInput({ to: "c", id: 5 })).toBeNull();
    expect(parseTypingInput({ to: "c", on: true })).toEqual({
      to: "c",
      on: true,
    });
    expect(parseTypingInput({ to: "c", on: "yes" })).toBeNull();
  });
});

describe("webhook inputs", () => {
  it("parses url, secret and optional kinds", () => {
    expect(
      parseWebhookInput({ url: "https://example.com/hook", secret: "s" }),
    ).toEqual({ url: "https://example.com/hook", secret: "s" });
    expect(
      parseWebhookInput({
        url: "https://example.com/hook",
        secret: "s",
        kinds: ["message"],
      }),
    ).toEqual({
      url: "https://example.com/hook",
      secret: "s",
      kinds: ["message"],
    });
  });

  it("rejects bad urls, empty secrets and bad kinds", () => {
    expect(
      parseWebhookInput({ url: "ftp://example.com", secret: "s" }),
    ).toBeNull();
    expect(parseWebhookInput({ url: "not a url", secret: "s" })).toBeNull();
    expect(
      parseWebhookInput({ url: "https://example.com", secret: "" }),
    ).toBeNull();
    expect(
      parseWebhookInput({
        url: "https://example.com",
        secret: "s",
        kinds: "message",
      }),
    ).toBeNull();
    expect(
      parseWebhookInput({
        url: "https://example.com",
        secret: "s",
        kinds: [""],
      }),
    ).toBeNull();
  });

  it("parses delete bodies", () => {
    expect(parseIdInput({ id: "wh-1" })).toEqual({ id: "wh-1" });
    expect(parseIdInput({ id: "" })).toBeNull();
  });
});

describe("parseLimitBody", () => {
  it("defaults on empty or null bodies", () => {
    expect(parseLimitBody("")).toEqual({
      ok: true,
      limit: DEFAULT_DRAIN_LIMIT,
    });
    expect(parseLimitBody("{}")).toEqual({
      ok: true,
      limit: DEFAULT_DRAIN_LIMIT,
    });
    expect(parseLimitBody("null")).toEqual({
      ok: true,
      limit: DEFAULT_DRAIN_LIMIT,
    });
  });

  it("clamps and validates numeric limits", () => {
    expect(parseLimitBody('{"limit":25}')).toEqual({ ok: true, limit: 25 });
    expect(parseLimitBody('{"limit":999}')).toEqual({
      ok: true,
      limit: MAX_DRAIN_LIMIT,
    });
    expect(parseLimitBody('{"limit":0}')).toEqual({ ok: true, limit: 1 });
    expect(parseLimitBody('{"limit":"x"}')).toEqual({ ok: false });
    expect(parseLimitBody("[]")).toEqual({ ok: false });
    expect(parseLimitBody("{")).toEqual({ ok: false });
  });
});

describe("parseMediaFileQuery", () => {
  it("requires both chat and id", () => {
    expect(parseMediaFileQuery({ chat: "c", id: "m" })).toEqual({
      chat: "c",
      id: "m",
    });
    expect(parseMediaFileQuery({ chat: "c", id: undefined })).toBeNull();
    expect(parseMediaFileQuery({ chat: " ", id: "m" })).toBeNull();
  });
});
