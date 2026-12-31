import { describe, expect, it } from "bun:test";

import { BridgeValidationError } from "../src/chat-sdk/errors.ts";
import {
  getChannelIdFromBridgeThreadId,
  decodeBridgeThreadId,
  encodeBridgeThreadId,
  type IBridgeThreadId,
} from "../src/chat-sdk/thread-id.ts";

describe("bridge thread ids", () => {
  it("roundtrips WhatsApp thread ids and keeps the channel id", () => {
    const thread: IBridgeThreadId = {
      driver: "wa",
      bridgeId: "default",
      chatId: "123@s.whatsapp.net",
    };
    const encoded = encodeBridgeThreadId(thread);
    expect(encoded.startsWith("wa:default:")).toBe(true);
    expect(encoded).not.toContain("@");
    expect(decodeBridgeThreadId(encoded)).toEqual(thread);
    expect(getChannelIdFromBridgeThreadId(encoded)).toBe(encoded);
  });

  it("roundtrips Telegram thread ids with topics", () => {
    const thread: IBridgeThreadId = {
      driver: "tg",
      bridgeId: "default",
      chatId: "-100123",
      topicId: "42",
    };
    const encoded = encodeBridgeThreadId(thread);
    expect(encoded).toBe("tg:default:-100123:42");
    expect(decodeBridgeThreadId(encoded)).toEqual(thread);
    expect(getChannelIdFromBridgeThreadId(encoded)).toBe("tg:default:-100123");
  });

  it("rejects malformed ids", () => {
    expect(() => decodeBridgeThreadId("nope")).toThrow(BridgeValidationError);
    expect(() => decodeBridgeThreadId("wa:default:")).toThrow(
      BridgeValidationError,
    );
    expect(() => decodeBridgeThreadId("wa:default")).toThrow(
      BridgeValidationError,
    );
    expect(() => decodeBridgeThreadId("tg:default:1:2:3")).toThrow(
      BridgeValidationError,
    );
    expect(() =>
      encodeBridgeThreadId({
        driver: "tg",
        bridgeId: "bad:id",
        chatId: "1",
      }),
    ).toThrow(BridgeValidationError);
    expect(() =>
      encodeBridgeThreadId({
        driver: "wa",
        bridgeId: "default",
        chatId: "123",
        topicId: "1",
      }),
    ).toThrow(BridgeValidationError);
  });
});
