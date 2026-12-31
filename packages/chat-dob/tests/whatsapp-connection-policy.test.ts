import { describe, expect, it } from "bun:test";

import {
  decideClose,
  decideWatchdog,
  describeError,
  parsePositiveInt,
  getRetryDelayMs,
  getStatusCode,
} from "../src/whatsapp/connection-policy.ts";

describe("getStatusCode", () => {
  it("reads a direct statusCode", () => {
    expect(getStatusCode({ statusCode: 428 })).toBe(428);
  });

  it("reads a Boom output statusCode", () => {
    expect(getStatusCode({ output: { statusCode: 515 } })).toBe(515);
  });

  it("returns undefined for non-objects and missing codes", () => {
    expect(getStatusCode(null)).toBeUndefined();
    expect(getStatusCode("boom")).toBeUndefined();
    expect(getStatusCode({ output: {} })).toBeUndefined();
  });
});

describe("decideClose", () => {
  it("stops on terminal status codes", () => {
    for (const code of [401, 403, 405, 411, 440]) {
      expect(decideClose(code)).toBe("stop");
    }
  });

  it("restarts on 515 and retries everything else", () => {
    expect(decideClose(515)).toBe("restart");
    expect(decideClose(428)).toBe("retry");
    expect(decideClose(undefined)).toBe("retry");
  });
});

describe("generic policy helpers", () => {
  it("backs off exponentially up to the cap", () => {
    expect(getRetryDelayMs({ failures: 1, baseMs: 3_000, maxMs: 60_000 })).toBe(
      3_000,
    );
    expect(getRetryDelayMs({ failures: 3, baseMs: 3_000, maxMs: 60_000 })).toBe(
      12_000,
    );
    expect(
      getRetryDelayMs({ failures: 20, baseMs: 3_000, maxMs: 60_000 }),
    ).toBe(60_000);
  });

  it("reconnects a stale open socket", () => {
    const base = {
      phase: "open" as const,
      now: 200_000,
      lastActivityAt: 100_000,
      connectingSince: null,
      staleOpenMs: 90_000,
      connectTimeoutMs: 45_000,
    };
    expect(decideWatchdog(base)).toBe("reconnect");
    expect(decideWatchdog({ ...base, lastActivityAt: 150_000 })).toBe("none");
    expect(decideWatchdog({ ...base, lastActivityAt: 0 })).toBe("none");
  });

  it("formats errors and parses positive ints", () => {
    expect(describeError(new Error("boom"))).toBe("boom");
    expect(describeError("plain")).toBe("plain");
    expect(describeError({ code: 428 })).toBe('{"code":428}');
    expect(parsePositiveInt("15000", 30_000)).toBe(15_000);
    expect(parsePositiveInt(undefined, 30_000)).toBe(30_000);
    expect(parsePositiveInt("0", 30_000)).toBe(30_000);
  });
});
