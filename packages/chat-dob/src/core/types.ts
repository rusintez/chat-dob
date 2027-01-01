export type IBridgeDriverName = string;

export type IBridgeDriverChoice = "wa" | "tg";

export const BRIDGE_DRIVER_HEADER = "x-chat-dob-driver";

export type IBridgePhase =
  | "stopped"
  | "connecting"
  | "pairing"
  | "open"
  | "reconnecting";

export type IBridgeCapabilities = {
  readonly edit: boolean;
  readonly delete: boolean;
  readonly react: boolean;
  readonly read: boolean;
  readonly typing: boolean;
  readonly media: boolean;
  readonly history: boolean;
};

export const NO_CAPABILITIES: IBridgeCapabilities = {
  edit: false,
  delete: false,
  react: false,
  read: false,
  typing: false,
  media: false,
  history: false,
};

export type IBridgeMessageRow = {
  readonly id: string;
  readonly chat: string;
  readonly ts: number;
  readonly fromMe: boolean;
  readonly sender: string | null;
  readonly kind: string;
  readonly body: string;
};

export type IBridgeChatRow = {
  readonly id: string;
  readonly name: string | null;
  readonly lastTs: number;
  readonly messages: number;
  readonly preview: string;
};

export type IBridgeEventDraft = {
  readonly ts: number;
  readonly kind: string;
  readonly chat: string | null;
  readonly sender: string | null;
  readonly summary: string;
  readonly payload?: unknown;
};

export type IBridgeEventRow = {
  readonly seq: number;
  readonly ts: number;
  readonly kind: string;
  readonly chat: string | null;
  readonly sender: string | null;
  readonly summary: string;
  readonly payload: unknown;
};

export type IBridgeEventsPage = {
  readonly events: readonly IBridgeEventRow[];
  readonly cursor: number;
  readonly hasMore: boolean;
};

export type IBridgeSendResult = { readonly id: string | null };

export type IBridgeOk = { readonly ok: boolean };

export type IBridgeMediaKind =
  | "image"
  | "video"
  | "audio"
  | "document"
  | "sticker"
  | string;

export type IBridgeMediaStatus = "pending" | "running" | "done" | "error";

export type IBridgeMediaDraft = {
  readonly chat: string;
  readonly messageId: string;
  readonly kind: IBridgeMediaKind;
  readonly fromMe: boolean;
  readonly participant: string | null;
  readonly mime: string | null;
  readonly fileName: string | null;
  readonly size: number | null;
  readonly mediaKey: string;
  readonly directPath: string | null;
  readonly url: string | null;
  readonly ts: number;
};

export type IBridgeMediaJob = {
  readonly chat: string;
  readonly messageId: string;
  readonly kind: IBridgeMediaKind;
  readonly mediaKey: string;
  readonly directPath: string | null;
  readonly url: string | null;
  readonly mime: string | null;
  readonly fileName: string | null;
  readonly size: number | null;
};

export type IBridgeMediaStored = IBridgeMediaJob & {
  readonly fromMe: boolean;
  readonly participant: string | null;
};

/** Workflow payload: the job plus its owning tenant id. */
export type IBridgeMediaWorkflowJob = IBridgeMediaJob & {
  readonly tenantId?: string;
};

export type IBridgeMediaRow = {
  readonly chat: string;
  readonly messageId: string;
  readonly kind: IBridgeMediaKind;
  readonly mime: string | null;
  readonly fileName: string | null;
  readonly size: number | null;
  readonly status: IBridgeMediaStatus;
  readonly workflowId: string | null;
  readonly r2Key: string | null;
  readonly error: string | null;
  readonly ts: number;
  readonly updatedAt: number;
};

export type IBridgeMediaConversionStatus = "done" | "error" | "skipped";

export type IBridgeMediaConversionResult = {
  readonly status: IBridgeMediaConversionStatus;
  readonly text: string | null;
  readonly error: string | null;
  readonly tokens: number | null;
  readonly model: string;
};

export type IBridgeMediaConversionCount = {
  readonly status: string;
  readonly n: number;
  readonly tokens: number;
};

export type IBridgeCorpusGroupCursor = {
  readonly chat: string;
  readonly month: string;
};

export type IBridgeCorpusMessageRow = IBridgeMessageRow & {
  readonly chatName: string | null;
};

export type IBridgeCorpusMessageGroup = {
  readonly chat: string;
  readonly chatName: string | null;
  readonly month: string;
  readonly rows: readonly IBridgeCorpusMessageRow[];
};

export type IBridgeCorpusMessageGroupsPage = {
  readonly groups: readonly IBridgeCorpusMessageGroup[];
  readonly cursor: IBridgeCorpusGroupCursor | null;
  readonly done: boolean;
};

export type IBridgeCorpusMediaRow = {
  readonly chat: string;
  readonly chatName: string | null;
  readonly messageId: string;
  readonly kind: IBridgeMediaKind;
  readonly mime: string | null;
  readonly fileName: string | null;
  readonly size: number | null;
  readonly r2Key: string | null;
  readonly ts: number;
  readonly fromMe: boolean;
  readonly participant: string | null;
  readonly body: string | null;
};

export type IBridgeCorpusMediaGroup = {
  readonly chat: string;
  readonly chatName: string | null;
  readonly month: string;
  readonly rows: readonly IBridgeCorpusMediaRow[];
};

export type IBridgeCorpusMediaGroupsPage = {
  readonly groups: readonly IBridgeCorpusMediaGroup[];
  readonly cursor: IBridgeCorpusGroupCursor | null;
  readonly done: boolean;
};

export type IBridgeMediaCounts = {
  readonly pending: number;
  readonly running: number;
  readonly done: number;
  readonly error: number;
};

export type IBridgeMediaKindCount = {
  readonly kind: string;
  readonly status: string;
  readonly n: number;
};

export type IBridgeWebhookRow = {
  readonly id: string;
  readonly url: string;
  readonly kinds: readonly string[];
  readonly cursor: number;
  readonly attempts: number;
  readonly nextAttemptAt: number | null;
  readonly lastAttemptAt: number | null;
  readonly lastError: string | null;
  readonly createdAt: number;
};

export type IBridgeWebhookBatch = {
  readonly bridgeId: string;
  readonly driver: string;
  readonly events: readonly IBridgeEventRow[];
};

export type IBridgeStatus = {
  readonly driver: IBridgeDriverName;
  readonly running: boolean;
  readonly phase: IBridgePhase;
  readonly healthy: boolean;
  readonly paired: boolean;
  readonly qr: string | null;
  readonly alarmAt: number | null;
  readonly boots: number;
  readonly opens: number;
  readonly disconnects: number;
  readonly lastCloseCode: number | null;
  readonly sockets: number;
  readonly alarms: number;
  readonly messages: number;
  readonly lastOpenAt: number | null;
  readonly lastMessageAt: number | null;
  readonly lastFrameAt: number | null;
  readonly connectedAt: number | null;
  readonly historyProgress: number | null;
  readonly lastError: string | null;
  readonly media: IBridgeMediaCounts;
  readonly capabilities: IBridgeCapabilities;
  readonly events: readonly string[];
};

export type IBridgeSubscribeInput = {
  readonly url: string;
  readonly secret: string;
  readonly kinds?: readonly string[] | undefined;
};

export type IBridgeEnv = {
  readonly BRIDGE_ALARM_INTERVAL_MS?: string | undefined;
  readonly BRIDGE_RECONNECT_DELAY_MS?: string | undefined;
  readonly BRIDGE_STALE_OPEN_MS?: string | undefined;
  readonly BRIDGE_CONNECT_TIMEOUT_MS?: string | undefined;
};

export type IBridgeRpc = {
  status(): Promise<IBridgeStatus>;
  start(): Promise<IBridgeStatus>;
  stop(): Promise<IBridgeStatus>;
  logout(): Promise<IBridgeStatus>;
  messages(args: {
    limit: number;
    chat?: string | null | undefined;
  }): Promise<IBridgeMessageRow[]>;
  chats(limit: number): Promise<IBridgeChatRow[]>;
  events(args: {
    since: number;
    limit: number;
    kinds?: readonly string[] | undefined;
    chat?: string | null | undefined;
  }): Promise<IBridgeEventsPage>;
  eventLog(limit: number): Promise<IBridgeEventRow[]>;
  send(args: { to: string; text: string }): Promise<IBridgeSendResult>;
  edit(args: {
    to: string;
    id: string;
    text: string;
  }): Promise<IBridgeSendResult>;
  deleteMessage(args: { to: string; id: string }): Promise<IBridgeOk>;
  react(args: {
    to: string;
    id: string;
    emoji: string | null;
  }): Promise<IBridgeOk>;
  markRead(args: {
    to: string;
    id?: string | null | undefined;
  }): Promise<IBridgeOk>;
  typing(args: { to: string; on: boolean }): Promise<IBridgeOk>;
  media(args: {
    limit: number;
    chat?: string | null | undefined;
  }): Promise<IBridgeMediaRow[]>;
  mediaStats(): Promise<IBridgeMediaKindCount[]>;
  getMedia(args: {
    chat: string;
    id: string;
  }): Promise<IBridgeMediaStored | null>;
  getMediaRow(args: {
    chat: string;
    id: string;
  }): Promise<IBridgeMediaRow | null>;
  updateMedia(args: {
    chat: string;
    id: string;
    status: "done" | "error";
    r2Key?: string | null | undefined;
    error?: string | null | undefined;
  }): Promise<void>;
  drainMedia(limit: number): Promise<number>;
  retryMedia(limit: number): Promise<number>;
  exportMessageGroups(args: {
    cursor: IBridgeCorpusGroupCursor | null;
    limit: number;
  }): Promise<IBridgeCorpusMessageGroupsPage>;
  exportMediaGroups(args: {
    cursor: IBridgeCorpusGroupCursor | null;
    limit: number;
    storedOnly?: boolean | undefined;
  }): Promise<IBridgeCorpusMediaGroupsPage>;
  conversionStats(): Promise<IBridgeMediaConversionCount[]>;
  updateMediaConversion(args: {
    chat: string;
    id: string;
    status: string;
    tokens: number | null;
    error: string | null;
    model: string | null;
  }): Promise<void>;
  listWebhooks(): Promise<IBridgeWebhookRow[]>;
  subscribe(args: IBridgeSubscribeInput): Promise<IBridgeWebhookRow>;
  unsubscribe(id: string): Promise<IBridgeOk>;
  flushDeliveries(): Promise<number>;
};

export type IWebhookEventPayload = {
  readonly id: string;
  readonly chat: string;
  readonly ts: number;
  readonly fromMe: boolean;
  readonly sender: string | null;
  readonly kind: string;
  readonly body: string;
  readonly sentByBridge: boolean;
};
