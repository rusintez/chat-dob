import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";

import type { IBridgeMediaJob } from "../core/types.ts";
import {
  MediaExpiredError,
  getMediaObjectKey,
  openMediaStream,
} from "./media.ts";
import type { IWaMediaLocation, IWaWorkflowEnv } from "./wa-types.ts";

export type IWaMediaWorkflowResult = {
  readonly ok: boolean;
  readonly key: string | null;
  readonly bytes: number;
  readonly error: string | null;
};

const getBridgeName = (env: IWaWorkflowEnv): string => {
  const name = env.BRIDGE_ID?.trim();
  return name ? name : "default";
};

type IMediaReport = {
  readonly status: "done" | "error";
  readonly r2Key?: string | undefined;
  readonly error?: string | undefined;
};

type IStoreResult = { readonly key: string; readonly bytes: number };

const reportMedia = async ({
  env,
  job,
  report,
}: {
  env: IWaWorkflowEnv;
  job: IBridgeMediaJob;
  report: IMediaReport;
}): Promise<void> => {
  try {
    await env.WA_SYNC.get(
      env.WA_SYNC.idFromName(getBridgeName(env)),
    ).updateMedia({
      chat: job.chat,
      id: job.messageId,
      status: report.status,
      r2Key: report.r2Key ?? null,
      error: report.error ?? null,
    });
  } catch {
    // best effort; the workflow result still records the outcome
  }
};

/**
 * R2 put requires a known stream length. WhatsApp's fileLength gives the
 * plaintext size, so the decrypted stream is wrapped in a FixedLengthStream;
 * the rare size-less message is buffered instead.
 */
const buildPutBody = async ({
  stream,
  size,
}: {
  stream: ReadableStream<Uint8Array>;
  size: number | null;
}): Promise<ReadableStream<Uint8Array> | Uint8Array> => {
  if (size !== null && size > 0) {
    const fixed = new FixedLengthStream(size);
    // FixedLengthStream errors its readable half if the stream does not match
    // the declared size, so a rejected pipe still fails the R2 put.
    void stream.pipeTo(fixed.writable).catch(() => undefined);
    return fixed.readable;
  }
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
};

/**
 * Downloads, decrypts, and stores one WhatsApp media message in R2.
 * The DO only queues metadata; bytes never pass through the DO SQLite store.
 */
export class MediaWorkflow extends WorkflowEntrypoint<
  IWaWorkflowEnv,
  IBridgeMediaJob
> {
  private async storeOnce(job: IBridgeMediaJob): Promise<IStoreResult> {
    const key = getMediaObjectKey(job);
    const stream = await openMediaStream(job);
    try {
      const body = await buildPutBody({ stream, size: job.size });
      const object = await this.env.MEDIA_BUCKET.put(key, body, {
        httpMetadata: {
          contentType: job.mime ?? "application/octet-stream",
        },
        customMetadata: {
          chat: job.chat,
          messageId: job.messageId,
          kind: job.kind,
        },
      });
      return { key, bytes: object.size };
    } catch (error) {
      await this.env.MEDIA_BUCKET.delete(key);
      throw error;
    }
  }

  private async refreshLocation(
    job: IBridgeMediaJob,
  ): Promise<IBridgeMediaJob> {
    const stub = this.env.WA_SYNC.get(
      this.env.WA_SYNC.idFromName(getBridgeName(this.env)),
    );
    const location: IWaMediaLocation = await stub.refreshMedia({
      chat: job.chat,
      id: job.messageId,
    });
    if (!location.directPath && !location.url) {
      throw new Error("media re-upload returned no location");
    }
    return { ...job, directPath: location.directPath, url: location.url };
  }

  private async storeMedia(job: IBridgeMediaJob): Promise<IStoreResult> {
    try {
      return await this.storeOnce(job);
    } catch (error) {
      if (!(error instanceof MediaExpiredError)) throw error;
      const refreshed = await this.refreshLocation(job);
      return this.storeOnce(refreshed);
    }
  }

  override async run(
    event: Readonly<WorkflowEvent<IBridgeMediaJob>>,
    step: WorkflowStep,
  ): Promise<IWaMediaWorkflowResult> {
    const job = event.payload;
    try {
      const stored = await step.do(
        "download-decrypt-store",
        {
          retries: {
            limit: 2,
            delay: "5 seconds",
            backoff: "exponential",
          },
        },
        () => this.storeMedia(job),
      );
      await reportMedia({
        env: this.env,
        job,
        report: { status: "done", r2Key: stored.key },
      });
      return { ok: true, key: stored.key, bytes: stored.bytes, error: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await reportMedia({
        env: this.env,
        job,
        report: { status: "error", error: message },
      });
      return { ok: false, key: null, bytes: 0, error: message };
    }
  }
}
