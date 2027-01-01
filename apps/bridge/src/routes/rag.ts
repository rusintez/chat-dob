import { decodeBase64, encodeBase64 } from "@rusintez/chat-dob";
import {
  DEFAULT_RAG_OCR_INSTANCE_ID,
  RAG_ANSWER_SYSTEM_PROMPT,
  WHISPER_MODEL,
  buildRagFilters,
  ensureRagInstance,
  ensureRagOcrInstance,
  getCorpusPrefix,
  getModelTextField,
  getRagInstance,
  getRagRetrieval,
  isCorpusPrefixAllowed,
  isKeyWithinCorpusScope,
  type ICorpusScope,
  type IRagAiSearchInstance,
  type IRagAiSearchNamespace,
} from "@rusintez/chat-dob/rag";
import type { IRagCorpusBucket } from "@rusintez/chat-dob/rag/workflows";
import { Hono } from "hono";

import { getTgStub, resolveBridgeId } from "../env.ts";
import { assertHttp } from "../errors.ts";
import {
  getDriverStub,
  respondWithRpc,
  type IBridgeHonoEnv,
  type IContext,
} from "../http.ts";
import {
  corpusListQuerySchema,
  corpusObjectQuerySchema,
  idQuerySchema,
  mediaTestQuerySchema,
  ragIndexQuerySchema,
  ragSearchQuerySchema,
  type ICorpusListQuery,
  type ICorpusObjectQuery,
  type IIdQuery,
  type IMediaTestQuery,
  type IRagIndexQuery,
  type IRagSearchQuery,
} from "../schemas.ts";
import { validateQuery } from "../validation.ts";

const getScope = (c: IContext): ICorpusScope => {
  return { tenantId: resolveBridgeId(c.env), driver: c.get("driver") };
};

const requireCorpusBucket = (c: IContext): IRagCorpusBucket => {
  const bucket = c.env.CORPUS_BUCKET;
  assertHttp(bucket, {
    message: "corpus storage not configured",
    status: 503,
  });
  return bucket;
};

const requireCorpusWorkflow = (c: IContext) => {
  const workflow = c.env.CORPUS_WORKFLOW;
  assertHttp(workflow, {
    message: "corpus workflow not configured",
    status: 503,
  });
  return workflow;
};

const requireRagWorkflow = (c: IContext) => {
  const workflow = c.env.RAG_WORKFLOW;
  assertHttp(workflow, {
    message: "rag workflow not configured",
    status: 503,
  });
  return workflow;
};

const requireAiSearch = (c: IContext): IRagAiSearchNamespace => {
  const aiSearch = c.env.AI_SEARCH;
  assertHttp(aiSearch, {
    message: "ai search not configured",
    status: 503,
  });
  return aiSearch;
};

const requireAi = (c: IContext) => {
  const ai = c.env.AI;
  assertHttp(ai, { message: "workers ai not configured", status: 503 });
  return ai;
};

const getRagInstanceOf = (c: IContext): IRagAiSearchInstance => {
  return getRagInstance({
    aiSearch: requireAiSearch(c),
    instanceId: c.env.RAG_INSTANCE_ID,
  });
};

const buildSearchFilters = (c: IContext, query: IRagSearchQuery) => {
  const scope = getScope(c);
  return buildRagFilters({
    tenantId: scope.tenantId,
    driver: scope.driver,
    chat: query.chat,
    source: query.source,
    monthFrom: query.monthFrom,
    monthTo: query.monthTo,
  });
};

const getRagStatusRoute = async (c: IContext) => {
  const instance = getRagInstanceOf(c);
  const [info, stats] = await Promise.all([instance.info(), instance.stats()]);
  return c.json({ info, stats });
};

const setupRagRoute = async (c: IContext) => {
  const aiSearch = requireAiSearch(c);
  const { instance, created } = await ensureRagInstance({
    aiSearch,
    instanceId: c.env.RAG_INSTANCE_ID,
  });
  const [info, stats, ocr] = await Promise.all([
    instance.info(),
    instance.stats(),
    ensureRagOcrInstance({
      aiSearch,
      instanceId: c.env.RAG_OCR_INSTANCE_ID,
    }),
  ]);
  const ocrInstanceId =
    c.env.RAG_OCR_INSTANCE_ID ?? DEFAULT_RAG_OCR_INSTANCE_ID;
  return c.json({
    created,
    info,
    stats,
    ocrInstance: ocr ? ocrInstanceId : null,
  });
};

const searchRagRoute = async (c: IContext, query: IRagSearchQuery) => {
  const filters = buildSearchFilters(c, query);
  const instance = getRagInstanceOf(c);
  const result = await instance.search({
    query: query.q,
    ai_search_options: {
      retrieval: getRagRetrieval({ filters, limit: query.limit }),
    },
  });
  return c.json(result);
};

const askRagRoute = async (c: IContext, query: IRagSearchQuery) => {
  const filters = buildSearchFilters(c, query);
  const instance = getRagInstanceOf(c);
  const result = await instance.chatCompletions({
    messages: [
      { role: "system", content: RAG_ANSWER_SYSTEM_PROMPT },
      { role: "user", content: query.q },
    ],
    ai_search_options: {
      retrieval: getRagRetrieval({ filters, limit: query.limit }),
      reranking: { enabled: true },
    },
  });
  return c.json(result);
};

const exportCorpusRoute = async (c: IContext) => {
  const workflow = requireCorpusWorkflow(c);
  const scope = getScope(c);
  const instance = await workflow.create({
    id: `corpus-${crypto.randomUUID()}`,
    params: {
      tenantId: scope.tenantId,
      driver: scope.driver,
      mode: "backfill",
    },
  });
  return c.json({ id: instance.id });
};

const getCorpusStatusRoute = async (c: IContext, query: IIdQuery) => {
  const workflow = requireCorpusWorkflow(c);
  const { id } = query;
  const instance = await workflow.get(id).catch(() => null);
  assertHttp(instance, { message: "workflow not found", status: 404 });
  return c.json({ id, ...(await instance.status()) });
};

const indexRagRoute = async (c: IContext, query: IRagIndexQuery) => {
  const workflow = requireRagWorkflow(c);
  const scope = getScope(c);
  const { prefix } = query;
  if (prefix !== undefined) {
    assertHttp(isCorpusPrefixAllowed({ prefix, scope }), {
      message: "prefix outside tenant corpus scope",
      status: 400,
    });
  }
  const instance = await workflow.create({
    id: `rag-index-${crypto.randomUUID()}`,
    params: {
      tenantId: scope.tenantId,
      driver: scope.driver,
      mode: "backfill",
      ...(prefix === undefined ? {} : { prefix }),
    },
  });
  return c.json({ id: instance.id });
};

const getRagIndexStatusRoute = async (c: IContext, query: IIdQuery) => {
  const workflow = requireRagWorkflow(c);
  const { id } = query;
  const instance = await workflow.get(id).catch(() => null);
  assertHttp(instance, { message: "workflow not found", status: 404 });
  return c.json({ id, ...(await instance.status()) });
};

const getCorpusObjectRoute = async (c: IContext, query: ICorpusObjectQuery) => {
  const { key } = query;
  const scope = getScope(c);
  assertHttp(isKeyWithinCorpusScope({ key, scope }), {
    message: "key outside tenant corpus scope",
    status: 400,
  });
  const bucket = requireCorpusBucket(c);
  const object = await bucket.get(key);
  assertHttp(object, { message: "object not found", status: 404 });
  const text = await object.text();
  return c.json({
    exists: true,
    key,
    size: object.size ?? text.length,
    etag: object.etag ?? null,
    preview: text.slice(0, 2000),
  });
};

const listCorpusRoute = async (c: IContext, query: ICorpusListQuery) => {
  const scope = getScope(c);
  const prefix = query.prefix ?? getCorpusPrefix(scope);
  assertHttp(isCorpusPrefixAllowed({ prefix, scope }), {
    message: "prefix outside tenant corpus scope",
    status: 400,
  });
  const bucket = requireCorpusBucket(c);
  const listed = await bucket.list({
    prefix,
    limit: query.limit,
    include: ["customMetadata"],
    ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
  });
  return c.json({
    objects: listed.objects.map((object) => ({
      key: object.key,
      customMetadata: object.customMetadata ?? {},
    })),
    truncated: listed.truncated,
    cursor: listed.truncated ? (listed.cursor ?? null) : null,
  });
};

const conversionStatsRoute = async (c: IContext) => {
  return respondWithRpc(c, () => getDriverStub(c).conversionStats());
};

type ITestMedia = {
  readonly bytes: Uint8Array;
  readonly mime: string | null;
  readonly fileName: string | null;
};

const readTestMedia = async (
  c: IContext,
  row: {
    readonly chat: string;
    readonly messageId: string;
    readonly mime: string | null;
    readonly fileName: string | null;
    readonly r2Key: string | null;
  },
): Promise<ITestMedia> => {
  if (c.get("driver") === "tg") {
    const stub = getTgStub(c.env);
    assertHttp(stub, {
      message: "telegram driver not configured",
      status: 503,
    });
    const downloaded = await stub.downloadMedia({
      chat: row.chat,
      id: row.messageId,
    });
    return {
      bytes: decodeBase64(downloaded.data),
      mime: downloaded.mime ?? row.mime,
      fileName: downloaded.fileName ?? row.fileName,
    };
  }
  assertHttp(row.r2Key, { message: "media not stored", status: 404 });
  const object = await c.env.MEDIA_BUCKET.get(row.r2Key);
  assertHttp(object, { message: "object missing", status: 404 });
  return {
    bytes: new Uint8Array(await new Response(object.body).arrayBuffer()),
    mime: row.mime,
    fileName: row.fileName,
  };
};

const findTestRow = async ({
  c,
  predicate,
}: {
  readonly c: IContext;
  readonly predicate: (row: {
    readonly kind: string;
    readonly mime: string | null;
    readonly fileName: string | null;
    readonly r2Key: string | null;
    readonly status: string;
  }) => boolean;
}) => {
  const rows = await getDriverStub(c).media({ limit: 200 });
  const row = rows.find(predicate);
  assertHttp(row, { message: "no matching media found", status: 404 });
  return row;
};

const testWhisperRoute = async (c: IContext) => {
  const ai = requireAi(c);
  const row = await findTestRow({
    c,
    predicate: (item) => item.kind === "audio" || item.kind === "voice",
  });
  const media = await readTestMedia(c, row);
  const output = await ai.run(WHISPER_MODEL, {
    audio: encodeBase64(media.bytes),
    task: "transcribe",
    vad_filter: true,
  });
  return c.json({
    chat: row.chat,
    messageId: row.messageId,
    bytes: media.bytes.byteLength,
    text: (getModelTextField(output, "text") ?? "").slice(0, 500),
  });
};

const isPdfTestRow = (row: {
  readonly kind: string;
  readonly mime: string | null;
  readonly fileName: string | null;
}) => {
  const name = (row.fileName ?? "").toLowerCase();
  return (
    row.kind === "document" &&
    (row.mime === "application/pdf" || name.endsWith(".pdf"))
  );
};

const testOcrRoute = async (c: IContext) => {
  const aiSearch = requireAiSearch(c);
  const row = await findTestRow({ c, predicate: isPdfTestRow });
  const media = await readTestMedia(c, row);
  const instance = await ensureRagOcrInstance({
    aiSearch,
    instanceId: c.env.RAG_OCR_INSTANCE_ID,
  });
  const items = instance?.items;
  assertHttp(items, { message: "ocr instance unavailable", status: 503 });
  const item = await items.uploadAndPoll(
    `ocr-test-${row.messageId}.pdf`,
    new Blob([media.bytes], { type: "application/pdf" }),
    { pollIntervalMs: 2000, timeoutMs: 120000 },
  );
  const chunks =
    item.status === "completed"
      ? await items.get(item.id).chunks({ limit: 100 })
      : { result: [] };
  await items.delete(item.id).catch(() => undefined);
  return c.json({
    chat: row.chat,
    messageId: row.messageId,
    status: item.status,
    chunks: chunks.result.length,
    preview: chunks.result
      .map((chunk) => chunk.text)
      .join("\n")
      .slice(0, 500),
  });
};

const mediaTestRoute = async (c: IContext, query: IMediaTestQuery) => {
  if (query.mode === "ocr") return testOcrRoute(c);
  return testWhisperRoute(c);
};

export const createRagRoutes = () =>
  new Hono<IBridgeHonoEnv>()
    .get("/media/conversion-stats", conversionStatsRoute)
    .post("/media/test", validateQuery({ schema: mediaTestQuerySchema }), (c) =>
      mediaTestRoute(c, c.req.valid("query")),
    )
    .post("/corpus/export", exportCorpusRoute)
    .get("/corpus/status", validateQuery({ schema: idQuerySchema }), (c) =>
      getCorpusStatusRoute(c, c.req.valid("query")),
    )
    .get(
      "/corpus/object",
      validateQuery({ schema: corpusObjectQuerySchema }),
      (c) => getCorpusObjectRoute(c, c.req.valid("query")),
    )
    .get(
      "/corpus/list",
      validateQuery({ schema: corpusListQuerySchema }),
      (c) => listCorpusRoute(c, c.req.valid("query")),
    )
    .post("/rag/setup", setupRagRoute)
    .get("/rag/status", getRagStatusRoute)
    .get("/rag/search", validateQuery({ schema: ragSearchQuerySchema }), (c) =>
      searchRagRoute(c, c.req.valid("query")),
    )
    .get("/rag/ask", validateQuery({ schema: ragSearchQuerySchema }), (c) =>
      askRagRoute(c, c.req.valid("query")),
    )
    .post("/rag/index", validateQuery({ schema: ragIndexQuerySchema }), (c) =>
      indexRagRoute(c, c.req.valid("query")),
    )
    .get("/rag/index/status", validateQuery({ schema: idQuerySchema }), (c) =>
      getRagIndexStatusRoute(c, c.req.valid("query")),
    );
