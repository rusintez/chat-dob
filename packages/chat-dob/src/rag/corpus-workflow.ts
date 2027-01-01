import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";

import { decodeBase64, encodeBase64 } from "../core/base64.ts";
import { normalizeTenantId } from "../core/tenancy.ts";
import type {
  IBridgeCorpusMediaGroup,
  IBridgeCorpusMediaRow,
  IBridgeMediaConversionResult,
  IBridgeRpc,
} from "../core/types.ts";
import {
  buildAttachmentSection,
  buildMediaGroupDoc,
  buildMessageGroupDoc,
  getAttachmentFileName,
  getConversionCacheKey,
  type IAttachmentSection,
  type ICorpusDoc,
  type ICorpusScope,
} from "./corpus.ts";
import { decodeTextAttachment, getConversionPlan } from "./formats.ts";
import type { IConversionMode } from "./formats.ts";
import {
  MOONDREAM_MODEL,
  WHISPER_MODEL,
  ensureRagOcrInstance,
  getModelTextField,
  type IRagAi,
  type IRagAiSearchNamespace,
} from "./rag.ts";
import type { IRagIndexParams } from "./rag-index-workflow.ts";
import { convertRtfToMarkdown } from "./rtf.ts";
import { extractOdpMarkdown, extractPptxMarkdown } from "./zip.ts";

const MESSAGE_GROUP_PAGE = 10;
const MEDIA_GROUP_PAGE = 10;
const CONVERT_CONCURRENCY = 8;
const CONVERSION_ATTEMPTS = 2;
const LOW_IMAGE_TEXT = 40;
const LOW_DOCUMENT_TEXT = 80;
const MAX_OCR_PDF_BYTES = 10 * 1024 * 1024;
const OCR_PDF_CHUNK_LIMIT = 100;

export type IRagWorkflowStub = Pick<
  IBridgeRpc,
  "exportMessageGroups" | "exportMediaGroups" | "updateMediaConversion"
> & {
  downloadMedia?(args: { chat: string; id: string }): Promise<{
    readonly data: string;
    readonly mime: string | null;
    readonly fileName: string | null;
    readonly size: number;
  }>;
};

export type IRagWorkflowNamespace = {
  idFromName(name: string): unknown;
  get(id: unknown): IRagWorkflowStub;
};

export type IRagMediaObject = {
  arrayBuffer(): Promise<ArrayBuffer>;
  blob(): Promise<Blob>;
};

export type IRagMediaBucket = {
  get(key: string): Promise<IRagMediaObject | null>;
};

export type IRagCorpusObject = {
  text(): Promise<string>;
  blob(): Promise<Blob>;
  readonly size?: number | undefined;
  readonly etag?: string | undefined;
  readonly customMetadata?: Record<string, string> | undefined;
};

export type IRagCorpusListInclude = "httpMetadata" | "customMetadata";

export type IRagCorpusListedObject = {
  readonly key: string;
  readonly customMetadata?: Record<string, string> | undefined;
};

export type IRagCorpusBucket = {
  get(key: string): Promise<IRagCorpusObject | null>;
  put(
    key: string,
    value: string | ArrayBuffer | Uint8Array | Blob,
    options?: {
      readonly httpMetadata?: { readonly contentType?: string } | undefined;
      readonly customMetadata?: Record<string, string> | undefined;
    },
  ): Promise<unknown>;
  list(options?: {
    readonly prefix?: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly include?: readonly IRagCorpusListInclude[] | undefined;
  }): Promise<{
    readonly objects: readonly IRagCorpusListedObject[];
    readonly truncated: boolean;
    readonly cursor?: string | undefined;
  }>;
};

export type IRagWorkflowEnv = {
  readonly WA_SYNC?: IRagWorkflowNamespace | undefined;
  readonly TG_SYNC?: IRagWorkflowNamespace | undefined;
  readonly MEDIA_BUCKET: IRagMediaBucket;
  readonly CORPUS_BUCKET: IRagCorpusBucket;
  readonly RAG_WORKFLOW?: Workflow<IRagIndexParams> | undefined;
  readonly AI: IRagAi;
  readonly AI_SEARCH?: IRagAiSearchNamespace | undefined;
  readonly BRIDGE_ID?: string | undefined;
  readonly RAG_INSTANCE_ID?: string | undefined;
  readonly RAG_OCR_INSTANCE_ID?: string | undefined;
};

export type ICorpusExportParams = {
  readonly tenantId?: string | undefined;
  readonly driver: string;
  readonly mode?: "backfill" | undefined;
};

export type ICorpusPhaseTotals = {
  readonly pages: number;
  readonly listed: number;
  readonly docs: number;
  readonly converted: number;
};

export type ICorpusExportResult = {
  readonly messages: ICorpusPhaseTotals;
  readonly attachments: ICorpusPhaseTotals;
};

type IGroupPageResult = {
  readonly listed: number;
  readonly docs: number;
  readonly converted: number;
  readonly cursor: { readonly chat: string; readonly month: string } | null;
  readonly done: boolean;
};

type IReadBytes = {
  readonly bytes: Uint8Array;
  readonly mime: string | null;
  readonly fileName: string | null;
};

const getScope = ({
  params,
  env,
}: {
  readonly params: ICorpusExportParams;
  readonly env: IRagWorkflowEnv;
}): ICorpusScope => {
  const driver = params.driver.trim().toLowerCase();
  if (driver !== "wa" && driver !== "tg") {
    throw new Error(`unsupported driver: ${params.driver}`);
  }
  const tenantId = normalizeTenantId(params.tenantId ?? env.BRIDGE_ID);
  return { tenantId, driver };
};

const getStub = ({
  env,
  scope,
}: {
  readonly env: IRagWorkflowEnv;
  readonly scope: ICorpusScope;
}) => {
  const namespace = scope.driver === "tg" ? env.TG_SYNC : env.WA_SYNC;
  if (!namespace) throw new Error(`${scope.driver} bridge is not configured`);
  return namespace.get(namespace.idFromName(scope.tenantId));
};

const addTotals = (a: ICorpusPhaseTotals, b: ICorpusPhaseTotals) => {
  return {
    pages: a.pages + b.pages,
    listed: a.listed + b.listed,
    docs: a.docs + b.docs,
    converted: a.converted + b.converted,
  };
};

const getErrorText = (error: unknown) => {
  return error instanceof Error ? error.message : String(error);
};

const errorResult = (
  model: string,
  error: string,
): IBridgeMediaConversionResult => {
  return { status: "error", text: null, error, tokens: null, model };
};

const skippedResult = (reason: string): IBridgeMediaConversionResult => {
  return {
    status: "skipped",
    text: null,
    error: reason,
    tokens: null,
    model: "none",
  };
};

const parseCachedResult = (
  raw: string,
): IBridgeMediaConversionResult | null => {
  try {
    const data = JSON.parse(raw) as Partial<IBridgeMediaConversionResult>;
    if (data.status !== "done" || typeof data.text !== "string") return null;
    return {
      status: "done",
      text: data.text,
      error: null,
      tokens: typeof data.tokens === "number" ? data.tokens : null,
      model: typeof data.model === "string" ? data.model : "cache",
    };
  } catch {
    return null;
  }
};

const putCorpusDoc = async ({
  env,
  doc,
}: {
  readonly env: IRagWorkflowEnv;
  readonly doc: ICorpusDoc;
}) => {
  await env.CORPUS_BUCKET.put(doc.key, doc.body, {
    httpMetadata: { contentType: "text/markdown; charset=utf-8" },
    customMetadata: { ...doc.metadata },
  });
};

const readCache = async ({
  env,
  scope,
  row,
}: {
  readonly env: IRagWorkflowEnv;
  readonly scope: ICorpusScope;
  readonly row: IBridgeCorpusMediaRow;
}) => {
  const key = getConversionCacheKey({
    scope,
    chat: row.chat,
    messageId: row.messageId,
  });
  try {
    const object = await env.CORPUS_BUCKET.get(key);
    return object ? parseCachedResult(await object.text()) : null;
  } catch {
    return null;
  }
};

const writeCache = async ({
  env,
  scope,
  row,
  result,
}: {
  readonly env: IRagWorkflowEnv;
  readonly scope: ICorpusScope;
  readonly row: IBridgeCorpusMediaRow;
  readonly result: IBridgeMediaConversionResult;
}) => {
  if (result.status !== "done" || result.text === null) return;
  const key = getConversionCacheKey({
    scope,
    chat: row.chat,
    messageId: row.messageId,
  });
  await env.CORPUS_BUCKET.put(key, JSON.stringify(result), {
    httpMetadata: { contentType: "application/json" },
  });
};

const reportConversion = async ({
  stub,
  row,
  result,
}: {
  readonly stub: IRagWorkflowStub;
  readonly row: IBridgeCorpusMediaRow;
  readonly result: IBridgeMediaConversionResult;
}) => {
  try {
    await stub.updateMediaConversion({
      chat: row.chat,
      id: row.messageId,
      status: result.status,
      tokens: result.tokens,
      error: result.error,
      model: result.model,
    });
  } catch {
    // best effort; the cached conversion still records the result
  }
};

const waitMs = (ms: number) => {
  return new Promise((resolve) => setTimeout(resolve, ms));
};

const withRetry = async <T>({
  attempts,
  run,
  attempt = 0,
}: {
  readonly attempts: number;
  readonly run: () => Promise<T>;
  readonly attempt?: number;
}): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    if (attempt + 1 >= attempts) throw error;
    await waitMs(500 * (attempt + 1));
    return withRetry({ attempts, run, attempt: attempt + 1 });
  }
};

const readMediaBytes = async ({
  env,
  scope,
  stub,
  row,
}: {
  readonly env: IRagWorkflowEnv;
  readonly scope: ICorpusScope;
  readonly stub: IRagWorkflowStub;
  readonly row: IBridgeCorpusMediaRow;
}): Promise<IReadBytes> => {
  if (scope.driver === "wa") {
    if (!row.r2Key) throw new Error("media object missing");
    const object = await env.MEDIA_BUCKET.get(row.r2Key);
    if (!object) throw new Error("media object missing");
    return {
      bytes: new Uint8Array(await object.arrayBuffer()),
      mime: row.mime,
      fileName: row.fileName,
    };
  }
  if (!stub.downloadMedia)
    throw new Error("telegram media download unavailable");
  const downloaded = await stub.downloadMedia({
    chat: row.chat,
    id: row.messageId,
  });
  return {
    bytes: decodeBase64(downloaded.data),
    mime: downloaded.mime ?? row.mime,
    fileName: downloaded.fileName ?? row.fileName,
  };
};

const getTextLength = (text: string | null) => text?.trim().length ?? 0;

const isPdfRow = (row: IBridgeCorpusMediaRow) => {
  const name = getAttachmentFileName(row).toLowerCase();
  return row.mime === "application/pdf" || name.endsWith(".pdf");
};

const needsOcr = (
  row: IBridgeCorpusMediaRow,
  initial: IBridgeMediaConversionResult,
) => {
  const length = getTextLength(initial.text);
  if (row.kind === "image") return length < LOW_IMAGE_TEXT;
  return isPdfRow(row) && length < LOW_DOCUMENT_TEXT;
};

const runOcrImage = async ({
  env,
  row,
  bytes,
  mime,
}: {
  readonly env: IRagWorkflowEnv;
  readonly row: IBridgeCorpusMediaRow;
  readonly bytes: Uint8Array;
  readonly mime: string | null;
}): Promise<string | null> => {
  try {
    const type = mime ?? row.mime ?? "image/jpeg";
    const image = `data:${type};base64,${encodeBase64(bytes)}`;
    const output = await env.AI.run(MOONDREAM_MODEL, {
      image,
      task: "query",
      question:
        "Extract all visible text from this image verbatim. If there is little or no text, briefly describe the image.",
      reasoning: false,
      max_tokens: 1024,
    });
    return getModelTextField(output, "answer");
  } catch {
    return null;
  }
};

const getOcrPdfItems = async ({
  env,
  row,
  bytes,
}: {
  readonly env: IRagWorkflowEnv;
  readonly row: IBridgeCorpusMediaRow;
  readonly bytes: Uint8Array;
}) => {
  if (!isPdfRow(row) || bytes.byteLength > MAX_OCR_PDF_BYTES) return null;
  const aiSearch = env.AI_SEARCH;
  if (!aiSearch) return null;
  const instance = await ensureRagOcrInstance({
    aiSearch,
    instanceId: env.RAG_OCR_INSTANCE_ID,
  });
  return instance?.items ?? null;
};

const readOcrItemsText = async ({
  items,
  itemId,
}: {
  readonly items: NonNullable<Awaited<ReturnType<typeof getOcrPdfItems>>>;
  readonly itemId: string;
}) => {
  const chunks = await items.get(itemId).chunks({
    limit: OCR_PDF_CHUNK_LIMIT,
  });
  return chunks.result
    .map((chunk) => chunk.text)
    .join("\n\n")
    .trim();
};

const runOcrPdf = async ({
  env,
  scope,
  row,
  bytes,
}: {
  readonly env: IRagWorkflowEnv;
  readonly scope: ICorpusScope;
  readonly row: IBridgeCorpusMediaRow;
  readonly bytes: Uint8Array;
}): Promise<string | null> => {
  const items = await getOcrPdfItems({ env, row, bytes });
  if (!items) return null;
  try {
    const item = await items.uploadAndPoll(
      `ocr-${row.messageId}.pdf`,
      new Blob([bytes], { type: "application/pdf" }),
      {
        metadata: { tenant: scope.tenantId, driver: scope.driver },
        pollIntervalMs: 2000,
        timeoutMs: 120000,
      },
    );
    if (item.status !== "completed") return null;
    const text = await readOcrItemsText({ items, itemId: item.id });
    await items.delete(item.id).catch(() => undefined);
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
};

const applyOcrFallback = async ({
  env,
  scope,
  row,
  bytes,
  mime,
  initial,
}: {
  readonly env: IRagWorkflowEnv;
  readonly scope: ICorpusScope;
  readonly row: IBridgeCorpusMediaRow;
  readonly bytes: Uint8Array;
  readonly mime: string | null;
  readonly initial: IBridgeMediaConversionResult;
}): Promise<IBridgeMediaConversionResult> => {
  if (!needsOcr(row, initial)) return initial;
  const ocr =
    row.kind === "image"
      ? await runOcrImage({ env, row, bytes, mime })
      : await runOcrPdf({ env, scope, row, bytes });
  if (!ocr) return initial;
  const prefix =
    initial.status === "done" && initial.text ? `${initial.text}\n\n` : "";
  return {
    status: "done",
    text: `${prefix}### OCR fallback\n\n${ocr}`,
    error: null,
    tokens: initial.tokens,
    model: `${initial.model}+ocr`,
  };
};

const convertToMarkdown = async ({
  env,
  scope,
  row,
  bytes,
  mime,
  fileName,
}: {
  readonly env: IRagWorkflowEnv;
  readonly scope: ICorpusScope;
  readonly row: IBridgeCorpusMediaRow;
  readonly bytes: Uint8Array;
  readonly mime: string | null;
  readonly fileName: string;
}): Promise<IBridgeMediaConversionResult> => {
  const converted = await withRetry({
    attempts: CONVERSION_ATTEMPTS,
    run: () =>
      env.AI.toMarkdown({
        name: fileName,
        blob: new Blob([bytes], { type: mime ?? "application/octet-stream" }),
      }),
  });
  const initial: IBridgeMediaConversionResult =
    converted.format === "error"
      ? errorResult("toMarkdown", converted.error)
      : {
          status: "done",
          text: converted.data,
          error: null,
          tokens: converted.tokens,
          model: "toMarkdown",
        };
  return applyOcrFallback({ env, scope, row, bytes, mime, initial });
};

const transcribeAudio = async ({
  env,
  bytes,
}: {
  readonly env: IRagWorkflowEnv;
  readonly bytes: Uint8Array;
}): Promise<IBridgeMediaConversionResult> => {
  const output = await withRetry({
    attempts: CONVERSION_ATTEMPTS,
    run: () =>
      env.AI.run(WHISPER_MODEL, {
        audio: encodeBase64(bytes),
        task: "transcribe",
        vad_filter: true,
      }),
  });
  const text = getModelTextField(output, "text");
  if (!text) return errorResult(WHISPER_MODEL, "empty transcription");
  return {
    status: "done",
    text,
    error: null,
    tokens: null,
    model: WHISPER_MODEL,
  };
};

const getModeModel = (mode: IConversionMode) => {
  if (mode === "to-markdown") return "toMarkdown";
  if (mode === "audio") return WHISPER_MODEL;
  return mode;
};

const convertTextMode = ({
  bytes,
}: {
  readonly bytes: Uint8Array;
}): IBridgeMediaConversionResult => {
  const text = decodeTextAttachment({ bytes });
  if (!text) return errorResult("text", "empty text");
  return { status: "done", text, error: null, tokens: null, model: "text" };
};

const convertRtfMode = ({
  bytes,
}: {
  readonly bytes: Uint8Array;
}): IBridgeMediaConversionResult => {
  const text = convertRtfToMarkdown({ bytes });
  if (!text) return errorResult("rtf", "empty conversion");
  return { status: "done", text, error: null, tokens: null, model: "rtf" };
};

const convertZipMode = async ({
  mode,
  bytes,
}: {
  readonly mode: "pptx" | "odp";
  readonly bytes: Uint8Array;
}): Promise<IBridgeMediaConversionResult> => {
  const text =
    mode === "pptx"
      ? await extractPptxMarkdown({ bytes })
      : await extractOdpMarkdown({ bytes });
  return { status: "done", text, error: null, tokens: null, model: mode };
};

const runPlan = async ({
  env,
  scope,
  row,
  plan,
  source,
}: {
  readonly env: IRagWorkflowEnv;
  readonly scope: ICorpusScope;
  readonly row: IBridgeCorpusMediaRow;
  readonly plan: ReturnType<typeof getConversionPlan>;
  readonly source: IReadBytes;
}): Promise<IBridgeMediaConversionResult> => {
  if (plan.mode === "audio") {
    return transcribeAudio({ env, bytes: source.bytes });
  }
  if (plan.mode === "rtf") return convertRtfMode({ bytes: source.bytes });
  if (plan.mode === "pptx" || plan.mode === "odp") {
    return convertZipMode({ mode: plan.mode, bytes: source.bytes });
  }
  if (plan.mode === "text") return convertTextMode({ bytes: source.bytes });
  return convertToMarkdown({
    env,
    scope,
    row,
    bytes: source.bytes,
    mime: source.mime ?? plan.mime,
    fileName: source.fileName ?? getAttachmentFileName(row),
  });
};

const convertWithPlan = async ({
  env,
  scope,
  row,
  plan,
  source,
}: {
  readonly env: IRagWorkflowEnv;
  readonly scope: ICorpusScope;
  readonly row: IBridgeCorpusMediaRow;
  readonly plan: ReturnType<typeof getConversionPlan>;
  readonly source: IReadBytes;
}): Promise<IBridgeMediaConversionResult> => {
  try {
    return await runPlan({ env, scope, row, plan, source });
  } catch (error) {
    return errorResult(getModeModel(plan.mode), getErrorText(error));
  }
};

const runConversion = async ({
  env,
  scope,
  stub,
  row,
}: {
  readonly env: IRagWorkflowEnv;
  readonly scope: ICorpusScope;
  readonly stub: IRagWorkflowStub;
  readonly row: IBridgeCorpusMediaRow;
}): Promise<IBridgeMediaConversionResult> => {
  const plan = getConversionPlan({
    kind: row.kind,
    mime: row.mime,
    fileName: row.fileName,
    r2Key: row.r2Key,
    size: row.size,
  });
  if (plan.mode === "skip") return skippedResult(plan.reason ?? "skipped");
  try {
    const source = await readMediaBytes({ env, scope, stub, row });
    return await convertWithPlan({ env, scope, row, plan, source });
  } catch (error) {
    return errorResult(getModeModel(plan.mode), getErrorText(error));
  }
};

const convertAttachment = async ({
  env,
  scope,
  stub,
  row,
}: {
  readonly env: IRagWorkflowEnv;
  readonly scope: ICorpusScope;
  readonly stub: IRagWorkflowStub;
  readonly row: IBridgeCorpusMediaRow;
}) => {
  const cached = await readCache({ env, scope, row });
  if (cached) return cached;
  const result = await runConversion({ env, scope, stub, row });
  await writeCache({ env, scope, row, result });
  await reportConversion({ stub, row, result });
  return result;
};

const mapLimited = async <T, R>({
  items,
  run,
}: {
  readonly items: readonly T[];
  readonly run: (item: T) => Promise<R>;
}): Promise<R[]> => {
  if (items.length === 0) return [];
  const batch = items.slice(0, CONVERT_CONCURRENCY);
  const results = await Promise.all(batch.map(run));
  if (items.length <= CONVERT_CONCURRENCY) return results;
  const rest = await mapLimited({
    items: items.slice(CONVERT_CONCURRENCY),
    run,
  });
  return [...results, ...rest];
};

const writeMediaDocs = async ({
  env,
  scope,
  groups,
  sections,
}: {
  readonly env: IRagWorkflowEnv;
  readonly scope: ICorpusScope;
  readonly groups: readonly IBridgeCorpusMediaGroup[];
  readonly sections: readonly IAttachmentSection[];
}) => {
  let offset = 0;
  const docs = groups.map((group) => {
    const groupSections = sections.slice(offset, offset + group.rows.length);
    offset += group.rows.length;
    return buildMediaGroupDoc({ scope, group, sections: groupSections });
  });
  await Promise.all(docs.map((doc) => putCorpusDoc({ env, doc })));
};

const getAttachmentSection = async ({
  env,
  scope,
  stub,
  row,
}: {
  readonly env: IRagWorkflowEnv;
  readonly scope: ICorpusScope;
  readonly stub: IRagWorkflowStub;
  readonly row: IBridgeCorpusMediaRow;
}) => {
  const conversion = await convertAttachment({ env, scope, stub, row });
  return buildAttachmentSection({
    row,
    conversion: { text: conversion.text, error: conversion.error },
  });
};

const writeMessagePage = async ({
  env,
  scope,
  stub,
  cursor,
}: {
  readonly env: IRagWorkflowEnv;
  readonly scope: ICorpusScope;
  readonly stub: IRagWorkflowStub;
  readonly cursor: { readonly chat: string; readonly month: string } | null;
}): Promise<IGroupPageResult> => {
  const page = await stub.exportMessageGroups({
    cursor,
    limit: MESSAGE_GROUP_PAGE,
  });
  const docs = page.groups.map((group) =>
    buildMessageGroupDoc({ scope, group }),
  );
  await Promise.all(docs.map((doc) => putCorpusDoc({ env, doc })));
  return {
    listed: page.groups.length,
    docs: docs.length,
    converted: 0,
    cursor: page.cursor,
    done: page.done,
  };
};

const writeMediaPage = async ({
  env,
  scope,
  stub,
  cursor,
}: {
  readonly env: IRagWorkflowEnv;
  readonly scope: ICorpusScope;
  readonly stub: IRagWorkflowStub;
  readonly cursor: { readonly chat: string; readonly month: string } | null;
}): Promise<IGroupPageResult> => {
  const page = await stub.exportMediaGroups({
    cursor,
    limit: MEDIA_GROUP_PAGE,
    storedOnly: scope.driver === "wa",
  });
  const rows = page.groups.flatMap((group) => group.rows);
  const sections = await mapLimited({
    items: rows,
    run: (row) => getAttachmentSection({ env, scope, stub, row }),
  });
  await writeMediaDocs({ env, scope, groups: page.groups, sections });
  return {
    listed: page.groups.length,
    docs: page.groups.length,
    converted: sections.filter((section) => section.converted).length,
    cursor: page.cursor,
    done: page.done,
  };
};

export class CorpusExportWorkflow extends WorkflowEntrypoint<
  IRagWorkflowEnv,
  ICorpusExportParams
> {
  private async exportMessagePages({
    env,
    scope,
    stub,
    step,
    cursor = null,
    page = 0,
  }: {
    readonly env: IRagWorkflowEnv;
    readonly scope: ICorpusScope;
    readonly stub: IRagWorkflowStub;
    readonly step: WorkflowStep;
    readonly cursor?: { readonly chat: string; readonly month: string } | null;
    readonly page?: number;
  }): Promise<ICorpusPhaseTotals> {
    const result = await step.do(`messages-${page}`, () =>
      writeMessagePage({ env, scope, stub, cursor }),
    );
    const totals: ICorpusPhaseTotals = {
      pages: 1,
      listed: result.listed,
      docs: result.docs,
      converted: 0,
    };
    if (result.done || !result.cursor) return totals;
    const rest = await this.exportMessagePages({
      env,
      scope,
      stub,
      step,
      cursor: result.cursor,
      page: page + 1,
    });
    return addTotals(totals, rest);
  }

  private async exportMediaPages({
    env,
    scope,
    stub,
    step,
    cursor = null,
    page = 0,
  }: {
    readonly env: IRagWorkflowEnv;
    readonly scope: ICorpusScope;
    readonly stub: IRagWorkflowStub;
    readonly step: WorkflowStep;
    readonly cursor?: { readonly chat: string; readonly month: string } | null;
    readonly page?: number;
  }): Promise<ICorpusPhaseTotals> {
    const result = await step.do(`media-${page}`, () =>
      writeMediaPage({ env, scope, stub, cursor }),
    );
    const totals: ICorpusPhaseTotals = {
      pages: 1,
      listed: result.listed,
      docs: result.docs,
      converted: result.converted,
    };
    if (result.done || !result.cursor) return totals;
    const rest = await this.exportMediaPages({
      env,
      scope,
      stub,
      step,
      cursor: result.cursor,
      page: page + 1,
    });
    return addTotals(totals, rest);
  }

  override async run(
    event: Readonly<WorkflowEvent<ICorpusExportParams>>,
    step: WorkflowStep,
  ): Promise<ICorpusExportResult> {
    const scope = getScope({ params: event.payload, env: this.env });
    const stub = getStub({ env: this.env, scope });
    const messages = await this.exportMessagePages({
      env: this.env,
      scope,
      stub,
      step,
    });
    const attachments = await this.exportMediaPages({
      env: this.env,
      scope,
      stub,
      step,
    });
    if (this.env.RAG_WORKFLOW) {
      await this.env.RAG_WORKFLOW.create({
        id: `rag-auto-${crypto.randomUUID()}`,
        params: {
          tenantId: scope.tenantId,
          driver: scope.driver,
          mode: "backfill",
        },
      });
    }
    return { messages, attachments };
  }
}
