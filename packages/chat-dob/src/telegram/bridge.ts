import { LogManager } from "@mtcute/core/utils.js";
import {
  BaseTelegramClient,
  FileLocation,
  InputMedia,
  TelegramClient,
  WebCryptoProvider,
} from "@mtcute/web";
import type {
  ChatMemberUpdate,
  ConnectionState,
  DeleteMessageUpdate,
  InputPeerLike,
  Message,
  ParsedUpdate,
  RawUpdateInfo,
  User,
} from "@mtcute/web";
// CompiledWasm rule (wrangler) turns this into a WebAssembly.Module.
import wasmModule from "@mtcute/wasm/mtcute.wasm";

import { BridgeDO, type IBridgeBatch } from "../core/bridge-do.ts";
import { parsePositiveInt } from "../core/connection-policy.ts";
import {
  deleteMessageRow,
  getMessageRow,
  getMeta,
  isOutbound,
  recordOutbound,
  setMeta,
  updateMessageRow,
} from "../core/store.ts";
import type {
  IBridgeCapabilities,
  IBridgeEventDraft,
  IBridgeOk,
  IBridgeSendResult,
} from "../core/types.ts";
import { decodeBase64, encodeBase64 } from "./bytes.ts";
import { classifyTgError, type ITgErrorInfo } from "./errors.ts";
import {
  mapMessage,
  mapReactionUpdate,
  mapServiceMessage,
  readMediaDownloadMeta,
  type ITgMappedReaction,
} from "./map.ts";
import {
  buildTgMessageDeleteEvent,
  buildTgMessageEvent,
  buildTgMessageUpdateEvent,
  buildTgReactionEvent,
  buildTgServiceEvent,
  formatTgChatId,
  normalizeTgMediaDraft,
  normalizeTgMessage,
  parseTgChatId,
} from "./normalize.ts";
import { createTgQrSvg } from "./qr.ts";
import {
  createTgSessionStorage,
  type ITgSessionStorage,
} from "./session-storage.ts";
import {
  parseGramjsSessionString,
  type ITgGramjsSession,
} from "./session-string.ts";
import type {
  ITgBridgeEnv,
  ITgCreatedGroup,
  ITgDownloadedMedia,
  ITgLoginMethod,
  ITgLoginPhase,
  ITgLoginStatus,
  ITgMeInfo,
  ITgSendMediaInput,
  ITgSendMediaKind,
} from "./types.ts";

const TG_ME_KEY = "tg_me";
const DEFAULT_MEDIA_MAX_BYTES = 10 * 1024 * 1024;
const MAX_FLOOD_PAUSE_MS = 15 * 60_000;
const MAX_RECENT_CHATS = 500;

type ITgLoginState = {
  phase: ITgLoginPhase;
  method: ITgLoginMethod | null;
  qrUrl: string | null;
  expiresAt: number | null;
  error: string | null;
  phoneCodeHash: string | null;
  attempt: number;
};

type ITgLoginWaiter = {
  readonly resolve: (value: string) => void;
  readonly reject: (reason: Error) => void;
};

type ITgMappedChat = {
  readonly chatId: number;
  readonly topicId: number | null;
  readonly chat: string;
  readonly peer?: InputPeerLike | undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isMeInfo = (value: unknown): value is ITgMeInfo => {
  if (!isRecord(value)) return false;
  if (typeof value["id"] !== "string") return false;
  if (typeof value["displayName"] !== "string") return false;
  const username = value["username"];
  return username === null || typeof username === "string";
};

const parseMessageId = (value: string): number => {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error(`invalid telegram message id: ${value}`);
  }
  return id;
};

const createLoginState = (method: ITgLoginMethod | null): ITgLoginState => {
  const phase: ITgLoginPhase =
    method === "qr" ? "qr" : method === "phone" ? "scanned" : "idle";
  return {
    phase,
    method,
    qrUrl: null,
    expiresAt: null,
    error: null,
    phoneCodeHash: null,
    attempt: 0,
  };
};

/**
 * Telegram MTProto user-account driver (mtcute) over a Durable Object.
 *
 * This uses an unofficial user-account API; keep defaults conservative.
 * Read receipts and online presence are never sent unless an explicit RPC is
 * called (`markRead`, `typing`), and the login session lives only in DO SQLite.
 */
export class TgBridge extends BridgeDO<ITgBridgeEnv> {
  protected readonly driverName = "tg";

  private readonly session: ITgSessionStorage;
  private client: TelegramClient | null = null;
  private connectionState: ConnectionState | null = null;
  private lastUpdateAt: number | null = null;
  private lastConnectionAt: number | null = null;
  private authStopping = false;
  private readonly recentChats = new Map<string, string>();
  private readonly peerCache = new Map<string, InputPeerLike>();

  private login = createLoginState(null);
  private loginRun: Promise<void> | null = null;
  private loginAbort: AbortController | null = null;
  private passwordWaiter: ITgLoginWaiter | null = null;
  private codeWaiter: ITgLoginWaiter | null = null;
  private envPasswordFailed = false;

  constructor(ctx: DurableObjectState, env: ITgBridgeEnv) {
    super(ctx, env);
    this.session = createTgSessionStorage({ sql: this.sql });
  }

  protected async connectDriver(): Promise<void> {
    this.connectingSince = Date.now();
    if (!this.isConfigured()) {
      this.connectingSince = null;
      await this.stopAfterClose({
        status: undefined,
        text: "TG_API_ID and TG_API_HASH are required",
      });
      return;
    }
    try {
      if (!this.isDriverPaired()) {
        this.phase = "pairing";
        this.connectingSince = null;
        this.record("connect: waiting for login");
        return;
      }
      const client = this.ensureClient();
      await client.connect();
      const me = await client.getMe();
      this.storeMe({
        id: String(me.id),
        displayName: me.displayName,
        username: me.username,
      });
      await client.startUpdatesLoop();
      this.lastConnectionAt = Date.now();
      this.markOpen();
    } catch (error) {
      await this.handleConnectError(error);
    }
  }

  protected async closeDriver(): Promise<void> {
    const client = this.client;
    this.client = null;
    this.connectionState = null;
    if (!client) return;
    try {
      await client.stopUpdatesLoop();
    } catch (error) {
      this.recordError("close", error);
    }
    try {
      await client.destroy();
    } catch (error) {
      this.recordError("destroy", error);
    }
  }

  protected async logoutDriver(): Promise<void> {
    await this.cancelLogin();
    const client = this.client;
    if (client && this.isDriverPaired()) {
      try {
        await client.logOut();
      } catch (error) {
        this.recordError("logout", error);
      }
    }
    this.clearPairing();
    this.resetLogin({ method: null });
  }

  protected isDriverPaired(): boolean {
    return this.readStoredMe() !== null;
  }

  protected isDriverOpen(): boolean {
    return this.phase === "open";
  }

  override driverActivityAt(): number {
    const lastUpdate = this.lastUpdateAt ?? 0;
    const lastConnection = this.lastConnectionAt ?? 0;
    return Math.max(lastUpdate, lastConnection, this.connectedAt ?? 0);
  }

  override driverLastFrameAt(): number | null {
    return this.lastConnectionAt;
  }

  override driverCapabilities(): IBridgeCapabilities {
    return {
      edit: true,
      delete: true,
      react: true,
      read: true,
      typing: true,
      media: true,
      history: false,
    };
  }

  override async onAlarm(): Promise<void> {
    if (this.connectionState === "connected") {
      this.lastConnectionAt = Date.now();
    }
    if (this.connectionState === "updating") {
      this.lastConnectionAt = Date.now();
    }
  }

  async loginStatus(): Promise<ITgLoginStatus> {
    return this.buildLoginStatus();
  }

  private async ensureRunningForLogin(): Promise<void> {
    if (this.running) return;
    await this.start();
  }

  async loginQr(): Promise<ITgLoginStatus> {
    this.requireConfigured();
    if (this.loginRun || this.isDriverPaired()) {
      return this.buildLoginStatus();
    }
    await this.closeDriver();
    this.clearPairing();
    await this.ensureRunningForLogin();
    this.phase = "pairing";
    this.startLogin({ method: "qr" });
    return this.buildLoginStatus();
  }

  async loginPhone({ phone }: { phone: string }): Promise<ITgLoginStatus> {
    this.requireConfigured();
    const trimmed = phone.trim();
    if (!trimmed) throw new Error("phone number is required");
    if (this.loginRun || this.isDriverPaired()) {
      return this.buildLoginStatus();
    }
    await this.closeDriver();
    this.clearPairing();
    await this.ensureRunningForLogin();
    this.phase = "pairing";
    this.startLogin({ method: "phone", phone: trimmed });
    return this.buildLoginStatus();
  }

  async loginCode({ code }: { code: string }): Promise<ITgLoginStatus> {
    const waiter = this.codeWaiter;
    if (!waiter) throw new Error("no telegram login code prompt is pending");
    this.codeWaiter = null;
    this.login.error = null;
    waiter.resolve(code);
    return this.buildLoginStatus();
  }

  async loginPassword({
    password,
  }: {
    password: string;
  }): Promise<ITgLoginStatus> {
    const waiter = this.passwordWaiter;
    if (!waiter) {
      throw new Error("no telegram password prompt is pending");
    }
    this.passwordWaiter = null;
    this.login.phase = "scanned";
    this.login.error = null;
    waiter.resolve(password);
    return this.buildLoginStatus();
  }

  async relogin(): Promise<ITgLoginStatus> {
    this.requireConfigured();
    await this.cancelLogin();
    await this.closeDriver();
    this.clearPairing();
    await this.ensureRunningForLogin();
    this.phase = "pairing";
    this.startLogin({ method: "qr" });
    return this.buildLoginStatus();
  }

  /**
   * Import an existing GramJS/Telethon string session (for example from
   * `tgcli`). The string is a credential: it is never logged or persisted
   * except as derived mtcute session rows in this DO's SQLite.
   */
  async importSession({
    session,
  }: {
    session: string;
  }): Promise<ITgLoginStatus> {
    this.requireConfigured();
    const parsed = parseGramjsSessionString(session);
    await this.prepareSessionImport();
    const client = this.ensureClient();
    try {
      await this.applyImportedSession({ client, parsed });
      return this.finishSessionImport();
    } catch (error) {
      return this.failSessionImport(error);
    }
  }

  private async prepareSessionImport(): Promise<void> {
    await this.cancelLogin();
    await this.closeDriver();
    this.clearPairing();
    this.resetLogin({ method: null });
    await this.ensureRunningForLogin();
  }

  private async applyImportedSession({
    client,
    parsed,
  }: {
    client: TelegramClient;
    parsed: ITgGramjsSession;
  }): Promise<void> {
    const dc = {
      id: parsed.dcId,
      ipAddress: parsed.ipAddress,
      port: parsed.port,
      ...(parsed.ipAddress.includes(":") ? { ipv6: true } : {}),
    };
    await client.importSession(
      { primaryDcs: { main: dc, media: dc }, authKey: parsed.authKey },
      true,
    );
    await client.connect();
    const me = await client.getMe();
    this.storeMe({
      id: String(me.id),
      displayName: me.displayName,
      username: me.username,
    });
    await client.startUpdatesLoop();
    this.lastConnectionAt = Date.now();
  }

  private finishSessionImport(): ITgLoginStatus {
    this.login = {
      ...this.login,
      phase: "done",
      error: null,
      qrUrl: null,
      expiresAt: null,
      phoneCodeHash: null,
    };
    this.record("telegram session imported");
    this.markOpen();
    return this.buildLoginStatus();
  }

  private async failSessionImport(error: unknown): Promise<ITgLoginStatus> {
    this.login.phase = "error";
    this.login.error = classifyTgError(error).text;
    this.recordError("session import", error);
    await this.closeDriver();
    this.clearPairing();
    if (this.running) this.phase = "pairing";
    return this.buildLoginStatus();
  }

  override async send({
    to,
    text,
  }: {
    to: string;
    text: string;
  }): Promise<IBridgeSendResult> {
    const client = this.requireOpenClient();
    const resolved = this.resolveChat(to);
    const sent = await client.sendText(
      this.targetOf(resolved),
      text,
      this.toThreadOptions(resolved.topicId),
    );
    const id = String(sent.id);
    recordOutbound({ sql: this.sql, chat: resolved.chat, id });
    this.persistSentMessage(sent);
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
    const client = this.requireOpenClient();
    const resolved = this.resolveChat(to);
    const edited = await client.editMessage({
      chatId: this.targetOf(resolved),
      message: parseMessageId(id),
      text,
    });
    recordOutbound({ sql: this.sql, chat: resolved.chat, id });
    const row = normalizeTgMessage(mapMessage(edited));
    updateMessageRow({ sql: this.sql, row });
    this.persistBatch({
      events: [
        buildTgMessageUpdateEvent({
          chat: row.chat,
          id: row.id,
          sentByBridge: true,
          ts: Date.now(),
          body: row.body,
        }),
      ],
    });
    return { id };
  }

  override async deleteMessage({
    to,
    id,
  }: {
    to: string;
    id: string;
  }): Promise<IBridgeOk> {
    const client = this.requireOpenClient();
    const resolved = this.resolveChat(to);
    await client.deleteMessagesById(
      this.targetOf(resolved),
      [parseMessageId(id)],
      { revoke: true },
    );
    const sentByBridge = isOutbound({ sql: this.sql, chat: resolved.chat, id });
    deleteMessageRow({ sql: this.sql, chat: resolved.chat, id });
    this.persistBatch({
      events: [
        buildTgMessageDeleteEvent({
          chat: resolved.chat,
          id,
          sentByBridge,
          ts: Date.now(),
        }),
      ],
    });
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
    const client = this.requireOpenClient();
    const resolved = this.resolveChat(to);
    await client.sendReaction({
      chatId: this.targetOf(resolved),
      message: parseMessageId(id),
      emoji: emoji ?? null,
    });
    return { ok: true };
  }

  override async markRead({
    to,
    id,
  }: {
    to: string;
    id?: string | null | undefined;
  }): Promise<IBridgeOk> {
    const client = this.requireOpenClient();
    const resolved = this.resolveChat(to);
    if (id) {
      await client.readHistory(this.targetOf(resolved), {
        maxId: parseMessageId(id),
      });
    } else {
      await client.readHistory(this.targetOf(resolved));
    }
    return { ok: true };
  }

  override async typing({
    to,
    on,
  }: {
    to: string;
    on: boolean;
  }): Promise<IBridgeOk> {
    const client = this.requireOpenClient();
    const resolved = this.resolveChat(to);
    await client.setTyping({
      peerId: this.targetOf(resolved),
      status: on ? "typing" : "cancel",
      ...(resolved.topicId !== null ? { threadId: resolved.topicId } : {}),
    });
    return { ok: true };
  }

  async downloadMedia({
    chat,
    id,
  }: {
    chat: string;
    id: string;
  }): Promise<ITgDownloadedMedia> {
    try {
      const client = this.requireOpenClient();
      const resolved = this.resolveChat(chat);
      const messageId = parseMessageId(id);
      const [message] = await client.getMessages(this.targetOf(resolved), [
        messageId,
      ]);
      if (!message) throw new Error("telegram message not found");
      const media = message.media;
      if (!media) throw new Error("telegram message has no media");
      if (!(media instanceof FileLocation)) {
        throw new Error("telegram media is not downloadable");
      }
      const maxBytes = this.readMediaMaxBytes();
      const meta = readMediaDownloadMeta(media);
      this.assertMediaFits({ size: meta.size, maxBytes });
      const bytes = await client.downloadAsBuffer(media);
      this.assertMediaFits({ size: bytes.length, maxBytes });
      return {
        chat: resolved.chat,
        messageId: id,
        mime: meta.mime,
        fileName: meta.fileName,
        size: bytes.length,
        data: encodeBase64(bytes),
      };
    } catch (error) {
      this.recordError("media download", error);
      throw error;
    }
  }

  async createGroup({
    title,
    description,
  }: {
    title: string;
    description?: string | undefined;
  }): Promise<ITgCreatedGroup> {
    const client = this.requireOpenClient();
    const trimmed = title.trim();
    if (!trimmed) throw new Error("group title is required");
    const about = description?.trim();
    const created = await client.createSupergroup({
      title: trimmed,
      ...(about ? { description: about } : {}),
    });
    const chat = formatTgChatId({ chatId: created.id });
    this.peerCache.set(chat, created.inputPeer);
    this.rememberChat({ chat, id: chat });
    const result: ITgCreatedGroup = {
      chat,
      id: created.id,
      title: created.title,
      kind: created.chatType,
    };
    this.persistBatch({
      chats: [{ id: chat, name: created.title }],
      events: [
        {
          ts: Date.now(),
          kind: "tg.group.created",
          chat,
          sender: null,
          summary: `created ${created.chatType}: ${created.title}`,
          payload: result,
        },
      ],
    });
    return result;
  }

  async sendMedia(input: ITgSendMediaInput): Promise<IBridgeSendResult> {
    const client = this.requireOpenClient();
    const resolved = this.resolveChat(input.to);
    const bytes = decodeBase64(input.dataBase64);
    if (bytes.byteLength === 0) throw new Error("media data is empty");
    this.assertMediaFits({
      size: bytes.byteLength,
      maxBytes: this.readMediaMaxBytes(),
    });
    const media = this.buildInputMedia({
      kind: input.kind,
      bytes,
      fileName: input.fileName,
      mime: input.mime,
      caption: input.caption,
    });
    const sent = await client.sendMedia(
      this.targetOf(resolved),
      media,
      this.toThreadOptions(resolved.topicId),
    );
    const id = String(sent.id);
    recordOutbound({ sql: this.sql, chat: resolved.chat, id });
    this.persistSentMessage(sent);
    return { id };
  }

  private persistSentMessage(message: Message): void {
    const input = mapMessage(message);
    const row = normalizeTgMessage(input);
    const event = buildTgMessageEvent({
      row,
      sentByBridge: true,
      ts: Date.now(),
    });
    const media = normalizeTgMediaDraft({ message: input });
    this.rememberChat({ chat: row.chat, id: row.id });
    this.persistBatch({
      rows: [row],
      events: [event],
      chats: [{ id: row.chat, name: message.chat.displayName }],
      ...(media ? { media: [media] } : {}),
    });
  }

  private buildInputMedia({
    kind,
    bytes,
    fileName,
    mime,
    caption,
  }: {
    kind: ITgSendMediaKind;
    bytes: Uint8Array;
    fileName?: string | undefined;
    mime?: string | undefined;
    caption?: string | undefined;
  }) {
    const common = {
      ...(mime ? { fileMime: mime } : {}),
      ...(caption ? { caption } : {}),
    };
    if (kind === "photo") return InputMedia.photo(bytes, common);
    const params = { ...common, ...(fileName ? { fileName } : {}) };
    if (kind === "video") return InputMedia.video(bytes, params);
    if (kind === "audio") return InputMedia.audio(bytes, params);
    if (kind === "voice") return InputMedia.voice(bytes, params);
    return InputMedia.document(bytes, params);
  }

  private startLogin({
    method,
    phone,
  }: {
    method: ITgLoginMethod;
    phone?: string | undefined;
  }): void {
    if (this.loginRun) return;
    const abort = new AbortController();
    this.loginAbort = abort;
    this.resetLogin({ method });
    this.envPasswordFailed = false;
    this.loginRun = this.runLogin({ method, phone, abort }).finally(() => {
      if (this.loginAbort === abort) this.loginAbort = null;
      this.loginRun = null;
    });
  }

  private async runLogin({
    method,
    phone,
    abort,
  }: {
    method: ITgLoginMethod;
    phone?: string | undefined;
    abort: AbortController;
  }): Promise<void> {
    try {
      const client = await this.ensureLoginClient();
      const user = await this.authorize({
        client,
        method,
        phone,
        signal: abort.signal,
      });
      await this.finishLogin({ client, user });
    } catch (error) {
      await this.handleLoginError({ error, abort });
    }
  }

  private async ensureLoginClient(): Promise<TelegramClient> {
    await this.closeDriver();
    const client = this.ensureClient();
    await client.connect();
    return client;
  }

  private authorize({
    client,
    method,
    phone,
    signal,
  }: {
    client: TelegramClient;
    method: ITgLoginMethod;
    phone?: string | undefined;
    signal: AbortSignal;
  }): Promise<User> {
    if (method === "phone") {
      return this.authorizePhone({ client, phone, signal });
    }
    return client.signInQr({
      onUrlUpdated: (url, expires) => this.handleQrUrl(url, expires),
      onQrScanned: () => this.handleQrScanned(),
      password: () => this.nextPassword(),
      invalidPasswordCallback: () => this.handleInvalidInput("password"),
      abortSignal: signal,
    });
  }

  private authorizePhone({
    client,
    phone,
    signal,
  }: {
    client: TelegramClient;
    phone?: string | undefined;
    signal: AbortSignal;
  }): Promise<User> {
    if (!phone) throw new Error("phone number is required");
    return client.start({
      phone,
      code: () => this.nextCode(),
      codeSentCallback: (code) => this.handleCodeSent(code.phoneCodeHash),
      password: () => this.nextPassword(),
      invalidCodeCallback: (type) => this.handleInvalidInput(type),
      abortSignal: signal,
    });
  }

  private async finishLogin({
    client,
    user,
  }: {
    client: TelegramClient;
    user: User;
  }): Promise<void> {
    this.storeMe({
      id: String(user.id),
      displayName: user.displayName,
      username: user.username,
    });
    this.login = {
      ...this.login,
      phase: "done",
      error: null,
      qrUrl: null,
      expiresAt: null,
      phoneCodeHash: null,
    };
    this.envPasswordFailed = false;
    this.record("telegram login complete");
    if (!this.running) {
      await this.closeDriver();
      this.phase = "stopped";
      return;
    }
    await client.startUpdatesLoop();
    this.lastConnectionAt = Date.now();
    this.markOpen();
  }

  private async handleLoginError({
    error,
    abort,
  }: {
    error: unknown;
    abort: AbortController;
  }): Promise<void> {
    if (abort.signal.aborted) {
      if (this.loginAbort === abort) this.resetLogin({ method: null });
      return;
    }
    this.login.phase = "error";
    this.login.error = classifyTgError(error).text;
    this.recordError("login", error);
    await this.closeDriver();
    if (this.loginAbort === abort) {
      this.phase = this.running ? "pairing" : "stopped";
    }
  }

  private async cancelLogin(): Promise<void> {
    const run = this.loginRun;
    this.loginAbort?.abort();
    this.rejectWaiters(new Error("login cancelled"));
    if (run) await run;
    this.resetLogin({ method: null });
  }

  private rejectWaiters(reason: Error): void {
    const passwordWaiter = this.passwordWaiter;
    const codeWaiter = this.codeWaiter;
    this.passwordWaiter = null;
    this.codeWaiter = null;
    passwordWaiter?.reject(reason);
    codeWaiter?.reject(reason);
  }

  private resetLogin({ method }: { method: ITgLoginMethod | null }): void {
    this.passwordWaiter = null;
    this.codeWaiter = null;
    this.login = createLoginState(method);
  }

  private nextPassword(): Promise<string> {
    const envPassword = this.env.TG_PASSWORD;
    if (envPassword && !this.envPasswordFailed) {
      return Promise.resolve(envPassword);
    }
    this.login.phase = "password";
    this.login.attempt += 1;
    this.login.error = null;
    return new Promise<string>((resolve, reject) => {
      this.passwordWaiter = { resolve, reject };
    });
  }

  private nextCode(): Promise<string> {
    this.login.phase = "scanned";
    this.login.error = null;
    this.login.attempt += 1;
    return new Promise<string>((resolve, reject) => {
      this.codeWaiter = { resolve, reject };
    });
  }

  private handleQrUrl(url: string, expires: Date): void {
    this.login = {
      ...this.login,
      phase: "qr",
      qrUrl: url,
      expiresAt: expires.getTime(),
      phoneCodeHash: null,
      error: null,
    };
  }

  private handleQrScanned(): void {
    this.login = { ...this.login, phase: "scanned", error: null };
    this.record("login: qr scanned");
  }

  private handleCodeSent(phoneCodeHash: string): void {
    this.login = {
      ...this.login,
      phase: "scanned",
      phoneCodeHash,
      error: null,
    };
  }

  private handleInvalidInput(type: "code" | "password"): void {
    if (type === "password") {
      this.envPasswordFailed = Boolean(this.env.TG_PASSWORD);
      this.login.phase = "password";
      this.login.error = "password rejected";
      return;
    }
    this.login.phase = "scanned";
    this.login.error = "code rejected";
  }

  private buildLoginStatus(): ITgLoginStatus {
    const me = this.readStoredMe();
    const qrUrl = this.login.qrUrl;
    const qrSvg = qrUrl ? createTgQrSvg(qrUrl) : null;
    const phase: ITgLoginPhase =
      me && this.login.phase === "idle" ? "done" : this.login.phase;
    return {
      phase,
      method: this.login.method,
      configured: this.isConfigured(),
      paired: me !== null,
      qrUrl,
      qrSvg,
      expiresAt: this.login.expiresAt,
      error: this.login.error,
      me,
      phoneCodeHash: this.login.phoneCodeHash,
      attempt: this.login.attempt,
    };
  }

  private ensureClient(): TelegramClient {
    if (this.client) return this.client;
    const { apiId, apiHash } = this.readApiCredentials();
    const base = new BaseTelegramClient({
      apiId,
      apiHash,
      storage: this.session,
      crypto: new WebCryptoProvider({ wasmInput: wasmModule }),
      logLevel: LogManager.WARN,
      updates: { catchUp: true },
    });
    const client = new TelegramClient({ client: base });
    this.attachClientListeners(client);
    this.client = client;
    return client;
  }

  private attachClientListeners(client: TelegramClient): void {
    client.onConnectionState.add((state) => this.handleConnectionState(state));
    client.onUpdate.add((update) => this.handleUpdate(update));
    client.onRawUpdate.add((info) => this.handleRawUpdate(info));
    client.onError.add((error) => this.handleClientError(error));
  }

  private handleConnectionState(state: ConnectionState): void {
    this.connectionState = state;
    this.lastConnectionAt = Date.now();
    if (state === "offline") this.record("connection: offline");
  }

  private handleUpdate(update: ParsedUpdate): void {
    this.lastUpdateAt = Date.now();
    try {
      this.dispatchUpdate(update);
    } catch (error) {
      this.recordError("update", error);
    }
  }

  private dispatchUpdate(update: ParsedUpdate): void {
    if (update.name === "new_message") {
      this.handleIncomingMessage(update.data);
      return;
    }
    if (update.name === "edit_message") {
      this.handleEditedMessage(update.data);
      return;
    }
    if (update.name === "delete_message") {
      this.handleDeletedMessages(update.data);
      return;
    }
    if (update.name === "chat_member") {
      this.handleChatMember(update.data);
    }
  }

  private handleIncomingMessage(message: Message): void {
    if (message.isService) {
      this.handleServiceMessage(message);
      return;
    }
    const input = mapMessage(message);
    const row = normalizeTgMessage(input);
    const media = normalizeTgMediaDraft({ message: input });
    this.rememberChat({ chat: row.chat, id: row.id });
    if (getMessageRow({ sql: this.sql, chat: row.chat, id: row.id })) {
      if (media) this.persistBatch({ media: [media] });
      this.optionallyMarkRead(message);
      return;
    }
    const sentByBridge = isOutbound({
      sql: this.sql,
      chat: row.chat,
      id: row.id,
    });
    const event = buildTgMessageEvent({ row, sentByBridge, ts: Date.now() });
    const batch: IBridgeBatch = {
      rows: [row],
      events: [event],
      chats: [{ id: row.chat, name: message.chat.displayName }],
      ...(media ? { media: [media] } : {}),
    };
    this.persistBatch(batch);
    this.optionallyMarkRead(message);
  }

  private handleEditedMessage(message: Message): void {
    if (message.isService) return;
    const input = mapMessage(message);
    const row = normalizeTgMessage(input);
    const sentByBridge = isOutbound({
      sql: this.sql,
      chat: row.chat,
      id: row.id,
    });
    const event = buildTgMessageUpdateEvent({
      chat: row.chat,
      id: row.id,
      sentByBridge,
      ts: Date.now(),
      body: row.body,
    });
    this.persistBatch({
      rows: [row],
      events: [event],
      chats: [{ id: row.chat, name: message.chat.displayName }],
    });
  }

  private handleDeletedMessages(update: DeleteMessageUpdate): void {
    const baseChat =
      update.channelId === null
        ? null
        : formatTgChatId({ chatId: update.channelId });
    const ts = Date.now();
    const events: IBridgeEventDraft[] = [];
    for (const messageId of update.messageIds) {
      const id = String(messageId);
      const chat = this.recentChats.get(id) ?? baseChat;
      const sentByBridge =
        chat !== null && isOutbound({ sql: this.sql, chat, id });
      this.recentChats.delete(id);
      events.push(buildTgMessageDeleteEvent({ chat, id, sentByBridge, ts }));
    }
    this.persistBatch({ events });
  }

  private handleChatMember(update: ChatMemberUpdate): void {
    const chat = formatTgChatId({ chatId: update.chat.id });
    const action = `member_${update.type}`;
    const detail = `${update.user.displayName} (${update.type})`;
    const event = buildTgServiceEvent({
      chat,
      sender: update.actor.displayName,
      action,
      detail,
      ts: Date.now(),
    });
    this.persistBatch({
      events: [event],
      chats: [{ id: chat, name: update.chat.displayName }],
    });
  }

  private handleServiceMessage(message: Message): void {
    const input = mapServiceMessage(message);
    const chat = formatTgChatId({
      chatId: input.chatId,
      topicId: input.topicId,
    });
    const event = buildTgServiceEvent({
      chat,
      sender: input.sender,
      action: input.action,
      detail: input.detail,
      ts: Date.now(),
    });
    this.persistBatch({
      events: [event],
      chats: [{ id: chat, name: message.chat.displayName }],
    });
  }

  private handleRawUpdate(info: RawUpdateInfo): void {
    this.lastUpdateAt = Date.now();
    try {
      const reaction = mapReactionUpdate(info);
      if (reaction) this.handleReaction(reaction);
    } catch (error) {
      this.recordError("raw update", error);
    }
  }

  private handleReaction(reaction: ITgMappedReaction): void {
    const chat = formatTgChatId({
      chatId: reaction.chatId,
      topicId: reaction.topicId,
    });
    const sentByBridge = isOutbound({
      sql: this.sql,
      chat,
      id: reaction.id,
    });
    const event = buildTgReactionEvent({
      chat,
      id: reaction.id,
      emoji: reaction.emoji,
      sentByBridge,
      ts: Date.now(),
    });
    this.persistBatch({ events: [event] });
  }

  private handleClientError(error: Error): void {
    const info = classifyTgError(error);
    if (info.kind === "auth") {
      void this.stopForAuthLoss(info.text);
      return;
    }
    this.recordError("client", error);
  }

  private async handleConnectError(error: unknown): Promise<void> {
    this.connectingSince = null;
    const info = classifyTgError(error);
    if (info.kind === "auth") {
      await this.stopForAuthLoss(info.text);
      return;
    }
    if (info.kind === "flood") {
      await this.pauseForFlood(info);
      return;
    }
    this.failures += 1;
    this.phase = "reconnecting";
    this.recordError("connect", error);
    await this.closeDriver();
    await this.scheduleAlarm(this.retryDelay());
  }

  private async pauseForFlood(info: ITgErrorInfo): Promise<void> {
    const waitMs = Math.max(1_000, (info.seconds ?? 1) * 1_000);
    this.failures += 1;
    this.phase = "reconnecting";
    this.recordError(
      "flood",
      `wait ${Math.ceil(waitMs / 1_000)}s: ${info.text}`,
    );
    await this.closeDriver();
    await this.scheduleAlarm(Math.min(waitMs, MAX_FLOOD_PAUSE_MS));
  }

  private async stopForAuthLoss(text: string): Promise<void> {
    if (this.authStopping) return;
    this.authStopping = true;
    this.clearPairing();
    this.recordError("auth", text);
    await this.stopAfterClose({
      status: 401,
      text: `telegram session invalid: ${text}`,
    });
    this.authStopping = false;
  }

  private optionallyMarkRead(message: Message): void {
    if (this.env.TG_MARK_READ_ON_INBOUND !== "1") return;
    if (message.isOutgoing) return;
    const client = this.client;
    if (!client) return;
    void client.readHistory(message.chat.id).catch((error: unknown) => {
      this.recordError("mark read", error);
    });
  }

  private rememberChat({ chat, id }: { chat: string; id: string }): void {
    this.recentChats.set(id, chat);
    if (this.recentChats.size <= MAX_RECENT_CHATS) return;
    const oldest = this.recentChats.keys().next().value;
    if (oldest !== undefined) this.recentChats.delete(oldest);
  }

  private requireOpenClient(): TelegramClient {
    if (!this.isDriverPaired()) {
      throw new Error("telegram bridge is not paired; log in first");
    }
    const client = this.client;
    if (!client || this.phase !== "open") {
      throw new Error("telegram bridge is not connected");
    }
    return client;
  }

  private resolveChat(to: string): ITgMappedChat {
    const parsed = parseTgChatId(to);
    const base = formatTgChatId({ chatId: parsed.chatId });
    const peer = this.peerCache.get(base);
    return {
      ...parsed,
      chat: formatTgChatId(parsed),
      ...(peer === undefined ? {} : { peer }),
    };
  }

  private targetOf(resolved: ITgMappedChat): InputPeerLike {
    return resolved.peer ?? resolved.chatId;
  }

  private toThreadOptions(
    topicId: number | null,
  ): { threadId: number } | undefined {
    return topicId === null ? undefined : { threadId: topicId };
  }

  private assertMediaFits({
    size,
    maxBytes,
  }: {
    size: number | null;
    maxBytes: number;
  }): void {
    if (size === null) return;
    if (size > maxBytes) {
      throw new Error(`telegram media exceeds ${maxBytes} bytes`);
    }
  }

  private readMediaMaxBytes(): number {
    return parsePositiveInt(
      this.env.TG_MEDIA_MAX_BYTES,
      DEFAULT_MEDIA_MAX_BYTES,
    );
  }

  private isConfigured(): boolean {
    const rawId = this.env.TG_API_ID;
    const hash = this.env.TG_API_HASH;
    if (!rawId || !hash) return false;
    const apiId = Number(rawId);
    return Number.isInteger(apiId) && apiId > 0;
  }

  private requireConfigured(): void {
    if (!this.isConfigured()) {
      throw new Error("TG_API_ID and TG_API_HASH must be set");
    }
  }

  private readApiCredentials(): { apiId: number; apiHash: string } {
    this.requireConfigured();
    const apiId = Number(this.env.TG_API_ID);
    const apiHash = this.env.TG_API_HASH ?? "";
    return { apiId, apiHash };
  }

  private readStoredMe(): ITgMeInfo | null {
    const raw = getMeta({ sql: this.sql, key: TG_ME_KEY });
    if (!raw) return null;
    try {
      const parsed: unknown = JSON.parse(raw);
      return isMeInfo(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  private storeMe(me: ITgMeInfo): void {
    setMeta({ sql: this.sql, key: TG_ME_KEY, value: JSON.stringify(me) });
  }

  private clearPairing(): void {
    setMeta({ sql: this.sql, key: TG_ME_KEY, value: "" });
    this.session.wipe();
    this.lastUpdateAt = null;
    this.lastConnectionAt = null;
  }
}
