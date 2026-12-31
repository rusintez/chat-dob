import { describe, expect, it } from "bun:test";

import { classifyTgError } from "../src/telegram/errors.ts";

describe("telegram error classification", () => {
  it("detects terminal session errors", () => {
    expect(
      classifyTgError(
        new Error("Telegram API error 401: AUTH_KEY_UNREGISTERED"),
      ).kind,
    ).toBe("auth");
    expect(classifyTgError({ text: "SESSION_REVOKED" }).kind).toBe("auth");
    expect(classifyTgError("USER_DEACTIVATED_BAN").kind).toBe("auth");
    expect(classifyTgError("SESSION_EXPIRED").kind).toBe("auth");
  });

  it("detects flood waits and their delay", () => {
    const rpcFlood = Object.assign(
      new Error("Telegram API error 420: FLOOD_WAIT_12"),
      { seconds: 12 },
    );
    expect(classifyTgError(rpcFlood)).toEqual({
      kind: "flood",
      text: rpcFlood.message,
      seconds: 12,
    });
    expect(classifyTgError({ text: "FLOOD_WAIT_%d", seconds: 30 })).toEqual({
      kind: "flood",
      text: "FLOOD_WAIT_%d",
      seconds: 30,
    });
    const fromMessage = classifyTgError(new Error("FLOOD_WAIT_45"));
    expect(fromMessage.kind).toBe("flood");
    expect(fromMessage.seconds).toBe(45);
  });

  it("treats other errors as retryable and truncates text", () => {
    const other = classifyTgError(new Error("network down"));
    expect(other).toEqual({
      kind: "other",
      text: "network down",
      seconds: null,
    });
    const long = classifyTgError("x".repeat(500));
    expect(long.text.length).toBe(300);
    expect(classifyTgError(undefined).text).toBe("unknown error");
  });
});
