import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";

import { normalizeTenantId } from "../core/tenancy.ts";
import {
  getCorpusPrefix,
  isCorpusPrefixAllowed,
  type ICorpusScope,
} from "./corpus.ts";
import type { IRagCorpusBucket } from "./corpus-workflow.ts";
import {
  filterRagMetadata,
  getRagInstance,
  type IRagAiSearchNamespace,
} from "./rag.ts";

const PAGE_SIZE = 50;

export type IRagIndexParams = {
  readonly tenantId?: string | undefined;
  readonly driver: string;
  readonly mode?: "backfill" | undefined;
  readonly prefix?: string | undefined;
};

export type IRagIndexResult = {
  readonly pages: number;
  readonly listed: number;
  readonly uploaded: number;
};

export type IRagIndexEnv = {
  readonly CORPUS_BUCKET: IRagCorpusBucket;
  readonly AI_SEARCH: IRagAiSearchNamespace;
  readonly BRIDGE_ID?: string | undefined;
  readonly RAG_INSTANCE_ID?: string | undefined;
};

type IRagPage = {
  readonly listed: number;
  readonly uploaded: number;
  readonly cursor: string | null;
  readonly done: boolean;
};

const addTotals = (a: IRagIndexResult, b: IRagIndexResult): IRagIndexResult => {
  return {
    pages: a.pages + b.pages,
    listed: a.listed + b.listed,
    uploaded: a.uploaded + b.uploaded,
  };
};

const getScope = ({
  params,
  env,
}: {
  readonly params: IRagIndexParams;
  readonly env: IRagIndexEnv;
}): ICorpusScope => {
  const driver = params.driver.trim().toLowerCase();
  if (driver !== "wa" && driver !== "tg") {
    throw new Error(`unsupported driver: ${params.driver}`);
  }
  const tenantId = normalizeTenantId(params.tenantId ?? env.BRIDGE_ID);
  return { tenantId, driver };
};

const getIndexPrefix = ({
  params,
  scope,
}: {
  readonly params: IRagIndexParams;
  readonly scope: ICorpusScope;
}) => {
  const requested = params.prefix?.trim();
  if (!requested) return getCorpusPrefix(scope);
  if (!isCorpusPrefixAllowed({ prefix: requested, scope })) {
    throw new Error("prefix must stay inside the tenant corpus scope");
  }
  return requested.endsWith("/") ? requested : `${requested}/`;
};

/**
 * Uploads exported corpus Markdown objects into the AI Search instance's
 * built-in storage. `items.upload` upserts by key, so re-running is safe.
 */
export class RagIndexWorkflow extends WorkflowEntrypoint<
  IRagIndexEnv,
  IRagIndexParams
> {
  private async uploadObject({
    env,
    key,
  }: {
    readonly env: IRagIndexEnv;
    readonly key: string;
  }): Promise<number> {
    const object = await env.CORPUS_BUCKET.get(key);
    if (!object) return 0;
    const instance = getRagInstance({
      aiSearch: env.AI_SEARCH,
      instanceId: env.RAG_INSTANCE_ID,
    });
    const items = instance.items;
    if (!items) throw new Error("ai search items unavailable");
    await items.upload(key, await object.blob(), {
      metadata: filterRagMetadata(object.customMetadata),
    });
    return 1;
  }

  private async uploadPage({
    env,
    cursor,
    prefix,
  }: {
    readonly env: IRagIndexEnv;
    readonly cursor: string | null;
    readonly prefix: string;
  }): Promise<IRagPage> {
    const listed = await env.CORPUS_BUCKET.list(
      cursor
        ? { prefix, cursor, limit: PAGE_SIZE, include: ["customMetadata"] }
        : { prefix, limit: PAGE_SIZE, include: ["customMetadata"] },
    );
    const uploaded = await Promise.all(
      listed.objects.map((object) =>
        this.uploadObject({ env, key: object.key }),
      ),
    );
    return {
      listed: listed.objects.length,
      uploaded: uploaded.reduce((sum, count) => sum + count, 0),
      cursor: listed.truncated ? (listed.cursor ?? null) : null,
      done: !listed.truncated,
    };
  }

  private async uploadPages({
    step,
    prefix,
    cursor = null,
    page = 0,
  }: {
    readonly step: WorkflowStep;
    readonly prefix: string;
    readonly cursor?: string | null;
    readonly page?: number;
  }): Promise<IRagIndexResult> {
    const result = await step.do(`upload-${page}`, () =>
      this.uploadPage({ env: this.env, cursor, prefix }),
    );
    const totals: IRagIndexResult = {
      pages: 1,
      listed: result.listed,
      uploaded: result.uploaded,
    };
    if (result.done || !result.cursor) return totals;
    const rest = await this.uploadPages({
      step,
      prefix,
      cursor: result.cursor,
      page: page + 1,
    });
    return addTotals(totals, rest);
  }

  override async run(
    event: Readonly<WorkflowEvent<IRagIndexParams>>,
    step: WorkflowStep,
  ): Promise<IRagIndexResult> {
    const scope = getScope({ params: event.payload, env: this.env });
    const prefix = getIndexPrefix({ params: event.payload, scope });
    return this.uploadPages({ step, prefix });
  }
}
