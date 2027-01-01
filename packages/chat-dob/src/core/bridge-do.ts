import { DurableObject } from "cloudflare:workers";

import {
  decideWatchdog,
  describeError,
  parsePositiveInt,
  getRetryDelayMs,
} from "./connection-policy.ts";
import { flushWebhooks } from "./delivery.ts";
import { BridgeUnsupportedError } from "./errors.ts";
import type { ISql } from "./sql.ts";
import {
  bumpMeta,
  countMessages,
  createWebhook,
  exportMediaGroups,
  exportMessageGroups,
  getMediaRecord,
  getMediaRow,
  getMeta,
  initBridgeSchema,
  insertEvents,
  insertMedia,
  insertMessages,
  listLatestEvents,
  listLatestMessages,
  listChats,
  listEventsPage,
  listMedia,
  listWebhooks,
  markMediaDone,
  markMediaError,
  mediaConversionStats,
  getMediaCounts,
  getMediaKindStats,
  getMetaNumber,
  getMetaNumberOrNull,
  removeWebhook,
  setMediaConversion,
  setMeta,
  setMetaIfChanged,
  upsertChats,
} from "./store.ts";
import {
  NO_CAPABILITIES,
  type IBridgeCapabilities,
  type IBridgeChatRow,
  type IBridgeCorpusGroupCursor,
  type IBridgeCorpusMediaGroupsPage,
  type IBridgeCorpusMessageGroupsPage,
  type IBridgeEnv,
  type IBridgeEventDraft,
  type IBridgeEventRow,
  type IBridgeEventsPage,
  type IBridgeMediaConversionCount,
  type IBridgeMediaDraft,
  type IBridgeMediaKindCount,
  type IBridgeMediaRow,
  type IBridgeMediaStored,
  type IBridgeMessageRow,
  type IBridgeOk,
  type IBridgePhase,
  type IBridgeSendResult,
  type IBridgeStatus,
  type IBridgeSubscribeInput,
  type IBridgeWebhookRow,
} from "./types.ts";

const DEFAULT_ALARM_MS = 30_000;
const DEFAULT_RECONNECT_MS = 3_000;
const DEFAULT_STALE_OPEN_MS = 90_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 45_000;
const MAX_RECONNECT_MS = 60_000;
const WATCHDOG_RESET_MS = 1_000;
const MAX_EVENTS = 50;

export type IBridgeBatch = {
  readonly events?: readonly IBridgeEventDraft[] | undefined;
  readonly rows?: readonly IBridgeMessageRow[] | undefined;
  readonly chats?: readonly { id: string; name: string | null }[] | undefined;
  readonly media?: readonly IBridgeMediaDraft[] | undefined;
};

export type IBridgeEventsArgs = {
  readonly since?: number | undefined;
  readonly limit?: number | undefined;
  readonly kinds?: readonly string[] | undefined;
  readonly chat?: string | null | undefined;
};

/** One Durable Object per bridge: socket supervision, SQLite log, webhook outbox. */
export abstract class BridgeDO<
  TEnv extends IBridgeEnv = IBridgeEnv,
> extends DurableObject<TEnv> {
  protected abstract readonly driverName: string;
  protected readonly sql: ISql;
  protected running: boolean;
  protected phase: IBridgePhase;
  protected failures = 0;
  protected qr: string | null = null;
  protected connectedAt: number | null = null;
  protected historyProgress: number | null = null;
  protected lastError: string | null = null;
  protected alarmCount = 0;
  protected readonly logLines: string[] = [];
  protected connecting: Promise<void> | null = null;
  protected connectingSince: number | null = null;

  constructor(ctx: DurableObjectState, env: TEnv) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    initBridgeSchema(this.sql);
    setMetaIfChanged({
      sql: this.sql,
      key: "messages_total",
      value: String(countMessages(this.sql)),
    });
    this.running = getMeta({ sql: this.sql, key: "running" }) === "1";
    this.phase = this.running ? "reconnecting" : "stopped";
    this.lastError = getMeta({ sql: this.sql, key: "last_error" }) || null;
    this.alarmCount = getMetaNumber({ sql: this.sql, key: "alarms" });
    bumpMeta({ sql: this.sql, key: "boots" });
    if (this.running) this.healAlarm(ctx);
  }

  protected abstract connectDriver(): Promise<void>;
  protected abstract closeDriver(): Promise<void>;
  protected abstract logoutDriver(): Promise<void>;
  protected abstract isDriverPaired(): boolean;
  protected abstract isDriverOpen(): boolean;

  protected driverActivityAt(): number {
    return this.connectedAt ?? 0;
  }

  protected driverLastFrameAt(): number | null {
    return null;
  }

  protected driverCapabilities(): IBridgeCapabilities {
    return NO_CAPABILITIES;
  }

  protected async onOpen(): Promise<void> {}

  protected async onAlarm(): Promise<void> {}

  protected healAlarm(ctx: DurableObjectState): void {
    ctx.blockConcurrencyWhile(async () => {
      const alarmAt = await ctx.storage.getAlarm();
      if (alarmAt === null) await this.scheduleAlarm(this.alarmIntervalMs());
    });
  }

  protected alarmIntervalMs(): number {
    return Math.max(
      1_000,
      parsePositiveInt(this.env.BRIDGE_ALARM_INTERVAL_MS, DEFAULT_ALARM_MS),
    );
  }

  protected reconnectBaseMs(): number {
    return Math.max(
      1_000,
      parsePositiveInt(
        this.env.BRIDGE_RECONNECT_DELAY_MS,
        DEFAULT_RECONNECT_MS,
      ),
    );
  }

  protected retryDelay(): number {
    return getRetryDelayMs({
      failures: Math.max(1, this.failures),
      baseMs: this.reconnectBaseMs(),
      maxMs: MAX_RECONNECT_MS,
    });
  }

  protected staleOpenMs(): number {
    return Math.max(
      1_000,
      parsePositiveInt(this.env.BRIDGE_STALE_OPEN_MS, DEFAULT_STALE_OPEN_MS),
    );
  }

  protected connectTimeoutMs(): number {
    return Math.max(
      1_000,
      parsePositiveInt(
        this.env.BRIDGE_CONNECT_TIMEOUT_MS,
        DEFAULT_CONNECT_TIMEOUT_MS,
      ),
    );
  }

  protected watchdogAction(now: number): "none" | "reconnect" {
    return decideWatchdog({
      phase: this.phase,
      now,
      lastActivityAt: this.driverActivityAt(),
      connectingSince: this.connectingSince,
      staleOpenMs: this.staleOpenMs(),
      connectTimeoutMs: this.connectTimeoutMs(),
    });
  }

  protected async scheduleAlarm(delayMs: number): Promise<void> {
    if (!this.running) return;
    await this.ctx.storage.setAlarm(Date.now() + Math.max(1_000, delayMs));
  }

  protected record(text: string): void {
    const line = `${new Date().toISOString().slice(11, 19)} ${text}`;
    this.logLines.push(line);
    if (this.logLines.length > MAX_EVENTS) this.logLines.shift();
  }

  protected recordError(prefix: string, error: unknown): void {
    const text = `${prefix}: ${describeError(error)}`;
    this.lastError = text;
    setMetaIfChanged({
      sql: this.sql,
      key: "last_error",
      value: text.slice(0, 500),
    });
    this.record(text);
  }

  protected clearLastError(): void {
    if (this.lastError === null) return;
    this.lastError = null;
    setMetaIfChanged({ sql: this.sql, key: "last_error", value: "" });
  }

  protected setRunning(running: boolean): void {
    this.running = running;
    setMeta({ sql: this.sql, key: "running", value: running ? "1" : "0" });
  }

  protected ensureConnection(): void {
    if (!this.running || this.connecting) return;
    if (this.isDriverOpen()) return;
    try {
      const pending = this.connectDriver();
      this.connecting = pending;
      void pending.finally(() => {
        if (this.connecting === pending) this.connecting = null;
      });
    } catch (error) {
      this.failures += 1;
      this.recordError("socket", error);
    }
  }

  protected markOpen(): void {
    this.qr = null;
    this.phase = "open";
    this.failures = 0;
    this.connectingSince = null;
    this.connectedAt = Date.now();
    bumpMeta({ sql: this.sql, key: "opens" });
    setMeta({
      sql: this.sql,
      key: "last_open_at",
      value: String(Date.now()),
    });
    this.clearLastError();
    this.record("open");
    void this.onOpen().catch((error: unknown) => {
      this.recordError("open", error);
    });
  }

  protected noteClose(status: number | undefined): void {
    bumpMeta({ sql: this.sql, key: "disconnects" });
    setMeta({
      sql: this.sql,
      key: "last_close_code",
      value: status === undefined ? "" : String(status),
    });
  }

  protected async stopAfterClose({
    status,
    text,
  }: {
    status: number | undefined;
    text: string;
  }): Promise<void> {
    this.setRunning(false);
    this.phase = "stopped";
    this.qr = null;
    this.lastError = text;
    setMetaIfChanged({
      sql: this.sql,
      key: "last_error",
      value: text.slice(0, 500),
    });
    setMeta({
      sql: this.sql,
      key: "last_close_code",
      value: status === undefined ? "" : String(status),
    });
    this.record(`stopped after ${text}`);
    await this.ctx.storage.deleteAlarm();
    await this.closeDriver();
  }

  protected persistBatch(batch: IBridgeBatch): {
    inserted: number;
    media: number;
  } {
    const result = this.writeBatch(batch);
    this.afterBatch(batch, result);
    return result;
  }

  private afterBatch(
    batch: IBridgeBatch,
    result: { inserted: number; media: number },
  ): void {
    if (result.inserted > 0) {
      this.record(`stored +${result.inserted} of ${batch.rows?.length ?? 0}`);
    }
    if (batch.events?.length) this.notifySubscribers();
  }

  private writeBatch(batch: IBridgeBatch): { inserted: number; media: number } {
    const events = batch.events ?? [];
    const rows = batch.rows ?? [];
    const chats = batch.chats ?? [];
    const media = batch.media ?? [];
    if (isBatchEmpty({ events, rows, chats, media })) {
      return { inserted: 0, media: 0 };
    }
    let inserted = 0;
    let mediaCount = 0;
    this.ctx.storage.transactionSync(() => {
      if (events.length) insertEvents({ sql: this.sql, events });
      if (chats.length) upsertChats({ sql: this.sql, chats });
      if (media.length) {
        mediaCount = insertMedia({ sql: this.sql, items: media });
      }
      inserted = this.writeRows(rows);
    });
    return { inserted, media: mediaCount };
  }

  private writeRows(rows: readonly IBridgeMessageRow[]): number {
    if (!rows.length) return 0;
    const inserted = insertMessages({ sql: this.sql, rows });
    if (inserted <= 0) return 0;
    bumpMeta({ sql: this.sql, key: "messages_total", by: inserted });
    setMeta({
      sql: this.sql,
      key: "last_message_at",
      value: String(Date.now()),
    });
    return inserted;
  }

  protected notifySubscribers(): void {
    if (listWebhooks({ sql: this.sql }).length === 0) return;
    void this.flushDeliveries().catch((error: unknown) => {
      this.recordError("delivery", error);
    });
  }

  protected bridgeId(): string {
    return this.ctx.id.name ?? this.ctx.id.toString();
  }

  async start(): Promise<IBridgeStatus> {
    this.setRunning(true);
    this.failures = 0;
    await this.scheduleAlarm(this.alarmIntervalMs());
    this.ensureConnection();
    this.record("start");
    return this.status();
  }

  async stop(): Promise<IBridgeStatus> {
    this.setRunning(false);
    await this.ctx.storage.deleteAlarm();
    await this.closeDriver();
    this.phase = "stopped";
    this.qr = null;
    this.record("stopped");
    return this.status();
  }

  async logout(): Promise<IBridgeStatus> {
    this.setRunning(false);
    await this.ctx.storage.deleteAlarm();
    try {
      await this.logoutDriver();
    } catch (error) {
      this.recordError("logout", error);
    }
    await this.closeDriver();
    this.phase = "stopped";
    this.qr = null;
    this.record("logged out");
    return this.status();
  }

  async status(): Promise<IBridgeStatus> {
    let alarmAt = await this.ctx.storage.getAlarm();
    if (this.running && alarmAt === null) {
      await this.scheduleAlarm(this.alarmIntervalMs());
      alarmAt = await this.ctx.storage.getAlarm();
    }
    const frame = this.driverLastFrameAt();
    return {
      driver: this.driverName,
      running: this.running,
      phase: this.phase,
      healthy:
        this.running &&
        this.phase === "open" &&
        this.watchdogAction(Date.now()) === "none",
      paired: this.isDriverPaired(),
      qr: this.qr,
      alarmAt,
      boots: getMetaNumber({ sql: this.sql, key: "boots" }),
      opens: getMetaNumber({ sql: this.sql, key: "opens" }),
      disconnects: getMetaNumber({ sql: this.sql, key: "disconnects" }),
      lastCloseCode: getMetaNumberOrNull({
        sql: this.sql,
        key: "last_close_code",
      }),
      sockets: getMetaNumber({ sql: this.sql, key: "sockets" }),
      alarms: this.alarmCount,
      messages: getMetaNumber({ sql: this.sql, key: "messages_total" }),
      lastOpenAt: getMetaNumberOrNull({ sql: this.sql, key: "last_open_at" }),
      lastMessageAt: getMetaNumberOrNull({
        sql: this.sql,
        key: "last_message_at",
      }),
      lastFrameAt: frame !== null && frame > 0 ? frame : null,
      connectedAt: this.connectedAt,
      historyProgress: this.historyProgress,
      lastError: this.lastError,
      media: getMediaCounts(this.sql),
      capabilities: this.driverCapabilities(),
      events: [...this.logLines],
    };
  }

  async messages({
    limit,
    chat,
  }: {
    limit: number;
    chat?: string | null | undefined;
  }): Promise<IBridgeMessageRow[]> {
    return listLatestMessages({ sql: this.sql, limit, chat });
  }

  async chats(limit: number): Promise<IBridgeChatRow[]> {
    return listChats({ sql: this.sql, limit });
  }

  async events({
    since = 0,
    limit = 200,
    kinds,
    chat,
  }: IBridgeEventsArgs): Promise<IBridgeEventsPage> {
    return listEventsPage({
      sql: this.sql,
      since: Math.max(0, Math.floor(since)),
      limit,
      kinds,
      chat,
    });
  }

  async eventLog(limit: number): Promise<IBridgeEventRow[]> {
    return listLatestEvents({ sql: this.sql, limit });
  }

  async media({
    limit,
    chat,
  }: {
    limit: number;
    chat?: string | null | undefined;
  }): Promise<IBridgeMediaRow[]> {
    return listMedia({ sql: this.sql, limit, chat });
  }

  async mediaStats(): Promise<IBridgeMediaKindCount[]> {
    return getMediaKindStats(this.sql);
  }

  async getMedia({
    chat,
    id,
  }: {
    chat: string;
    id: string;
  }): Promise<IBridgeMediaStored | null> {
    return getMediaRecord({ sql: this.sql, chat, id });
  }

  async getMediaRow({
    chat,
    id,
  }: {
    chat: string;
    id: string;
  }): Promise<IBridgeMediaRow | null> {
    return getMediaRow({ sql: this.sql, chat, id });
  }

  async updateMedia({
    chat,
    id,
    status,
    r2Key,
    error,
  }: {
    chat: string;
    id: string;
    status: "done" | "error";
    r2Key?: string | null | undefined;
    error?: string | null | undefined;
  }): Promise<void> {
    if (status === "done") {
      markMediaDone({ sql: this.sql, chat, id, r2Key: r2Key ?? "" });
    } else {
      markMediaError({
        sql: this.sql,
        chat,
        id,
        error: error ?? "workflow failed",
      });
    }
    this.record(`media ${status} ${id}`);
  }

  async send(args: { to: string; text: string }): Promise<IBridgeSendResult> {
    void args;
    throw new BridgeUnsupportedError("send");
  }

  async edit(args: {
    to: string;
    id: string;
    text: string;
  }): Promise<IBridgeSendResult> {
    void args;
    throw new BridgeUnsupportedError("edit");
  }

  async deleteMessage(args: { to: string; id: string }): Promise<IBridgeOk> {
    void args;
    throw new BridgeUnsupportedError("delete");
  }

  async react(args: {
    to: string;
    id: string;
    emoji: string | null;
  }): Promise<IBridgeOk> {
    void args;
    throw new BridgeUnsupportedError("react");
  }

  async markRead(args: {
    to: string;
    id?: string | null | undefined;
  }): Promise<IBridgeOk> {
    void args;
    throw new BridgeUnsupportedError("read");
  }

  async typing(args: { to: string; on: boolean }): Promise<IBridgeOk> {
    void args;
    throw new BridgeUnsupportedError("typing");
  }

  async drainMedia(limit: number): Promise<number> {
    void limit;
    throw new BridgeUnsupportedError("media drain");
  }

  async retryMedia(limit: number): Promise<number> {
    void limit;
    throw new BridgeUnsupportedError("media retry");
  }

  async exportMessageGroups({
    cursor,
    limit,
  }: {
    cursor: IBridgeCorpusGroupCursor | null;
    limit: number;
  }): Promise<IBridgeCorpusMessageGroupsPage> {
    return exportMessageGroups({ sql: this.sql, cursor, limit });
  }

  async exportMediaGroups({
    cursor,
    limit,
    storedOnly,
  }: {
    cursor: IBridgeCorpusGroupCursor | null;
    limit: number;
    storedOnly?: boolean | undefined;
  }): Promise<IBridgeCorpusMediaGroupsPage> {
    return exportMediaGroups({ sql: this.sql, cursor, limit, storedOnly });
  }

  async conversionStats(): Promise<IBridgeMediaConversionCount[]> {
    return mediaConversionStats(this.sql);
  }

  async updateMediaConversion({
    chat,
    id,
    status,
    tokens,
    error,
    model,
  }: {
    chat: string;
    id: string;
    status: string;
    tokens: number | null;
    error: string | null;
    model: string | null;
  }): Promise<void> {
    setMediaConversion({
      sql: this.sql,
      chat,
      id,
      status,
      tokens,
      error,
      model,
    });
  }

  async listWebhooks(): Promise<IBridgeWebhookRow[]> {
    return listWebhooks({ sql: this.sql });
  }

  async subscribe(input: IBridgeSubscribeInput): Promise<IBridgeWebhookRow> {
    validateSubscribeInput(input);
    return createWebhook({
      sql: this.sql,
      id: crypto.randomUUID(),
      url: input.url,
      secret: input.secret,
      kinds: [...(input.kinds ?? [])],
    });
  }

  async unsubscribe(id: string): Promise<IBridgeOk> {
    return { ok: removeWebhook({ sql: this.sql, id }) };
  }

  async flushDeliveries(): Promise<number> {
    return flushWebhooks({
      sql: this.sql,
      bridgeId: this.bridgeId(),
      driver: this.driverName,
    });
  }

  override async alarm(): Promise<void> {
    if (!this.running) return;
    this.noteAlarm();
    if (await this.resetIfStale()) return;
    this.wakeConnection();
    await this.scheduleAlarm(
      this.failures > 0 ? this.retryDelay() : this.alarmIntervalMs(),
    );
    await this.flushDeliveries();
    await this.onAlarm();
  }

  private noteAlarm(): void {
    this.alarmCount += 1;
    if (this.alarmCount % 10 === 0) {
      setMeta({
        sql: this.sql,
        key: "alarms",
        value: String(this.alarmCount),
      });
    }
  }

  private wakeConnection(): void {
    if (this.phase !== "open") this.record("alarm");
    this.ensureConnection();
  }

  private async resetIfStale(): Promise<boolean> {
    if (this.watchdogAction(Date.now()) !== "reconnect") return false;
    this.record(`watchdog: ${this.phase} stale, resetting socket`);
    this.phase = "reconnecting";
    this.connectedAt = null;
    await this.closeDriver();
    await this.scheduleAlarm(WATCHDOG_RESET_MS);
    return true;
  }
}

const isBatchEmpty = ({
  events,
  rows,
  chats,
  media,
}: {
  events: readonly IBridgeEventDraft[];
  rows: readonly IBridgeMessageRow[];
  chats: readonly { id: string; name: string | null }[];
  media: readonly IBridgeMediaDraft[];
}) => {
  return events.length + rows.length + chats.length + media.length === 0;
};

const validateSubscribeInput = (input: IBridgeSubscribeInput) => {
  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    throw new Error("webhook URL is invalid");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("webhook URL must use http or https");
  }
  if (!input.secret) throw new Error("webhook secret is required");
};
