import type {
  IBridgeDriverChoice,
  IBridgeMediaWorkflowJob,
  IBridgeRpc,
} from "@rusintez/chat-dob";
import type { IRagAi, IRagAiSearchNamespace } from "@rusintez/chat-dob/rag";
import type {
  ICorpusExportParams,
  IRagCorpusBucket,
  IRagIndexParams,
} from "@rusintez/chat-dob/rag/workflows";
import type {
  ITgCreatedGroup,
  ITgDownloadedMedia,
  ITgLoginStatus,
  ITgSendMediaInput,
} from "@rusintez/chat-dob/telegram";

import { assertHttp } from "./errors.ts";

export type IWaBridgeStub = IBridgeRpc & {
  refreshMedia?(args: {
    chat: string;
    id: string;
  }): Promise<{ directPath: string | null; url: string | null }>;
};

export type ITgLoginStub = {
  loginStatus(): Promise<ITgLoginStatus>;
  loginQr(): Promise<ITgLoginStatus>;
  loginPhone(args: { phone: string }): Promise<ITgLoginStatus>;
  loginCode(args: { code: string }): Promise<ITgLoginStatus>;
  loginPassword(args: { password: string }): Promise<ITgLoginStatus>;
  relogin(): Promise<ITgLoginStatus>;
  importSession(args: { session: string }): Promise<ITgLoginStatus>;
  createGroup(args: {
    title: string;
    description?: string | undefined;
  }): Promise<ITgCreatedGroup>;
  sendMedia(input: ITgSendMediaInput): Promise<{ readonly id: string | null }>;
  downloadMedia(args: {
    chat: string;
    id: string;
  }): Promise<ITgDownloadedMedia>;
};

export type ITgBridgeStub = IBridgeRpc & ITgLoginStub;

// Structural view of a Durable Object namespace. The real binding is a
// `DurableObjectNamespace` whose RPC stub implements the matching interface;
// keeping this narrow lets tests pass a fake namespace.
export type IWaSyncNamespace = {
  readonly idFromName: (name: string) => unknown;
  readonly get: (id: unknown) => IWaBridgeStub;
};

export type ITgSyncNamespace = {
  readonly idFromName: (name: string) => unknown;
  readonly get: (id: unknown) => ITgBridgeStub;
};

// Narrow R2 view: the app only streams objects by key. The real binding is an
// `R2Bucket`; its object bodies satisfy this shape.
export type IMediaObject = {
  readonly body: ReadableStream;
  readonly size: number;
  readonly httpMetadata?:
    | { readonly contentType?: string | undefined }
    | undefined;
};

export type IMediaBucket = {
  readonly get: (key: string) => Promise<IMediaObject | null>;
};

export type IEnv = {
  readonly WA_SYNC: IWaSyncNamespace;
  readonly TG_SYNC?: ITgSyncNamespace | undefined;
  readonly MEDIA_BUCKET: IMediaBucket;
  readonly MEDIA_WORKFLOW: Workflow<IBridgeMediaWorkflowJob>;
  readonly CORPUS_BUCKET?: IRagCorpusBucket | undefined;
  readonly CORPUS_WORKFLOW?: Workflow<ICorpusExportParams> | undefined;
  readonly RAG_WORKFLOW?: Workflow<IRagIndexParams> | undefined;
  readonly AI?: IRagAi | undefined;
  readonly AI_SEARCH?: IRagAiSearchNamespace | undefined;
  readonly RAG_INSTANCE_ID?: string | undefined;
  readonly RAG_OCR_INSTANCE_ID?: string | undefined;
  readonly BRIDGE_TOKEN?: string | undefined;
  readonly BRIDGE_ID?: string | undefined;
  readonly BRIDGE_DRIVER?: string | undefined;
  readonly BRIDGE_ALARM_INTERVAL_MS?: string | undefined;
  readonly BRIDGE_RECONNECT_DELAY_MS?: string | undefined;
  readonly BRIDGE_STALE_OPEN_MS?: string | undefined;
  readonly BRIDGE_CONNECT_TIMEOUT_MS?: string | undefined;
  readonly WA_FULL_HISTORY?: string | undefined;
  readonly WA_PRESENCE_SUBSCRIBE?: string | undefined;
  readonly WA_MEDIA_ALARM_LIMIT?: string | undefined;
  readonly TG_API_ID?: string | undefined;
  readonly TG_API_HASH?: string | undefined;
  readonly TG_MARK_READ_ON_INBOUND?: string | undefined;
  readonly TG_MEDIA_MAX_BYTES?: string | undefined;
};

/** Legacy env names: `BRIDGE_ID` and `resolveBridgeId` name the tenant id. */
export const DEFAULT_BRIDGE_ID = "default";

export const resolveBridgeId = (env: IEnv) => {
  const id = env.BRIDGE_ID?.trim();
  return id ? id : DEFAULT_BRIDGE_ID;
};

export const getDefaultDriver = (env: IEnv): IBridgeDriverChoice => {
  const raw = env.BRIDGE_DRIVER?.trim().toLowerCase();
  return raw === "tg" ? "tg" : "wa";
};

export const parseDriverChoice = (
  value: string | undefined,
): IBridgeDriverChoice | null => {
  const raw = value?.trim().toLowerCase();
  if (raw === "wa" || raw === "tg") return raw;
  return null;
};

// `/api/whatsapp/*` and `/api/telegram/*` are the canonical driver-scoped APIs.
export const getDriverChoiceOfRoute = (
  name: string,
): IBridgeDriverChoice | null => {
  if (name === "whatsapp") return "wa";
  if (name === "telegram") return "tg";
  return null;
};

export const getStub = (
  env: IEnv,
  driver: IBridgeDriverChoice = getDefaultDriver(env),
): IBridgeRpc => {
  if (driver === "tg") {
    const namespace = env.TG_SYNC;
    assertHttp(namespace, {
      message: "telegram driver not configured",
      status: 503,
    });
    return namespace.get(namespace.idFromName(resolveBridgeId(env)));
  }
  return env.WA_SYNC.get(env.WA_SYNC.idFromName(resolveBridgeId(env)));
};

export const getTgStub = (env: IEnv): ITgBridgeStub | null => {
  const namespace = env.TG_SYNC;
  if (!namespace) return null;
  return namespace.get(namespace.idFromName(resolveBridgeId(env)));
};
