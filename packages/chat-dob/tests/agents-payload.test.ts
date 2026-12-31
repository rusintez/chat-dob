import { describe, expect, it } from "bun:test";

import { extractAssistantText } from "../src/agents/answer.ts";
import {
  formatBridgeMessageText,
  isInboundBridgeMessage,
  parseBridgeWebhookBatch,
} from "../src/agents/payload.ts";
import type { IWebhookEventPayload } from "../src/core/types.ts";

const PAYLOAD: IWebhookEventPayload = {
  id: "m1",
  chat: "c1",
  ts: 1,
  fromMe: false,
  sender: "s1",
  kind: "text",
  body: "hello",
  sentByBridge: false,
};

describe("agents payload helpers", () => {
  it("skips echoes but keeps user-authored messages", () => {
    expect(isInboundBridgeMessage(PAYLOAD)).toBe(true);
    expect(
      isInboundBridgeMessage({
        ...PAYLOAD,
        fromMe: true,
        sentByBridge: false,
      }),
    ).toBe(true);
    expect(
      isInboundBridgeMessage({ ...PAYLOAD, fromMe: true, sentByBridge: true }),
    ).toBe(false);
  });

  it("formats text and non-text messages", () => {
    expect(formatBridgeMessageText(PAYLOAD)).toBe("hello");
    expect(
      formatBridgeMessageText({ ...PAYLOAD, kind: "image", body: "caption" }),
    ).toBe("caption");
    expect(
      formatBridgeMessageText({ ...PAYLOAD, kind: "image", body: "" }),
    ).toBe("[image]");
  });

  it("parses webhook batches and rejects malformed ones", () => {
    const row = {
      seq: 1,
      ts: 1,
      kind: "message",
      chat: "c1",
      sender: "s1",
      summary: "message: hello",
      payload: PAYLOAD,
    };
    const batch = parseBridgeWebhookBatch({
      bridgeId: "default",
      driver: "wa",
      events: [row],
    });
    expect(batch?.events).toHaveLength(1);
    expect(parseBridgeWebhookBatch({ bridgeId: "default" })).toBeNull();
    expect(
      parseBridgeWebhookBatch({
        bridgeId: "default",
        driver: "wa",
        events: [{ seq: "bad" }],
      }),
    ).toBeNull();
  });

  it("extracts assistant text from model messages", () => {
    expect(extractAssistantText(undefined)).toBe("");
    expect(
      extractAssistantText([
        { role: "assistant", content: [{ type: "text", text: "hello" }] },
        { role: "user", content: [{ type: "text", text: "ignored" }] },
        {
          role: "assistant",
          content: [
            { type: "thinking", text: "hidden" },
            { type: "text", text: "world" },
          ],
        },
      ]),
    ).toBe("hello\nworld");
  });
});
