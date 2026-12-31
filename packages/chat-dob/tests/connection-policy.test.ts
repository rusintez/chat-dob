import { describe, expect, it } from "bun:test";

import {
  decideWatchdog,
  describeError,
  parsePositiveInt,
  getRetryDelayMs,
  getStatusCode,
} from "../src/core/connection-policy.ts";
import { parseMessagePayload, parseMessageRef } from "../src/core/payload.ts";

describe("connection policy", () => {
  it("reconnects a stale open socket", () => {
    expect(
      decideWatchdog({
        phase: "open",
        now: 100_000,
        lastActivityAt: 1_000,
        connectingSince: null,
        staleOpenMs: 90_000,
        connectTimeoutMs: 45_000,
      }),
    ).toBe("reconnect");
    expect(
      decideWatchdog({
        phase: "open",
        now: 50_000,
        lastActivityAt: 1_000,
        connectingSince: null,
        staleOpenMs: 90_000,
        connectTimeoutMs: 45_000,
      }),
    ).toBe("none");
  });

  it("reconnects a stuck connect attempt but leaves pairing alone", () => {
    expect(
      decideWatchdog({
        phase: "connecting",
        now: 50_000,
        lastActivityAt: 0,
        connectingSince: 1_000,
        staleOpenMs: 90_000,
        connectTimeoutMs: 45_000,
      }),
    ).toBe("reconnect");
    expect(
      decideWatchdog({
        phase: "pairing",
        now: 500_000,
        lastActivityAt: 0,
        connectingSince: 1_000,
        staleOpenMs: 90_000,
        connectTimeoutMs: 45_000,
      }),
    ).toBe("none");
  });

  it("backs off exponentially with a cap", () => {
    expect(getRetryDelayMs({ failures: 1, baseMs: 3_000, maxMs: 60_000 })).toBe(
      3_000,
    );
    expect(getRetryDelayMs({ failures: 3, baseMs: 3_000, maxMs: 60_000 })).toBe(
      12_000,
    );
    expect(
      getRetryDelayMs({ failures: 50, baseMs: 3_000, maxMs: 60_000 }),
    ).toBe(60_000);
  });

  it("parses positive ints and describes errors", () => {
    expect(parsePositiveInt("60", 30)).toBe(60);
    expect(parsePositiveInt("0", 30)).toBe(30);
    expect(parsePositiveInt(undefined, 30)).toBe(30);
    expect(describeError(new Error("boom"))).toBe("boom");
    expect(describeError("text")).toBe("text");
    expect(getStatusCode({ output: { statusCode: 401 } })).toBe(401);
  });
});

describe("payload parsing", () => {
  it("accepts a complete message payload", () => {
    const payload = {
      id: "m1",
      chat: "c",
      ts: 10,
      fromMe: false,
      sender: "s",
      kind: "text",
      body: "hi",
      sentByBridge: true,
    };
    expect(parseMessagePayload(payload)).toEqual(payload);
  });

  it("rejects malformed payloads and reads refs safely", () => {
    expect(parseMessagePayload(null)).toBeNull();
    expect(parseMessagePayload({ id: 1 })).toBeNull();
    expect(parseMessageRef({ chat: "c", id: "m", sentByBridge: true })).toEqual(
      {
        chat: "c",
        id: "m",
        sentByBridge: true,
      },
    );
    expect(parseMessageRef("bad")).toEqual({
      chat: null,
      id: null,
      sentByBridge: false,
    });
  });
});
