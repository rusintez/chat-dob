import {
  stringifyMarkdown,
  type Adapter,
  type AdapterPostableMessage,
  type ChatInstance,
  type EmojiValue,
  type FetchOptions,
  type FetchResult,
  type FormattedContent,
  type LockScope,
  type Message,
  type RawMessage,
  type ThreadInfo,
  type UserInfo,
  type WebhookOptions,
} from "chat";

import type { IBridgeClient } from "../core/client.ts";
import { BridgeUnsupportedError } from "../core/errors.ts";
import { verifyWebhook } from "../core/hmac.ts";
import { parseMessagePayload } from "../core/payload.ts";
import type {
  IBridgeCapabilities,
  IBridgeEventRow,
  IBridgeMessageRow,
  IWebhookEventPayload,
} from "../core/types.ts";
import { parseBridgeWebhookBatch } from "./batch.ts";
import { BridgeValidationError } from "./errors.ts";
import {
  createBridgeMessage,
  createBridgeMessageFromRow,
  parseBridgeRawMessage,
  renderBridgeEmoji,
  renderBridgePostableMessage,
} from "./message.ts";
import {
  getChannelIdFromBridgeThreadId,
  decodeBridgeThreadId,
  encodeBridgeThreadId,
  type IBridgeDriver,
  type IBridgeThreadId,
} from "./thread-id.ts";

export type IBridgeChatAdapterOptions = {
  readonly client: IBridgeClient;
  readonly driver: IBridgeDriver;
  readonly bridgeId: string;
  readonly userName?: string | undefined;
  readonly webhookSecret?: string | undefined;
  readonly kinds?: readonly string[] | undefined;
};

const DEFAULT_FETCH_LIMIT = 50;
const MAX_FETCH_LIMIT = 200;
const SIGNATURE_HEADER = "x-chat-dob-signature";

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const readTopicId = (payload: unknown): string | undefined => {
  if (!isRecord(payload)) return undefined;
  const topicId = payload.topicId;
  return typeof topicId === "string" && topicId.length > 0
    ? topicId
    : undefined;
};

const clampFetchLimit = (limit: number | undefined): number => {
  if (limit === undefined || !Number.isFinite(limit))
    return DEFAULT_FETCH_LIMIT;
  return Math.min(Math.max(Math.floor(limit), 1), MAX_FETCH_LIMIT);
};

const parseCursor = (cursor: string | undefined): number | undefined => {
  if (cursor === undefined) return undefined;
  const parsed = Number.parseInt(cursor, 10);
  if (!Number.isFinite(parsed)) {
    throw new BridgeValidationError(`invalid message cursor: ${cursor}`);
  }
  return parsed;
};

const compareMessageRows = (
  a: IBridgeMessageRow,
  b: IBridgeMessageRow,
): number => {
  if (a.ts !== b.ts) return a.ts - b.ts;
  return a.id.localeCompare(b.id);
};

type IMessagePage = {
  readonly rows: readonly IBridgeMessageRow[];
  readonly nextCursor?: string;
};

const selectPage = ({
  candidates,
  limit,
  hasEarlierOrLater,
  direction,
}: {
  readonly candidates: readonly IBridgeMessageRow[];
  readonly limit: number;
  readonly hasEarlierOrLater: boolean;
  readonly direction: "forward" | "backward";
}): IMessagePage => {
  if (direction === "forward") {
    const rows = candidates.slice(0, limit);
    const last = rows[rows.length - 1];
    const more = candidates.length > rows.length || hasEarlierOrLater;
    return more && last ? { rows, nextCursor: String(last.ts) } : { rows };
  }
  const rows = candidates.slice(-limit);
  const first = rows[0];
  const more = candidates.length > rows.length || hasEarlierOrLater;
  return more && first ? { rows, nextCursor: String(first.ts) } : { rows };
};

const isDirectChat = ({
  driver,
  chatId,
}: {
  readonly driver: IBridgeDriver;
  readonly chatId: string;
}): boolean => {
  if (driver === "wa") return !chatId.endsWith("@g.us");
  return !chatId.startsWith("-");
};

export class ChatBridgeAdapter implements Adapter<IBridgeThreadId, unknown> {
  readonly name: string;
  readonly userName: string;
  readonly lockScope: LockScope = "channel";
  private readonly client: IBridgeClient;
  private readonly driver: IBridgeDriver;
  private readonly bridgeId: string;
  private readonly webhookSecret: string | undefined;
  private readonly kinds: readonly string[];
  private chat: ChatInstance | null = null;

  constructor(options: IBridgeChatAdapterOptions) {
    encodeBridgeThreadId({
      driver: options.driver,
      bridgeId: options.bridgeId,
      chatId: "probe",
    });
    this.client = options.client;
    this.driver = options.driver;
    this.bridgeId = options.bridgeId;
    this.name = options.driver;
    this.userName = options.userName ?? "chat-dob";
    this.webhookSecret = options.webhookSecret;
    this.kinds = options.kinds ?? ["message"];
  }

  async initialize(chat: ChatInstance): Promise<void> {
    this.chat = chat;
  }

  encodeThreadId(platformData: IBridgeThreadId): string {
    return encodeBridgeThreadId(platformData);
  }

  decodeThreadId(threadId: string): IBridgeThreadId {
    return decodeBridgeThreadId(threadId);
  }

  channelIdFromThreadId(threadId: string): string {
    return getChannelIdFromBridgeThreadId(threadId);
  }

  async ingest(events: readonly IBridgeEventRow[]): Promise<number> {
    return this.dispatchEvents({ events });
  }

  async handleWebhook(
    request: Request,
    options?: WebhookOptions,
  ): Promise<Response> {
    if (request.method !== "POST") {
      return new Response("method not allowed", { status: 405 });
    }
    const body = await request.text();
    if (!(await this.verifyRequest({ request, body }))) {
      return new Response("invalid signature", { status: 401 });
    }
    const batch = parseJsonBatch(body);
    if (!batch) return new Response("invalid batch", { status: 400 });
    if (batch.bridgeId !== this.bridgeId) {
      return new Response("bridge mismatch", { status: 400 });
    }
    if (batch.driver !== this.driver) {
      return new Response("driver mismatch", { status: 400 });
    }
    const accepted = await this.dispatchEvents({
      events: batch.events,
      waitUntil: options?.waitUntil,
    });
    return Response.json({ ok: true, accepted });
  }

  async postMessage(
    threadId: string,
    message: AdapterPostableMessage,
  ): Promise<RawMessage<unknown>> {
    const thread = this.decodeOwnThread(threadId);
    const text = renderBridgePostableMessage(message);
    const result = await this.client.send({ to: thread.chatId, text });
    return { id: result.id ?? "", raw: result, threadId };
  }

  async editMessage(
    threadId: string,
    messageId: string,
    message: AdapterPostableMessage,
  ): Promise<RawMessage<unknown>> {
    const thread = this.decodeOwnThread(threadId);
    await this.assertCapability("edit");
    const text = renderBridgePostableMessage(message);
    const result = await this.client.edit({
      to: thread.chatId,
      id: messageId,
      text,
    });
    return { id: result.id ?? messageId, raw: result, threadId };
  }

  async deleteMessage(threadId: string, messageId: string): Promise<void> {
    const thread = this.decodeOwnThread(threadId);
    await this.assertCapability("delete");
    await this.client.deleteMessage({ to: thread.chatId, id: messageId });
  }

  async addReaction(
    threadId: string,
    messageId: string,
    emoji: EmojiValue | string,
  ): Promise<void> {
    const thread = this.decodeOwnThread(threadId);
    await this.assertCapability("react");
    await this.client.react({
      to: thread.chatId,
      id: messageId,
      emoji: renderBridgeEmoji(emoji),
    });
  }

  async removeReaction(
    threadId: string,
    messageId: string,
    _emoji: EmojiValue | string,
  ): Promise<void> {
    const thread = this.decodeOwnThread(threadId);
    await this.assertCapability("react");
    await this.client.react({
      to: thread.chatId,
      id: messageId,
      emoji: null,
    });
  }

  async startTyping(threadId: string): Promise<void> {
    const thread = this.decodeOwnThread(threadId);
    await this.assertCapability("typing");
    await this.client.typing({ to: thread.chatId, on: true });
  }

  async endTyping(threadId: string): Promise<void> {
    const thread = this.decodeOwnThread(threadId);
    await this.assertCapability("typing");
    await this.client.typing({ to: thread.chatId, on: false });
  }

  async markAsRead(threadId: string, messageId: string): Promise<void> {
    const thread = this.decodeOwnThread(threadId);
    await this.assertCapability("read");
    await this.client.markRead({ to: thread.chatId, id: messageId });
  }

  async fetchMessages(
    threadId: string,
    options: FetchOptions = {},
  ): Promise<FetchResult<unknown>> {
    const thread = this.decodeOwnThread(threadId);
    const limit = clampFetchLimit(options.limit);
    const rows = await this.client.messages({ chat: thread.chatId, limit });
    const sorted = rows.toSorted(compareMessageRows);
    const cursorTs = parseCursor(options.cursor);
    const direction = options.direction ?? "backward";
    const candidates =
      cursorTs === undefined
        ? sorted
        : sorted.filter((row) =>
            direction === "forward" ? row.ts > cursorTs : row.ts < cursorTs,
          );
    const page = selectPage({
      candidates,
      limit,
      direction,
      hasEarlierOrLater: cursorTs === undefined && sorted.length >= limit,
    });
    const messages = page.rows.map((row) =>
      createBridgeMessageFromRow({ row, threadId, client: this.client }),
    );
    return page.nextCursor === undefined
      ? { messages }
      : { messages, nextCursor: page.nextCursor };
  }

  async fetchThread(threadId: string): Promise<ThreadInfo> {
    const thread = this.decodeOwnThread(threadId);
    return {
      id: threadId,
      channelId: getChannelIdFromBridgeThreadId(threadId),
      isDM: isDirectChat({ driver: thread.driver, chatId: thread.chatId }),
      metadata: {
        driver: thread.driver,
        bridgeId: thread.bridgeId,
        chatId: thread.chatId,
        ...(thread.topicId === undefined ? {} : { topicId: thread.topicId }),
      },
    };
  }

  async getUser(userId: string): Promise<UserInfo | null> {
    if (userId.length === 0) return null;
    return { userId, userName: userId, fullName: userId, isBot: false };
  }

  parseMessage(raw: unknown): Message<unknown> {
    const record = isRecord(raw) ? raw : null;
    const threadId = record?.threadId;
    if (typeof threadId !== "string") {
      throw new BridgeValidationError("invalid raw bridge message");
    }
    this.decodeOwnThread(threadId);
    return parseBridgeRawMessage({ raw, threadId, client: this.client });
  }

  renderFormatted(content: FormattedContent): string {
    return stringifyMarkdown(content);
  }

  private decodeOwnThread(threadId: string): IBridgeThreadId {
    const thread = decodeBridgeThreadId(threadId);
    if (thread.driver !== this.driver) {
      throw new BridgeValidationError(
        `thread id driver ${thread.driver} does not match adapter ${this.driver}`,
      );
    }
    if (thread.bridgeId !== this.bridgeId) {
      throw new BridgeValidationError(
        `thread id bridge ${thread.bridgeId} does not match ${this.bridgeId}`,
      );
    }
    return thread;
  }

  private requireChat(): ChatInstance {
    if (!this.chat) {
      throw new Error("ChatBridgeAdapter.initialize(chat) has not been called");
    }
    return this.chat;
  }

  private async assertCapability(
    feature: keyof IBridgeCapabilities,
  ): Promise<void> {
    const status = await this.client.status();
    if (!status.capabilities[feature]) {
      throw new BridgeUnsupportedError(feature);
    }
  }

  private async verifyRequest({
    request,
    body,
  }: {
    readonly request: Request;
    readonly body: string;
  }): Promise<boolean> {
    if (this.webhookSecret === undefined) return true;
    return verifyWebhook({
      secret: this.webhookSecret,
      body,
      signature: request.headers.get(SIGNATURE_HEADER),
    });
  }

  private threadIdForPayload({
    payload,
    topicId,
  }: {
    readonly payload: IWebhookEventPayload;
    readonly topicId?: string | undefined;
  }): string {
    if (this.driver === "tg" && topicId !== undefined) {
      return encodeBridgeThreadId({
        driver: "tg",
        bridgeId: this.bridgeId,
        chatId: payload.chat,
        topicId,
      });
    }
    return encodeBridgeThreadId({
      driver: this.driver,
      bridgeId: this.bridgeId,
      chatId: payload.chat,
    });
  }

  private async dispatchEvents({
    events,
    waitUntil,
  }: {
    readonly events: readonly IBridgeEventRow[];
    readonly waitUntil?: ((task: Promise<unknown>) => void) | undefined;
  }): Promise<number> {
    const chat = this.requireChat();
    const processOptions: WebhookOptions = waitUntil
      ? { deduplicate: false, waitUntil }
      : { deduplicate: false };
    let accepted = 0;
    await events.reduce<Promise<void>>(async (previous, event) => {
      await previous;
      if (!this.kinds.includes(event.kind)) return;
      const payload = parseMessagePayload(event.payload);
      if (!payload) return;
      const threadId = this.threadIdForPayload({
        payload,
        topicId: readTopicId(event.payload),
      });
      await chat.processMessage(
        this,
        threadId,
        () =>
          Promise.resolve(
            createBridgeMessage({ payload, threadId, client: this.client }),
          ),
        processOptions,
      );
      accepted += 1;
    }, Promise.resolve());
    return accepted;
  }
}

const parseJsonBatch = (body: string) => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  return parseBridgeWebhookBatch(parsed);
};

export const createBridgeChatAdapter = (
  options: IBridgeChatAdapterOptions,
): ChatBridgeAdapter => {
  return new ChatBridgeAdapter(options);
};
