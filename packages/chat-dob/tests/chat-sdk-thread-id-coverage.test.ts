import { describe, expect, it } from "bun:test";

import { BridgeValidationError } from "../src/chat-sdk/errors.ts";
import {
  decodeBridgeThreadId,
  encodeBridgeThreadId,
  getChannelIdFromBridgeThreadId,
} from "../src/chat-sdk/thread-id.ts";

describe("bridge thread id coverage", () => {
  it("roundtrips WhatsApp thread ids", () => {
    const encoded = encodeBridgeThreadId({
      driver: "wa",
      bridgeId: "bridge_1.2-x",
      chatId: "123@s.whatsapp.net",
    });
    expect(encoded.startsWith("wa:bridge_1.2-x:")).toBe(true);
    expect(encoded).not.toContain("@");
    expect(decodeBridgeThreadId(encoded)).toEqual({
      driver: "wa",
      bridgeId: "bridge_1.2-x",
      chatId: "123@s.whatsapp.net",
    });
    expect(getChannelIdFromBridgeThreadId(encoded)).toBe(encoded);
  });

  it("roundtrips Telegram thread ids with and without topics", () => {
    const plain = encodeBridgeThreadId({
      driver: "tg",
      bridgeId: "default",
      chatId: "123",
    });
    expect(plain).toBe("tg:default:123");
    expect(decodeBridgeThreadId(plain)).toEqual({
      driver: "tg",
      bridgeId: "default",
      chatId: "123",
    });
    expect(getChannelIdFromBridgeThreadId(plain)).toBe(plain);

    const topic = encodeBridgeThreadId({
      driver: "tg",
      bridgeId: "default",
      chatId: "-100123",
      topicId: "42",
    });
    expect(topic).toBe("tg:default:-100123:42");
    expect(decodeBridgeThreadId(topic)).toEqual({
      driver: "tg",
      bridgeId: "default",
      chatId: "-100123",
      topicId: "42",
    });
    expect(getChannelIdFromBridgeThreadId(topic)).toBe("tg:default:-100123");
  });

  it("rejects invalid bridge ids on encode and decode", () => {
    expect(() =>
      encodeBridgeThreadId({
        driver: "wa",
        bridgeId: "",
        chatId: "123",
      }),
    ).toThrow(BridgeValidationError);
    expect(() =>
      encodeBridgeThreadId({
        driver: "tg",
        bridgeId: "bad id",
        chatId: "123",
      }),
    ).toThrow(BridgeValidationError);
    expect(() => decodeBridgeThreadId("wa:bad id:MQ")).toThrow(
      BridgeValidationError,
    );
  });

  it("rejects invalid WhatsApp thread ids on encode", () => {
    expect(() =>
      encodeBridgeThreadId({
        driver: "wa",
        bridgeId: "default",
        chatId: "",
      }),
    ).toThrow("invalid chat id: empty");
    expect(() =>
      encodeBridgeThreadId({
        driver: "wa",
        bridgeId: "default",
        chatId: "123",
        topicId: "1",
      }),
    ).toThrow("wa thread ids do not support topics");
  });

  it("rejects invalid Telegram segments on encode", () => {
    expect(() =>
      encodeBridgeThreadId({
        driver: "tg",
        bridgeId: "default",
        chatId: "",
      }),
    ).toThrow(BridgeValidationError);
    expect(() =>
      encodeBridgeThreadId({
        driver: "tg",
        bridgeId: "default",
        chatId: "1:2",
      }),
    ).toThrow(BridgeValidationError);
    expect(() =>
      encodeBridgeThreadId({
        driver: "tg",
        bridgeId: "default",
        chatId: "123",
        topicId: "",
      }),
    ).toThrow(BridgeValidationError);
    expect(() =>
      encodeBridgeThreadId({
        driver: "tg",
        bridgeId: "default",
        chatId: "123",
        topicId: "1:2",
      }),
    ).toThrow(BridgeValidationError);
  });

  it("rejects malformed thread ids on decode", () => {
    expect(() => decodeBridgeThreadId("nope")).toThrow(
      "unknown thread id driver: nope",
    );
    expect(() => decodeBridgeThreadId("wa:default")).toThrow(
      "malformed thread id: wa:default",
    );
    expect(() => decodeBridgeThreadId("wa:default:MQ:extra")).toThrow(
      "invalid wa thread id: expected 3 parts",
    );
    expect(() => decodeBridgeThreadId("wa:default:")).toThrow(
      "invalid thread id: empty chat segment",
    );
    expect(() => decodeBridgeThreadId("wa:default:!!!")).toThrow(
      "invalid base64url chat id: !!!",
    );
    expect(() => decodeBridgeThreadId("tg:default:")).toThrow(
      "invalid chat id",
    );
    expect(() => decodeBridgeThreadId("tg:default:1:")).toThrow(
      "invalid topic id",
    );
    expect(() => decodeBridgeThreadId("tg:default:1:2:3")).toThrow(
      "invalid tg thread id: too many parts",
    );
  });
});
