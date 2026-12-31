import { describe, expect, it } from "bun:test";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxThinking,
} from "@earendil-works/pi-ai/providers/faux";
import { MemoryStorage, createRegistry } from "@earendil-works/pi-durable";

import type { IBridgeClient } from "../src/core/client.ts";
import {
  NO_CAPABILITIES,
  type IBridgeEventRow,
  type IBridgeStatus,
  type IWebhookEventPayload,
} from "../src/core/types.ts";
import {
  BRIDGE_BACKGROUND_CONTEXT,
  createBridgeHarness,
} from "../src/agents/harness.ts";
import { createBridgeInbox } from "../src/agents/inbox.ts";
import { createFakeSql } from "./fake-sql.ts";

const STATUS: IBridgeStatus = {
  driver: "wa",
  running: true,
  phase: "open",
  healthy: true,
  paired: true,
  qr: null,
  alarmAt: null,
  boots: 1,
  opens: 1,
  disconnects: 0,
  lastCloseCode: null,
  sockets: 1,
  alarms: 0,
  messages: 0,
  lastOpenAt: null,
  lastMessageAt: null,
  lastFrameAt: null,
  connectedAt: null,
  historyProgress: null,
  lastError: null,
  media: { pending: 0, running: 0, done: 0, error: 0 },
  capabilities: NO_CAPABILITIES,
  events: [],
};

const createFakeClient = (overrides: Partial<IBridgeClient> = {}) => {
  return {
    status: async () => STATUS,
    start: async () => STATUS,
    stop: async () => STATUS,
    logout: async () => STATUS,
    messages: async () => [],
    chats: async () => [],
    events: async () => ({ events: [], cursor: 0, hasMore: false }),
    eventLog: async () => [],
    send: async () => ({ id: "out-1" }),
    edit: async () => ({ id: "edit-1" }),
    deleteMessage: async () => ({ ok: true }),
    react: async () => ({ ok: true }),
    markRead: async () => ({ ok: true }),
    typing: async () => ({ ok: true }),
    media: async () => [],
    mediaStats: async () => [],
    mediaFile: async () => new Response(""),
    listWebhooks: async () => [],
    subscribe: async () => ({
      id: "w1",
      url: "https://example.test/hook",
      kinds: [],
      cursor: 0,
      attempts: 0,
      nextAttemptAt: null,
      lastAttemptAt: null,
      lastError: null,
      createdAt: 0,
    }),
    unsubscribe: async () => ({ ok: true }),
    ...overrides,
  };
};

const createMessagePayload = (
  overrides: Partial<IWebhookEventPayload> = {},
): IWebhookEventPayload => {
  return {
    id: "m1",
    chat: "c1",
    ts: 1,
    fromMe: false,
    sender: "s1",
    kind: "text",
    body: "hello",
    sentByBridge: false,
    ...overrides,
  };
};

const createMessageEvent = (
  overrides: Partial<IWebhookEventPayload> = {},
): IBridgeEventRow => {
  const payload = createMessagePayload(overrides);
  return {
    seq: 1,
    ts: 1_000,
    kind: "message",
    chat: payload.chat,
    sender: payload.sender,
    summary: "message: hello",
    payload,
  };
};

const createFauxModels = () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();
  return {
    faux,
    models,
    modelRef: { provider: model.provider, modelId: model.id },
  };
};

const createSendingClient = (sent: unknown[]) => {
  return createFakeClient({
    send: async (args) => {
      sent.push(args);
      return { id: "out-1" };
    },
  });
};

describe("BRIDGE_BACKGROUND_CONTEXT", () => {
  it("exposes a non-cancelling no-op telemetry context", async () => {
    expect(BRIDGE_BACKGROUND_CONTEXT.abortSignal).toBeUndefined();
    expect(BRIDGE_BACKGROUND_CONTEXT.toString()).toBe(
      "[chat-dob BRIDGE_BACKGROUND_CONTEXT]",
    );
    expect(
      BRIDGE_BACKGROUND_CONTEXT.value<unknown>({ token: Symbol("test") }),
    ).toBeUndefined();

    const calls: string[] = [];
    const result = await BRIDGE_BACKGROUND_CONTEXT.telemetry.startSpan(
      { name: "test-span" },
      (span) => {
        span.addLink({ context: BRIDGE_BACKGROUND_CONTEXT.telemetry });
        span.addEvent("event", { ok: true });
        span.setAttributes({ ok: true });
        span.setStatus({ status: "ok" });
        calls.push("ran");
        return "callback-result";
      },
    );

    expect(result).toBe("callback-result");
    expect(calls).toEqual(["ran"]);
  });
});

describe("createBridgeHarness coverage", () => {
  it("creates a harness with tools, model, instructions and wake hook", async () => {
    const setup = createFauxModels();
    setup.faux.setResponses([fauxAssistantMessage("ok")]);
    const registry = createRegistry();
    const harness = await createBridgeHarness({
      storage: new MemoryStorage(),
      models: setup.models,
      registry,
      client: createFakeClient(),
      model: setup.modelRef,
      instructions: "keep answers short",
      onWake: () => undefined,
    });

    expect(registry.snapshot().extension("chat-dob-bridge")).toBeDefined();
    expect(harness.context).toBe(BRIDGE_BACKGROUND_CONTEXT);
    const agent = await harness.root.agent(harness.context);
    expect(agent.model).toEqual(setup.modelRef);
    expect(agent.instructions).toBe("keep answers short");
    await harness.close();
  });

  it("delivers inbound messages and sends the assistant answer", async () => {
    const setup = createFauxModels();
    setup.faux.setResponses([fauxAssistantMessage("hello back")]);
    const sent: unknown[] = [];
    const harness = await createBridgeHarness({
      storage: new MemoryStorage(),
      models: setup.models,
      client: createSendingClient(sent),
      model: setup.modelRef,
      includeTools: false,
    });

    const delivered = await harness.deliver([createMessageEvent()]);

    expect(delivered).toBe(1);
    expect(sent).toEqual([{ to: "c1", text: "hello back" }]);
    await harness.close();
  });

  it("skips replies for answers without assistant text", async () => {
    const setup = createFauxModels();
    setup.faux.setResponses([
      fauxAssistantMessage([fauxThinking("not shown")]),
    ]);
    const sent: unknown[] = [];
    const harness = await createBridgeHarness({
      storage: new MemoryStorage(),
      models: setup.models,
      client: createSendingClient(sent),
      model: setup.modelRef,
      includeTools: false,
    });

    const delivered = await harness.deliver([createMessageEvent()]);

    expect(delivered).toBe(1);
    expect(sent).toHaveLength(0);
    await harness.close();
  });

  it("skips replies when the run does not settle with input", async () => {
    const setup = createFauxModels();
    setup.faux.setResponses([
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "boom" }),
    ]);
    const sent: unknown[] = [];
    const harness = await createBridgeHarness({
      storage: new MemoryStorage(),
      models: setup.models,
      client: createSendingClient(sent),
      model: setup.modelRef,
      includeTools: false,
    });

    const delivered = await harness.deliver([createMessageEvent()]);

    expect(delivered).toBe(1);
    expect(sent).toHaveLength(0);
    await harness.close();
  });

  it("skips events with invalid or echo payloads", async () => {
    const sent: unknown[] = [];
    const harness = await createBridgeHarness({
      storage: new MemoryStorage(),
      models: createModels(),
      client: createSendingClient(sent),
      includeTools: false,
    });
    const invalid = {
      ...createMessageEvent(),
      payload: { id: 1 },
    };
    const missing = { ...createMessageEvent(), payload: null };
    const echo = createMessageEvent({ fromMe: true, sentByBridge: true });

    const delivered = await harness.deliver([invalid, missing, echo]);

    expect(delivered).toBe(0);
    expect(sent).toHaveLength(0);
    await harness.close();
  });

  it("requires an inbox when polling", async () => {
    const harness = await createBridgeHarness({
      storage: new MemoryStorage(),
      models: createModels(),
      client: createFakeClient(),
      includeTools: false,
    });

    await expect(harness.poll()).rejects.toThrow(
      "createBridgeHarness requires an inbox",
    );
    await harness.close();
  });

  it("polls with an optional limit and acks the returned cursor", async () => {
    const sql = createFakeSql();
    const inbox = createBridgeInbox({ sql });
    const calls: unknown[] = [];
    const client = createFakeClient({
      events: async (args) => {
        calls.push(args);
        return { events: [], cursor: 11, hasMore: false };
      },
    });
    const harness = await createBridgeHarness({
      storage: new MemoryStorage(),
      models: createModels(),
      client,
      inbox,
      includeTools: false,
    });

    const first = await harness.poll();
    expect(first).toEqual({ delivered: 0, cursor: 11 });
    expect(inbox.cursor()).toBe(11);

    const second = await harness.poll({ limit: 4 });
    expect(second).toEqual({ delivered: 0, cursor: 11 });
    expect(calls).toEqual([
      { since: 0, kinds: ["message"] },
      { since: 11, kinds: ["message"], limit: 4 },
    ]);
    await harness.close();
  });
});
