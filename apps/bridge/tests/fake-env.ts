import type {
  IBridgeMediaJob,
  IBridgeMediaRow,
  IBridgeStatus,
  IBridgeWebhookRow,
} from "@rusintez/chat-dob";
import type { IRagAi, IRagAiSearchNamespace } from "@rusintez/chat-dob/rag";
import type {
  ICorpusExportParams,
  IRagCorpusBucket,
  IRagIndexParams,
} from "@rusintez/chat-dob/rag/workflows";
import type { ITgLoginStatus } from "@rusintez/chat-dob/telegram";

import type {
  IEnv,
  IMediaBucket,
  IMediaObject,
  ITgBridgeStub,
  IWaBridgeStub,
} from "../src/env.ts";

export type IStubCall = {
  readonly method: string;
  readonly args: unknown;
};

export type IFakeStub = {
  readonly stub: IWaBridgeStub;
  readonly calls: IStubCall[];
};

export type IFakeTgStub = {
  readonly stub: ITgBridgeStub;
  readonly calls: IStubCall[];
};

export type IFakeEnvOptions = {
  readonly stub?: IWaBridgeStub;
  readonly tgStub?: ITgBridgeStub;
  readonly driver?: "wa" | "tg";
  readonly token?: string;
  readonly bucket?: IMediaBucket;
  readonly bridgeId?: string;
  readonly corpusBucket?: IRagCorpusBucket;
  readonly corpusWorkflow?: Workflow<ICorpusExportParams>;
  readonly ragWorkflow?: Workflow<IRagIndexParams>;
  readonly ai?: IRagAi;
  readonly aiSearch?: IRagAiSearchNamespace;
  readonly ragInstanceId?: string;
  readonly ragOcrInstanceId?: string;
};

const BASE_STATUS: IBridgeStatus = {
  driver: "whatsapp",
  running: false,
  phase: "stopped",
  healthy: false,
  paired: false,
  qr: null,
  alarmAt: null,
  boots: 1,
  opens: 0,
  disconnects: 0,
  lastCloseCode: null,
  sockets: 0,
  alarms: 0,
  messages: 0,
  lastOpenAt: null,
  lastMessageAt: null,
  lastFrameAt: null,
  connectedAt: null,
  historyProgress: null,
  lastError: null,
  media: { pending: 0, running: 0, done: 0, error: 0 },
  capabilities: {
    edit: true,
    delete: true,
    react: true,
    read: false,
    typing: true,
    media: true,
    history: true,
  },
  events: [],
};

export const createStatus = (
  overrides: Partial<IBridgeStatus> = {},
): IBridgeStatus => {
  return Object.assign({}, BASE_STATUS, overrides);
};

export const createMediaRow = (
  overrides: Partial<IBridgeMediaRow> = {},
): IBridgeMediaRow => {
  return Object.assign(
    {
      chat: "chat-1",
      messageId: "msg-1",
      kind: "image",
      mime: "image/png",
      fileName: "photo.png",
      size: 3,
      status: "done",
      workflowId: null,
      r2Key: "media/chat-1/msg-1.png",
      error: null,
      ts: 1000,
      updatedAt: 2000,
    },
    overrides,
  );
};

export const createWebhookRow = (
  overrides: Partial<IBridgeWebhookRow> = {},
): IBridgeWebhookRow => {
  return Object.assign(
    {
      id: "wh-1",
      url: "https://example.com/hook",
      kinds: [],
      cursor: 0,
      attempts: 0,
      nextAttemptAt: null,
      lastAttemptAt: null,
      lastError: null,
      createdAt: 1000,
    },
    overrides,
  );
};

export const createFakeStub = (
  overrides: Partial<IWaBridgeStub> = {},
): IFakeStub => {
  const calls: IStubCall[] = [];
  const record = <T>(method: string, args: unknown, result: T) => {
    calls.push({ method, args });
    return Promise.resolve(result);
  };
  const base: IWaBridgeStub = {
    status: () => record("status", undefined, createStatus()),
    start: () =>
      record(
        "start",
        undefined,
        createStatus({ running: true, phase: "open" }),
      ),
    stop: () => record("stop", undefined, createStatus()),
    logout: () => record("logout", undefined, createStatus()),
    messages: (args) => record("messages", args, []),
    chats: (limit) => record("chats", limit, []),
    events: (args) =>
      record("events", args, {
        events: [],
        cursor: args.since,
        hasMore: false,
      }),
    eventLog: (limit) => record("eventLog", limit, []),
    send: (args) => record("send", args, { id: "out-1" }),
    edit: (args) => record("edit", args, { id: args.id }),
    deleteMessage: (args) => record("deleteMessage", args, { ok: true }),
    react: (args) => record("react", args, { ok: true }),
    markRead: (args) => record("markRead", args, { ok: true }),
    typing: (args) => record("typing", args, { ok: true }),
    media: (args) => record("media", args, []),
    mediaStats: () => record("mediaStats", undefined, []),
    getMedia: (args) => record("getMedia", args, null),
    getMediaRow: (args) => record("getMediaRow", args, null),
    updateMedia: (args) => {
      calls.push({ method: "updateMedia", args });
      return Promise.resolve();
    },
    drainMedia: (limit) => record("drainMedia", limit, 2),
    retryMedia: (limit) => record("retryMedia", limit, 1),
    exportMessageGroups: (args) =>
      record("exportMessageGroups", args, {
        groups: [],
        cursor: null,
        done: true,
      }),
    exportMediaGroups: (args) =>
      record("exportMediaGroups", args, {
        groups: [],
        cursor: null,
        done: true,
      }),
    conversionStats: () => record("conversionStats", undefined, []),
    updateMediaConversion: (args) => {
      calls.push({ method: "updateMediaConversion", args });
      return Promise.resolve();
    },
    listWebhooks: () => record("listWebhooks", undefined, []),
    subscribe: (args) => record("subscribe", args, createWebhookRow()),
    unsubscribe: (id) => record("unsubscribe", id, { ok: true }),
    flushDeliveries: () => record("flushDeliveries", undefined, 0),
    refreshMedia: (args) =>
      record("refreshMedia", args, { directPath: null, url: null }),
  };
  const stub = Object.assign({}, base, overrides);
  return { stub, calls };
};

const LOGIN_STATUS: ITgLoginStatus = {
  phase: "qr",
  method: "qr",
  configured: true,
  paired: false,
  qrUrl: "tg://login?token=test",
  qrSvg: "<svg></svg>",
  expiresAt: 123,
  error: null,
  me: null,
  phoneCodeHash: null,
  attempt: 0,
};

export const createFakeTgStub = (
  overrides: Partial<ITgBridgeStub> = {},
): IFakeTgStub => {
  const base = createFakeStub();
  const calls = base.calls;
  const record = <T>(method: string, args: unknown, result: T) => {
    calls.push({ method, args });
    return Promise.resolve(result);
  };
  const tg: ITgBridgeStub = {
    ...base.stub,
    loginStatus: () => record("loginStatus", undefined, LOGIN_STATUS),
    loginQr: () => record("loginQr", undefined, LOGIN_STATUS),
    loginPhone: (args) => record("loginPhone", args, LOGIN_STATUS),
    loginCode: (args) =>
      record("loginCode", args, { ...LOGIN_STATUS, phase: "scanned" }),
    loginPassword: (args) =>
      record("loginPassword", args, { ...LOGIN_STATUS, phase: "done" }),
    relogin: () => record("relogin", undefined, LOGIN_STATUS),
    importSession: (args) =>
      record("importSession", args, {
        ...LOGIN_STATUS,
        phase: "done",
        paired: true,
      }),
    createGroup: (args) =>
      record("createGroup", args, {
        chat: "tg:-100123",
        id: -100123,
        title: args.title,
        kind: "supergroup",
      }),
    sendMedia: (args) => record("sendMedia", args, { id: "media-out-1" }),
    downloadMedia: (args) =>
      record("downloadMedia", args, {
        chat: args.chat,
        messageId: args.id,
        mime: "image/png",
        fileName: "a.png",
        size: 3,
        data: btoa("abc"),
      }),
    ...overrides,
  };
  return { stub: tg, calls };
};

export const createFakeBucket = (
  objects: Record<
    string,
    { readonly bytes: string; readonly contentType?: string }
  >,
): IMediaBucket => {
  return {
    get: async (key: string) => {
      const found = objects[key];
      if (!found) return null;
      const data = new TextEncoder().encode(found.bytes);
      const object: IMediaObject = {
        body: new Response(data).body ?? new ReadableStream<Uint8Array>(),
        size: data.byteLength,
        httpMetadata: {
          contentType: found.contentType ?? "application/octet-stream",
        },
      };
      return object;
    },
  };
};

export const createFakeEnv = (options: IFakeEnvOptions = {}): IEnv => {
  const stub = options.stub ?? createFakeStub().stub;
  const workflow = {} as unknown as Workflow<IBridgeMediaJob>;
  const tgNamespace =
    options.tgStub === undefined
      ? undefined
      : {
          idFromName: (name: string) => name,
          get: () => options.tgStub as ITgBridgeStub,
        };
  const env: IEnv = {
    WA_SYNC: {
      idFromName: (name: string) => name,
      get: () => stub,
    },
    MEDIA_BUCKET: options.bucket ?? { get: async () => null },
    MEDIA_WORKFLOW: workflow,
    ...(options.corpusBucket === undefined
      ? {}
      : { CORPUS_BUCKET: options.corpusBucket }),
    ...(options.corpusWorkflow === undefined
      ? {}
      : { CORPUS_WORKFLOW: options.corpusWorkflow }),
    ...(options.ragWorkflow === undefined
      ? {}
      : { RAG_WORKFLOW: options.ragWorkflow }),
    ...(options.ai === undefined ? {} : { AI: options.ai }),
    ...(options.aiSearch === undefined ? {} : { AI_SEARCH: options.aiSearch }),
    ...(options.ragInstanceId === undefined
      ? {}
      : { RAG_INSTANCE_ID: options.ragInstanceId }),
    ...(options.ragOcrInstanceId === undefined
      ? {}
      : { RAG_OCR_INSTANCE_ID: options.ragOcrInstanceId }),
    ...(tgNamespace === undefined ? {} : { TG_SYNC: tgNamespace }),
    ...(options.driver === undefined ? {} : { BRIDGE_DRIVER: options.driver }),
    ...(options.token === undefined ? {} : { BRIDGE_TOKEN: options.token }),
    ...(options.bridgeId === undefined ? {} : { BRIDGE_ID: options.bridgeId }),
  };
  return env;
};
