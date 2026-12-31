import {
  Browsers,
  DisconnectReason,
  jidNormalizedUser,
  makeWASocket,
  proto,
  type BaileysEventMap,
  type ConnectionState,
  type WAMessage,
  type WASocket,
} from "baileys";

import { BridgeDO } from "../core/bridge-do.ts";
import {
  bumpMeta,
  getMediaRecord,
  isOutbound,
  listLatestMessages,
  listErroredMedia,
  listPendingMedia,
  listRecentChats,
  markMediaError,
  markMediaQueued,
  recordOutbound,
  resetMediaError,
  updateMediaLocation,
} from "../core/store.ts";
import type {
  IBridgeCapabilities,
  IBridgeMediaDraft,
  IBridgeMediaJob,
  IBridgeMediaStored,
  IBridgeMessageRow,
  IBridgeOk,
  IBridgeSendResult,
} from "../core/types.ts";
import { createSqliteAuthState } from "./auth-state.ts";
import {
  decideClose,
  describeError,
  parsePositiveInt,
  getStatusCode,
} from "./connection-policy.ts";
import { extractChatNames, mapEventDrafts } from "./event-format.ts";
import { extractMedia, createMediaWorkflowId } from "./media.ts";
import { mapMessageRows } from "./message-format.ts";
import { isOwnTarget } from "./outbound-target.ts";
import { getLastFrameAt } from "./shims/ws.ts";
import { createSilentLogger } from "./silent-logger.ts";
import type { IWaBridgeEnv, IWaMediaLocation } from "./wa-types.ts";

const MAX_RECENT_CHATS = 20;
const MAX_PRESENCE_SUBSCRIPTIONS = 100;
const MEDIA_LIVE_LIMIT = 3;
const MEDIA_ALARM_LIMIT = 50;
const MAX_MEDIA_BATCH = 100;

type IMediaBatchError = {
  readonly index: number;
  readonly code: number;
  readonly message: string;
};

type IMediaBatchResult = {
  readonly created: readonly { readonly id: string }[];
  readonly errors: readonly IMediaBatchError[];
};

type IMediaRequest = {
  readonly id: string;
  readonly params: IBridgeMediaJob;
};

type IMediaRetryContent = {
  mediaKey: Buffer;
  directPath: string | null;
  url: string | null;
  mimetype: string | null;
};

const retryContentOf = (
  kind: string,
  content: IMediaRetryContent,
): proto.IMessage | null => {
  switch (kind) {
    case "image":
      return { imageMessage: content };
    case "video":
      return { videoMessage: content };
    case "audio":
      return { audioMessage: content };
    case "document":
      return { documentMessage: content };
    case "sticker":
      return { stickerMessage: content };
    default:
      return null;
  }
};

const buildMediaRetryMessage = (
  record: IBridgeMediaStored,
): {
  readonly message: WAMessage;
  readonly content: IMediaRetryContent;
} | null => {
  // Baileys updates content.directPath/url in place after the phone replies.
  const content: IMediaRetryContent = {
    mediaKey: Buffer.from(record.mediaKey, "base64"),
    directPath: record.directPath,
    url: record.url,
    mimetype: record.mime,
  };
  const messageContent = retryContentOf(record.kind, content);
  if (!messageContent) return null;
  const key = {
    remoteJid: record.chat,
    id: record.messageId,
    fromMe: record.fromMe,
    ...(record.participant ? { participant: record.participant } : {}),
  };
  return { message: { key, message: messageContent }, content };
};

export class WaBridge extends BridgeDO<IWaBridgeEnv> {
  protected override readonly driverName = "wa";
  private readonly auth: ReturnType<typeof createSqliteAuthState>;
  private sock: WASocket | null = null;
  private readonly subscribedChats = new Set<string>();
  private drainingMedia = false;

  constructor(ctx: DurableObjectState, env: IWaBridgeEnv) {
    super(ctx, env);
    this.auth = createSqliteAuthState(this.sql);
  }

  private prepareSocket(): WASocket {
    const sock = this.sock ?? this.createSocket();
    this.sock = sock;
    if (this.phase !== "pairing") this.phase = "connecting";
    return sock;
  }

  private markConnected(): void {
    if (this.phase === "open") return;
    this.phase = "open";
    this.connectedAt = Date.now();
  }

  protected override async connectDriver(): Promise<void> {
    const sock = this.prepareSocket();
    this.connectingSince = Date.now();
    try {
      await sock.connect();
      this.failures = 0;
      this.connectingSince = null;
      this.markConnected();
    } catch (error) {
      this.connectingSince = null;
      if (!this.running) {
        this.phase = "stopped";
        return;
      }
      this.failures += 1;
      this.phase = "reconnecting";
      this.recordError("connect", error);
      await this.scheduleAlarm(this.retryDelay());
    }
  }

  protected override async closeDriver(): Promise<void> {
    const sock = this.sock;
    this.sock = null;
    this.connecting = null;
    this.connectingSince = null;
    this.subscribedChats.clear();
    if (!sock) return;
    try {
      await sock.destroy();
    } catch (error) {
      this.recordError("destroy", error);
    }
  }

  protected override async logoutDriver(): Promise<void> {
    const sock = this.sock;
    if (sock && this.phase === "open") {
      try {
        await sock.logout();
      } catch (error) {
        this.recordError("logout", error);
      }
    }
    this.auth.clear();
  }

  protected override isDriverPaired(): boolean {
    return this.auth.isPaired();
  }

  protected override isDriverOpen(): boolean {
    return this.phase === "open" && this.sock !== null;
  }

  protected override driverActivityAt(): number {
    return Math.max(getLastFrameAt(), this.connectedAt ?? 0);
  }

  protected override driverLastFrameAt(): number | null {
    return getLastFrameAt();
  }

  protected override driverCapabilities(): IBridgeCapabilities {
    return {
      edit: true,
      delete: true,
      react: true,
      read: true,
      typing: true,
      media: true,
      history: true,
    };
  }

  protected override async onOpen(): Promise<void> {
    if (this.presenceSubscribeEnabled()) {
      void this.subscribeRecentChats().catch((error: unknown) =>
        this.recordError("presence", error),
      );
    }
    void this.refreshGroupNames().catch((error: unknown) =>
      this.recordError("groups", error),
    );
  }

  protected override async onAlarm(): Promise<void> {
    await this.drainMediaQueue({ limit: this.mediaAlarmLimit() });
  }

  private presenceSubscribeEnabled(): boolean {
    return this.env.WA_PRESENCE_SUBSCRIBE === "1";
  }

  private mediaAlarmLimit(): number {
    return Math.min(
      MAX_MEDIA_BATCH,
      Math.max(
        1,
        parsePositiveInt(this.env.WA_MEDIA_ALARM_LIMIT, MEDIA_ALARM_LIMIT),
      ),
    );
  }

  private createSocket(): WASocket {
    bumpMeta({ sql: this.sql, key: "sockets" });
    const fullHistory = this.env.WA_FULL_HISTORY === "1";
    const sock = makeWASocket({
      auth: this.auth.state,
      autoConnect: false,
      reconnect: false,
      // The standard WhatsApp Web identity, shown as "Google Chrome (Mac OS)".
      browser: Browsers.macOS("Chrome"),
      syncFullHistory: fullHistory,
      shouldSyncHistoryMessage: (notification) =>
        fullHistory ||
        notification.syncType !== proto.HistorySync.HistorySyncType.FULL,
      markOnlineOnConnect: false,
      getMessage: async () => undefined,
      logger: createSilentLogger(),
    });
    sock.ev.process((events) => {
      void this.handleEvents(events).catch((error: unknown) => {
        this.recordError("events", error);
      });
    });
    return sock;
  }

  private async handleEvents(events: Partial<BaileysEventMap>): Promise<void> {
    if (events["creds.update"]) await this.auth.saveCreds();
    const drafts = mapEventDrafts({
      events,
      now: Date.now(),
      isOutbound: ({ chat, id }) => isOutbound({ sql: this.sql, chat, id }),
    });
    const rows = this.collectRows(events);
    const names = extractChatNames(events);
    const media = this.collectMedia(events);
    this.persistBatch({ events: drafts, rows, chats: names, media });
    const update = events["connection.update"];
    if (update) await this.handleConnectionUpdate(update);
    const upsert = events["messages.upsert"];
    if (upsert && this.presenceSubscribeEnabled()) {
      this.subscribeUpsertChats(upsert.messages);
    }
    if (upsert?.type === "notify" && media.length > 0) {
      await this.drainMediaQueue({ limit: MEDIA_LIVE_LIMIT });
    }
  }

  private collectMedia(events: Partial<BaileysEventMap>): IBridgeMediaDraft[] {
    const out: IBridgeMediaDraft[] = [];
    this.collectMediaFrom(out, events["messaging-history.set"]?.messages);
    this.collectMediaFrom(out, events["messages.upsert"]?.messages);
    return out;
  }

  private collectMediaFrom(
    out: IBridgeMediaDraft[],
    messages: readonly WAMessage[] | undefined,
  ): void {
    if (!messages) return;
    for (const message of messages) {
      const media = extractMedia(message);
      if (media) out.push(media);
    }
  }

  private async drainMediaQueue({ limit }: { limit: number }): Promise<number> {
    if (this.drainingMedia) return 0;
    this.drainingMedia = true;
    try {
      const capped = Math.min(MAX_MEDIA_BATCH, Math.max(1, Math.floor(limit)));
      const pending = listPendingMedia({ sql: this.sql, limit: capped });
      if (pending.length === 0) return 0;
      return await this.startMediaBatch(pending);
    } finally {
      this.drainingMedia = false;
    }
  }

  private buildMediaRequests(
    jobs: readonly IBridgeMediaJob[],
  ): Promise<IMediaRequest[]> {
    return Promise.all(
      jobs.map(async (job) => ({
        id: await createMediaWorkflowId({
          chat: job.chat,
          messageId: job.messageId,
        }),
        params: job,
      })),
    );
  }

  private async startMediaBatch(
    jobs: readonly IBridgeMediaJob[],
  ): Promise<number> {
    const requests = await this.buildMediaRequests(jobs);
    try {
      const result: IMediaBatchResult =
        await this.env.MEDIA_WORKFLOW.createBatch({ instances: requests });
      return this.applyMediaBatch({ jobs, requests, result });
    } catch (error) {
      this.failMediaBatch({ jobs, error });
      return 0;
    }
  }

  private applyMediaEntry({
    job,
    request,
    created,
    error,
  }: {
    job: IBridgeMediaJob | undefined;
    request: IMediaRequest;
    created: boolean;
    error: IMediaBatchError | undefined;
  }): number {
    if (!job) return 0;
    if (created) {
      markMediaQueued({
        sql: this.sql,
        chat: job.chat,
        id: job.messageId,
        workflowId: request.id,
      });
      return 1;
    }
    if (error) {
      markMediaError({
        sql: this.sql,
        chat: job.chat,
        id: job.messageId,
        error: `${error.code} ${error.message}`,
      });
    }
    return 0;
  }

  private applyMediaBatch({
    jobs,
    requests,
    result,
  }: {
    jobs: readonly IBridgeMediaJob[];
    requests: readonly IMediaRequest[];
    result: IMediaBatchResult;
  }): number {
    const createdIds = new Set(result.created.map((instance) => instance.id));
    const errors = new Map(result.errors.map((error) => [error.index, error]));
    const queued = requests.reduce(
      (sum, request, index) =>
        sum +
        this.applyMediaEntry({
          job: jobs[index],
          request,
          created: createdIds.has(request.id),
          error: errors.get(index),
        }),
      0,
    );
    if (queued > 0) this.record(`media queued +${queued}`);
    if (result.errors.length > 0) {
      this.record(`media batch errors ${result.errors.length}`);
    }
    return queued;
  }

  private failMediaBatch({
    jobs,
    error,
  }: {
    jobs: readonly IBridgeMediaJob[];
    error: unknown;
  }): void {
    for (const job of jobs) {
      markMediaError({
        sql: this.sql,
        chat: job.chat,
        id: job.messageId,
        error: describeError(error),
      });
    }
    this.recordError("media", error);
  }

  private async refreshGroupNames(): Promise<void> {
    const sock = this.sock;
    if (!sock) return;
    const groups = await sock.groupFetchAllParticipating();
    const chats = Object.values(groups).map((group) => ({
      id: jidNormalizedUser(group.id),
      name: group.subject ?? null,
    }));
    this.persistBatch({ chats });
  }

  private subscribeUpsertChats(messages: readonly WAMessage[]): void {
    for (const message of messages) {
      const chat = message.key?.remoteJid;
      if (chat) void this.subscribeToChat(jidNormalizedUser(chat));
    }
  }

  private async subscribeRecentChats(): Promise<void> {
    const chats = listRecentChats({
      sql: this.sql,
      limit: MAX_RECENT_CHATS,
    });
    await Promise.all(chats.map((chat) => this.subscribeToChat(chat)));
  }

  private canSubscribe(chat: string): boolean {
    return (
      chat.endsWith("@s.whatsapp.net") ||
      chat.endsWith("@lid") ||
      chat.endsWith("@g.us")
    );
  }

  private async subscribeToChat(chat: string): Promise<void> {
    if (!this.canSubscribe(chat) || this.subscribedChats.has(chat)) return;
    if (this.subscribedChats.size >= MAX_PRESENCE_SUBSCRIPTIONS) return;
    const sock = this.sock;
    if (!sock || this.phase !== "open") return;
    this.subscribedChats.add(chat);
    try {
      await sock.presenceSubscribe(chat);
    } catch (error) {
      this.subscribedChats.delete(chat);
      this.recordError("presence", error);
    }
  }

  private collectRows(events: Partial<BaileysEventMap>): IBridgeMessageRow[] {
    const rows: IBridgeMessageRow[] = [];
    const history = events["messaging-history.set"];
    if (history) {
      if (typeof history.progress === "number") {
        this.historyProgress = history.progress;
      }
      this.record(
        `history ${history.messages.length} messages, progress ${history.progress ?? "-"}`,
      );
      rows.push(...mapMessageRows(history.messages));
    }
    const upsert = events["messages.upsert"];
    if (upsert) {
      this.record(`upsert ${upsert.type} ${upsert.messages.length}`);
      rows.push(...mapMessageRows(upsert.messages));
    }
    return rows;
  }

  private async handleConnectionUpdate(
    update: Partial<ConnectionState>,
  ): Promise<void> {
    if (typeof update.qr === "string") {
      const first = this.phase !== "pairing";
      this.qr = update.qr;
      this.phase = "pairing";
      if (first) this.record("qr ready");
    }
    if (update.connection === "open") {
      this.markOpen();
      return;
    }
    if (update.connection === "close") {
      await this.handleClose(update.lastDisconnect?.error);
    }
  }

  private async handleClose(error: unknown): Promise<void> {
    const status = getStatusCode(error);
    this.qr = null;
    this.connectingSince = null;
    this.subscribedChats.clear();
    if (this.running) this.noteClose(status);
    const action = decideClose(status);
    if (action === "stop") {
      if (status === DisconnectReason.loggedOut) this.auth.clear();
      await this.stopAfterClose({
        status,
        text: `closed with status ${status ?? "unknown"}`,
      });
      return;
    }
    if (!this.running) {
      this.phase = "stopped";
      return;
    }
    this.phase = "reconnecting";
    if (action === "restart") {
      this.record("restart required");
      await this.scheduleAlarm(1_000);
      return;
    }
    this.failures += 1;
    this.record(`closed (${status ?? "unknown"}), retry ${this.failures}`);
    await this.scheduleAlarm(this.retryDelay());
  }

  private requireSocket(): WASocket {
    const sock = this.sock;
    if (!sock || this.phase !== "open") {
      throw new Error(`not connected (${this.phase})`);
    }
    return sock;
  }

  override async send({
    to,
    text,
  }: {
    to: string;
    text: string;
  }): Promise<IBridgeSendResult> {
    const sock = this.requireSocket();
    const jid = jidNormalizedUser(to);
    const sent = await sock.sendMessage(jid, { text });
    const id = sent?.key?.id ?? null;
    if (id) recordOutbound({ sql: this.sql, chat: jid, id });
    this.record(`sent ${id ?? "?"} to ${jid}`);
    return { id };
  }

  override async edit({
    to,
    id,
    text,
  }: {
    to: string;
    id: string;
    text: string;
  }): Promise<IBridgeSendResult> {
    const sock = this.requireSocket();
    const jid = jidNormalizedUser(to);
    const sent = await sock.sendMessage(jid, {
      text,
      edit: { remoteJid: jid, id, fromMe: true },
    });
    const sentId = sent?.key?.id ?? id;
    recordOutbound({ sql: this.sql, chat: jid, id });
    if (sentId !== id) recordOutbound({ sql: this.sql, chat: jid, id: sentId });
    this.record(`edited ${id} in ${jid}`);
    return { id: sentId };
  }

  override async deleteMessage({
    to,
    id,
  }: {
    to: string;
    id: string;
  }): Promise<IBridgeOk> {
    const sock = this.requireSocket();
    const jid = jidNormalizedUser(to);
    const fromMe = isOwnTarget({ sql: this.sql, chat: jid, id });
    await sock.sendMessage(jid, {
      delete: { remoteJid: jid, id, fromMe },
    });
    this.record(`deleted ${id} in ${jid}`);
    return { ok: true };
  }

  override async react({
    to,
    id,
    emoji,
  }: {
    to: string;
    id: string;
    emoji: string | null;
  }): Promise<IBridgeOk> {
    const sock = this.requireSocket();
    const jid = jidNormalizedUser(to);
    const fromMe = isOwnTarget({ sql: this.sql, chat: jid, id });
    await sock.sendMessage(jid, {
      react: { text: emoji ?? "", key: { remoteJid: jid, id, fromMe } },
    });
    this.record(`reacted ${emoji ?? "removed"} ${id}`);
    return { ok: true };
  }

  private latestForRead(
    chat: string,
  ): { readonly id: string; readonly fromMe: boolean } | null {
    const rows = listLatestMessages({ sql: this.sql, limit: 50, chat });
    const row = rows.find((item) => !item.fromMe);
    return row ? { id: row.id, fromMe: false } : null;
  }

  override async markRead({
    to,
    id,
  }: {
    to: string;
    id?: string | null | undefined;
  }): Promise<IBridgeOk> {
    const sock = this.requireSocket();
    const jid = jidNormalizedUser(to);
    const target = id
      ? { id, fromMe: isOwnTarget({ sql: this.sql, chat: jid, id }) }
      : this.latestForRead(jid);
    if (!target) throw new Error("no message to mark read");
    await sock.readMessages([
      { remoteJid: jid, id: target.id, fromMe: target.fromMe },
    ]);
    this.record(`read ${target.id}`);
    return { ok: true };
  }

  override async typing({
    to,
    on,
  }: {
    to: string;
    on: boolean;
  }): Promise<IBridgeOk> {
    const sock = this.sock;
    if (!sock || this.phase !== "open") return { ok: false };
    await sock.sendPresenceUpdate(
      on ? "composing" : "paused",
      jidNormalizedUser(to),
    );
    return { ok: true };
  }

  override async drainMedia(limit: number): Promise<number> {
    return this.drainMediaQueue({ limit });
  }

  override async retryMedia(limit: number): Promise<number> {
    const capped = Math.min(MAX_MEDIA_BATCH, Math.max(1, Math.floor(limit)));
    const failed = listErroredMedia({ sql: this.sql, limit: capped });
    if (failed.length === 0) return 0;
    const ids = await Promise.all(
      failed.map(
        async (row) =>
          row.workflowId ??
          (await createMediaWorkflowId({
            chat: row.chat,
            messageId: row.messageId,
          })),
      ),
    );
    await this.deleteMediaWorkflows(ids);
    for (const row of failed) {
      resetMediaError({ sql: this.sql, chat: row.chat, id: row.messageId });
    }
    this.record(`media retry ${failed.length}`);
    // Deleting a workflow instance is eventually consistent: creating the same
    // deterministic id immediately returns instance.already_exists. Let the
    // next alarm (or an explicit drainMedia) re-queue them.
    return failed.length;
  }

  private async deleteMediaWorkflows(ids: readonly string[]): Promise<void> {
    try {
      const result = await this.env.MEDIA_WORKFLOW.deleteBatch([...ids]);
      if (result.errors.length > 0) {
        this.record(`media retry delete errors ${result.errors.length}`);
      }
    } catch (error) {
      this.recordError("media retry", error);
    }
  }

  async refreshMedia({
    chat,
    id,
  }: {
    chat: string;
    id: string;
  }): Promise<IWaMediaLocation> {
    const sock = this.requireSocket();
    const record = getMediaRecord({ sql: this.sql, chat, id });
    if (!record) throw new Error("media record not found");
    const built = buildMediaRetryMessage(record);
    if (!built) throw new Error(`unsupported media kind: ${record.kind}`);
    const { message, content } = built;
    await sock.updateMediaMessage(message);
    const directPath = content.directPath ?? null;
    const url = content.url ?? null;
    if (!directPath && !url) {
      throw new Error("media re-upload returned no location");
    }
    updateMediaLocation({ sql: this.sql, chat, id, directPath, url });
    this.record(`media reupload ${id}`);
    return { directPath, url };
  }
}
