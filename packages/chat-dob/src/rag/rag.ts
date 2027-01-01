import { normalizeTenantId } from "../core/tenancy.ts";

export const DEFAULT_RAG_INSTANCE_ID = "chat-dob-rag";
export const DEFAULT_RAG_OCR_INSTANCE_ID = "chat-dob-rag-ocr";
export const DEFAULT_RAG_LIMIT = 10;
export const MAX_RAG_LIMIT = 50;

export const RAG_METADATA_FIELDS = [
  "tenant",
  "driver",
  "chat",
  "source",
  "month",
] as const;

export const RAG_ANSWER_SYSTEM_PROMPT =
  "Answer only from the retrieved Corpus for this Tenant. Mention the chat and UTC month from the source chunks when citing.";

export const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";
export const MOONDREAM_MODEL = "@cf/moondream/moondream3.1-9B-A2B";

const RAG_EMBEDDING_MODEL = "@cf/baai/bge-m3";
const RAG_RERANK_MODEL = "@cf/baai/bge-reranker-base";
const RAG_CHAT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

export type IRagAiSearchItem = {
  chunks(params?: {
    readonly limit?: number;
  }): Promise<{ readonly result: readonly { readonly text: string }[] }>;
};

export type IRagAiSearchItems = {
  upload(
    name: string,
    content: Blob | string | ReadableStream,
    options?: { readonly metadata?: Record<string, unknown> },
  ): Promise<unknown>;
  uploadAndPoll(
    name: string,
    content: Blob | string | ReadableStream,
    options?: {
      readonly metadata?: Record<string, unknown>;
      readonly pollIntervalMs?: number;
      readonly timeoutMs?: number;
    },
  ): Promise<{ readonly id: string; readonly status: string }>;
  get(itemId: string): IRagAiSearchItem;
  delete(itemId: string): Promise<unknown>;
};

export type IRagAiSearchInstance = {
  info(): Promise<unknown>;
  stats(): Promise<unknown>;
  search(params: AiSearchSearchRequest): Promise<AiSearchSearchResponse>;
  chatCompletions(
    params: AiSearchChatCompletionsRequest,
  ): Promise<AiSearchChatCompletionsResponse>;
  readonly items?: IRagAiSearchItems | undefined;
};

export type IRagAiSearchNamespace = {
  list(params?: {
    readonly per_page?: number;
  }): Promise<{ readonly result: readonly { readonly id: string }[] }>;
  get(name: string): IRagAiSearchInstance;
  create(config: AiSearchConfig): Promise<IRagAiSearchInstance>;
};

export type IRagAi = {
  toMarkdown(document: MarkdownDocument): Promise<ConversionResponse>;
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
};

type IRagOcrIndexingOptions = {
  readonly keyword_tokenizer?: "porter" | "trigram";
  readonly use_ocr?: boolean;
};

const buildBaseConfig = (instanceId: string) => {
  return {
    id: instanceId,
    embedding_model: RAG_EMBEDDING_MODEL,
    index_method: { vector: true, keyword: true },
    fusion_method: "rrf",
    reranking: true,
    reranking_model: RAG_RERANK_MODEL,
    ai_search_model: RAG_CHAT_MODEL,
    rewrite_query: false,
    cache: false,
    custom_metadata: RAG_METADATA_FIELDS.map((field_name) => ({
      field_name,
      data_type: "text" as const,
    })),
  } satisfies AiSearchConfig;
};

/**
 * `use_ocr` is accepted by AI Search but missing from workers-types; intersect
 * it into the indexing options instead of casting the whole config.
 */
export const createRagConfig = ({
  instanceId = DEFAULT_RAG_INSTANCE_ID,
  ocr = false,
}: {
  readonly instanceId?: string | undefined;
  readonly ocr?: boolean | undefined;
} = {}): AiSearchConfig => {
  const base = buildBaseConfig(instanceId);
  if (!ocr) return base;
  const indexing_options: NonNullable<AiSearchConfig["indexing_options"]> &
    IRagOcrIndexingOptions = { use_ocr: true };
  return { ...base, indexing_options };
};

export const getRagInstance = ({
  aiSearch,
  instanceId,
}: {
  readonly aiSearch: IRagAiSearchNamespace;
  readonly instanceId?: string | undefined;
}): IRagAiSearchInstance => {
  return aiSearch.get(instanceId ?? DEFAULT_RAG_INSTANCE_ID);
};

export const ensureRagInstance = async ({
  aiSearch,
  instanceId,
}: {
  readonly aiSearch: IRagAiSearchNamespace;
  readonly instanceId?: string | undefined;
}): Promise<{
  readonly instance: IRagAiSearchInstance;
  readonly created: boolean;
}> => {
  const id = instanceId ?? DEFAULT_RAG_INSTANCE_ID;
  const listed = await aiSearch.list({ per_page: 50 });
  const exists = listed.result.some((item) => item.id === id);
  if (exists) return { instance: aiSearch.get(id), created: false };
  const instance = await aiSearch.create(createRagConfig({ instanceId: id }));
  return { instance, created: true };
};

export const ensureRagOcrInstance = async ({
  aiSearch,
  instanceId,
}: {
  readonly aiSearch: IRagAiSearchNamespace;
  readonly instanceId?: string | undefined;
}): Promise<IRagAiSearchInstance | null> => {
  try {
    const id = instanceId ?? DEFAULT_RAG_OCR_INSTANCE_ID;
    const listed = await aiSearch.list({ per_page: 50 });
    const exists = listed.result.some((item) => item.id === id);
    if (exists) return aiSearch.get(id);
    return await aiSearch.create(
      createRagConfig({ instanceId: id, ocr: true }),
    );
  } catch {
    return null;
  }
};

export const filterRagMetadata = (
  custom: Record<string, string> | undefined,
): Record<string, string> => {
  const metadata: Record<string, string> = {};
  if (!custom) return metadata;
  for (const field of RAG_METADATA_FIELDS) {
    const value = custom[field];
    if (typeof value === "string" && value.length > 0) {
      metadata[field] = value;
    }
  }
  return metadata;
};

export type IRagFilterInput = {
  readonly tenantId: string;
  readonly driver: string;
  readonly chat?: string | null | undefined;
  readonly source?: string | null | undefined;
  readonly monthFrom?: string | null | undefined;
  readonly monthTo?: string | null | undefined;
};

export const buildRagFilters = ({
  tenantId,
  driver,
  chat,
  source,
  monthFrom,
  monthTo,
}: IRagFilterInput): VectorizeVectorMetadataFilter => {
  const filters: VectorizeVectorMetadataFilter = {
    tenant: normalizeTenantId(tenantId),
    driver,
  };
  if (chat) filters.chat = chat;
  if (source) filters.source = source;
  const month: { $gte?: string; $lte?: string } = {};
  if (monthFrom) month.$gte = monthFrom;
  if (monthTo) month.$lte = monthTo;
  if (monthFrom || monthTo) filters.month = month;
  return filters;
};

export const getModelTextField = (value: unknown, field = "text") => {
  if (typeof value !== "object" || value === null) return null;
  const raw = (value as Record<string, unknown>)[field];
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
};

export const getRagLimit = (raw: number | null | undefined) => {
  if (raw === null || raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_RAG_LIMIT;
  }
  return Math.min(MAX_RAG_LIMIT, Math.max(1, Math.floor(raw)));
};

export const getRagRetrieval = ({
  filters,
  limit,
}: {
  readonly filters: VectorizeVectorMetadataFilter;
  readonly limit?: number | null | undefined;
}): NonNullable<AiSearchOptions["retrieval"]> => {
  return {
    max_num_results: getRagLimit(limit),
    filters,
  };
};
