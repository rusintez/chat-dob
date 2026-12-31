import {
  AssistantEntry,
  createRegistry,
  Harness,
  type AgentChange,
  type Conversation,
  type HarnessOptions,
  type ModelRef,
  type Registry,
  type Storage,
  type Wake,
} from "@earendil-works/pi-durable";
import type { Models } from "@earendil-works/pi-ai";

import type { IBridgeClient } from "../core/client.ts";
import { parseMessagePayload } from "../core/payload.ts";
import type { IBridgeEventRow } from "../core/types.ts";
import { extractAssistantText } from "./answer.ts";
import type { IBridgeInbox } from "./inbox.ts";
import { formatBridgeMessageText, isInboundBridgeMessage } from "./payload.ts";
import { createBridgeExtension } from "./tools.ts";

type IBridgeHarnessInstance = Awaited<ReturnType<typeof Harness.open>>;

/** Chord context type derived from the installed Harness signature. */
export type IBridgeHarnessContext = Parameters<typeof Harness.open>[2];

type INoopTelemetrySpan = {
  startSpan<T>(
    options: unknown,
    callback: (span: unknown) => T | Promise<T>,
  ): Promise<T>;
  addLink(): void;
  addEvent(): void;
  setAttributes(): void;
  setStatus(): void;
};

const noopSpan: INoopTelemetrySpan = {
  startSpan<T>(
    _options: unknown,
    callback: (span: unknown) => T | Promise<T>,
  ): Promise<T> {
    return Promise.resolve(callback(noopSpan));
  },
  addLink: () => undefined,
  addEvent: () => undefined,
  setAttributes: () => undefined,
  setStatus: () => undefined,
};

/** Minimal non-cancelling context for hosts that do not build a Chord context. */
export const BRIDGE_BACKGROUND_CONTEXT = {
  abortSignal: undefined,
  telemetry: noopSpan,
  value: () => undefined,
  toString: () => "[chat-dob BRIDGE_BACKGROUND_CONTEXT]",
} as unknown as IBridgeHarnessContext;

export type IBridgeHarnessOptions = {
  readonly storage: Storage;
  readonly models: Models;
  readonly client: IBridgeClient;
  readonly registry?: Registry | undefined;
  readonly inbox?: IBridgeInbox | undefined;
  readonly model?: ModelRef | undefined;
  readonly instructions?: string | undefined;
  readonly includeTools?: boolean | undefined;
  readonly context?: IBridgeHarnessContext | undefined;
  readonly onWake?: ((wake: Wake) => void) | undefined;
};

export type IBridgePollOptions = {
  readonly limit?: number | undefined;
};

export type IBridgePollResult = {
  readonly delivered: number;
  readonly cursor: number;
};

export type IBridgeHarness = {
  readonly harness: IBridgeHarnessInstance;
  readonly root: Conversation;
  readonly context: IBridgeHarnessContext;
  deliver(events: readonly IBridgeEventRow[]): Promise<number>;
  poll(options?: IBridgePollOptions): Promise<IBridgePollResult>;
  close(): Promise<void>;
};

const readSettledAnswer = async ({
  root,
  settled,
  context,
}: {
  readonly root: Conversation;
  readonly settled: Awaited<
    ReturnType<Awaited<ReturnType<Conversation["submit"]>>["wait"]>
  >;
  readonly context: IBridgeHarnessContext;
}): Promise<string> => {
  if (settled.status !== "done" || settled.type !== "input") return "";
  const entry = await root.commit(
    (tx) => tx.entry(AssistantEntry, settled.answer),
    context,
  );
  return extractAssistantText(entry?.model);
};

const deliverBridgeEvents = async ({
  events,
  root,
  client,
  context,
}: {
  readonly events: readonly IBridgeEventRow[];
  readonly root: Conversation;
  readonly client: IBridgeClient;
  readonly context: IBridgeHarnessContext;
}): Promise<number> => {
  let delivered = 0;
  await events.reduce<Promise<void>>(async (previous, event) => {
    await previous;
    if (event.kind !== "message") return;
    const payload = parseMessagePayload(event.payload);
    if (!payload || !isInboundBridgeMessage(payload)) return;
    const submission = await root.submit(
      { type: "input", content: formatBridgeMessageText(payload) },
      context,
    );
    const settled = await submission.wait(context);
    const answer = await readSettledAnswer({ root, settled, context });
    if (answer.length > 0) {
      await client.send({ to: payload.chat, text: answer });
    }
    delivered += 1;
  }, Promise.resolve());
  return delivered;
};

export const createBridgeHarness = async (
  options: IBridgeHarnessOptions,
): Promise<IBridgeHarness> => {
  const context = options.context ?? BRIDGE_BACKGROUND_CONTEXT;
  const registry = options.registry ?? createRegistry();
  if (options.includeTools !== false) {
    registry.install(createBridgeExtension({ client: options.client }));
  }
  const harnessOptions: HarnessOptions = {
    models: options.models,
    registry,
    ...(options.onWake === undefined ? {} : { onWake: options.onWake }),
  };
  const harness = await Harness.open(options.storage, harnessOptions, context);
  const agent: AgentChange = {
    ...(options.model === undefined ? {} : { model: options.model }),
    ...(options.instructions === undefined
      ? {}
      : { instructions: options.instructions }),
  };
  const root = await harness.root(context, { agent });
  const inbox = options.inbox;
  const deliver = (events: readonly IBridgeEventRow[]) =>
    deliverBridgeEvents({ events, root, client: options.client, context });
  const poll = async (
    pollOptions: IBridgePollOptions = {},
  ): Promise<IBridgePollResult> => {
    if (!inbox) throw new Error("createBridgeHarness requires an inbox");
    const page = await inbox.poll({
      client: options.client,
      ...(pollOptions.limit === undefined ? {} : { limit: pollOptions.limit }),
    });
    const delivered = await deliver(page.events);
    inbox.ack(page.cursor);
    return { delivered, cursor: page.cursor };
  };
  return {
    harness,
    root,
    context,
    deliver,
    poll,
    close: () => harness.close(context),
  };
};
