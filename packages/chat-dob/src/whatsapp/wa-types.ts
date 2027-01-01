import type { IBridgeEnv, IBridgeMediaWorkflowJob } from "../core/types.ts";

export type IWaMediaKind = "image" | "video" | "audio" | "document" | "sticker";

export type IWaMediaLocation = {
  readonly directPath: string | null;
  readonly url: string | null;
};

/** Minimal surface the media workflow needs from the bridge Durable Object. */
export type IWaSyncStub = Rpc.DurableObjectBranded & {
  updateMedia(args: {
    chat: string;
    id: string;
    status: "done" | "error";
    r2Key?: string | null | undefined;
    error?: string | null | undefined;
  }): Promise<void>;
  refreshMedia(args: { chat: string; id: string }): Promise<IWaMediaLocation>;
};

export type IWaWorkflowEnv = {
  readonly WA_SYNC: DurableObjectNamespace<IWaSyncStub>;
  readonly MEDIA_BUCKET: R2Bucket;
  /** Durable Object name that owns this bridge; defaults to "default". */
  readonly BRIDGE_ID?: string | undefined;
};

export type IWaBridgeEnv = IBridgeEnv & {
  readonly MEDIA_WORKFLOW: Workflow<IBridgeMediaWorkflowJob>;
  readonly MEDIA_BUCKET: R2Bucket;
  readonly WA_FULL_HISTORY?: string | undefined;
  readonly WA_PRESENCE_SUBSCRIBE?: string | undefined;
  readonly WA_MEDIA_ALARM_LIMIT?: string | undefined;
};
