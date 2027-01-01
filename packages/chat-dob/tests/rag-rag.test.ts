import { describe, expect, it } from "bun:test";

import {
  DEFAULT_RAG_INSTANCE_ID,
  DEFAULT_RAG_LIMIT,
  DEFAULT_RAG_OCR_INSTANCE_ID,
  MAX_RAG_LIMIT,
  MOONDREAM_MODEL,
  RAG_ANSWER_SYSTEM_PROMPT,
  RAG_METADATA_FIELDS,
  WHISPER_MODEL,
  buildRagFilters,
  createRagConfig,
  ensureRagInstance,
  ensureRagOcrInstance,
  filterRagMetadata,
  getModelTextField,
  getRagInstance,
  getRagLimit,
  getRagRetrieval,
  type IRagAiSearchInstance,
  type IRagAiSearchNamespace,
} from "../src/rag/rag.ts";

const createFakeInstance = (): IRagAiSearchInstance => ({
  info: async () => ({ id: "inst" }),
  stats: async () => ({ items: 1 }),
  search: async (params) => ({
    search_query: "query" in params ? (params.query ?? "") : "",
    chunks: [],
  }),
  chatCompletions: async () => ({ choices: [], chunks: [] }),
});

const createFakeNamespace = ({
  existing = [],
  createError = false,
}: {
  readonly existing?: readonly string[];
  readonly createError?: boolean;
} = {}) => {
  const instance = createFakeInstance();
  const created: AiSearchConfig[] = [];
  const got: string[] = [];
  const listCalls: unknown[] = [];
  const namespace: IRagAiSearchNamespace = {
    list: async (params) => {
      listCalls.push(params);
      return { result: existing.map((id) => ({ id })) };
    },
    get: (name) => {
      got.push(name);
      return instance;
    },
    create: async (config) => {
      if (createError) throw new Error("create failed");
      created.push(config);
      return instance;
    },
  };
  return { namespace, created, got, listCalls, instance };
};

describe("rag config", () => {
  it("exposes stable defaults and model constants", () => {
    expect(DEFAULT_RAG_INSTANCE_ID).toBe("chat-dob-rag");
    expect(DEFAULT_RAG_OCR_INSTANCE_ID).toBe("chat-dob-rag-ocr");
    expect(DEFAULT_RAG_LIMIT).toBe(10);
    expect(MAX_RAG_LIMIT).toBe(50);
    expect(RAG_ANSWER_SYSTEM_PROMPT).toContain("Corpus for this Tenant");
    expect(WHISPER_MODEL).toBe("@cf/openai/whisper-large-v3-turbo");
    expect(MOONDREAM_MODEL).toBe("@cf/moondream/moondream3.1-9B-A2B");
  });

  it("creates the default and OCR configs", () => {
    const base = createRagConfig();
    expect(base.indexing_options).toBeUndefined();
    expect(base).toMatchObject({
      id: DEFAULT_RAG_INSTANCE_ID,
      embedding_model: "@cf/baai/bge-m3",
      index_method: { vector: true, keyword: true },
      fusion_method: "rrf",
      reranking: true,
      reranking_model: "@cf/baai/bge-reranker-base",
      ai_search_model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      rewrite_query: false,
      cache: false,
    });
    expect(RAG_METADATA_FIELDS).toEqual([
      "tenant",
      "driver",
      "chat",
      "source",
      "month",
    ]);
    expect(base.custom_metadata).toEqual(
      RAG_METADATA_FIELDS.map((field_name) => ({
        field_name,
        data_type: "text",
      })),
    );
    const ocr = createRagConfig({ instanceId: "custom-ocr", ocr: true });
    expect(ocr.id).toBe("custom-ocr");
    expect(ocr).toMatchObject({ indexing_options: { use_ocr: true } });
  });

  it("gets and ensures search instances", async () => {
    const fake = createFakeNamespace({ existing: [DEFAULT_RAG_INSTANCE_ID] });
    expect(getRagInstance({ aiSearch: fake.namespace })).toBe(fake.instance);
    expect(
      getRagInstance({ aiSearch: fake.namespace, instanceId: "other" }),
    ).toBe(fake.instance);
    expect(await ensureRagInstance({ aiSearch: fake.namespace })).toEqual({
      instance: fake.instance,
      created: false,
    });
    expect(fake.created).toEqual([]);
    expect(fake.listCalls).toEqual([{ per_page: 50 }]);
    expect(fake.got).toEqual([
      DEFAULT_RAG_INSTANCE_ID,
      "other",
      DEFAULT_RAG_INSTANCE_ID,
    ]);
  });

  it("creates missing search instances with custom ids", async () => {
    const fake = createFakeNamespace();
    const result = await ensureRagInstance({
      aiSearch: fake.namespace,
      instanceId: "team-rag",
    });
    expect(result).toEqual({ instance: fake.instance, created: true });
    expect(fake.listCalls).toEqual([{ per_page: 50 }]);
    expect(fake.created).toHaveLength(1);
    expect(fake.created[0]?.id).toBe("team-rag");
  });

  it("ensures the OCR instance and tolerates failures", async () => {
    const existing = createFakeNamespace({
      existing: [DEFAULT_RAG_OCR_INSTANCE_ID],
    });
    expect(await ensureRagOcrInstance({ aiSearch: existing.namespace })).toBe(
      existing.instance,
    );
    expect(existing.got).toEqual([DEFAULT_RAG_OCR_INSTANCE_ID]);
    expect(existing.listCalls).toEqual([{ per_page: 50 }]);
    const created = createFakeNamespace();
    expect(
      await ensureRagOcrInstance({
        aiSearch: created.namespace,
        instanceId: "ocr-1",
      }),
    ).toBe(created.instance);
    expect(created.listCalls).toEqual([{ per_page: 50 }]);
    expect(created.created[0]).toMatchObject({
      id: "ocr-1",
      indexing_options: { use_ocr: true },
    });
    const failing = createFakeNamespace({ createError: true });
    expect(
      await ensureRagOcrInstance({ aiSearch: failing.namespace }),
    ).toBeNull();
  });
});

describe("rag metadata and filters", () => {
  it("keeps only schema fields with non-empty string values", () => {
    expect(
      filterRagMetadata({
        tenant: "alpha",
        driver: "wa",
        chat: "chat-1",
        source: "messages",
        month: "2026-12",
        extra: "ignored",
        empty: "",
      }),
    ).toEqual({
      tenant: "alpha",
      driver: "wa",
      chat: "chat-1",
      source: "messages",
      month: "2026-12",
    });
    expect(filterRagMetadata(undefined)).toEqual({});
    expect(filterRagMetadata({ chat: "" })).toEqual({});
  });

  it("always scopes filters by tenant and driver", () => {
    expect(
      buildRagFilters({
        tenantId: " alpha ",
        driver: "wa",
        chat: "chat-1",
        source: "attachments",
        monthFrom: "2026-01",
        monthTo: "2026-12",
      }),
    ).toEqual({
      tenant: "alpha",
      driver: "wa",
      chat: "chat-1",
      source: "attachments",
      month: { $gte: "2026-01", $lte: "2026-12" },
    });
    expect(
      buildRagFilters({
        tenantId: "",
        driver: "tg",
        monthFrom: "2026-12",
      }),
    ).toEqual({
      tenant: "default",
      driver: "tg",
      month: { $gte: "2026-12" },
    });
    expect(
      buildRagFilters({
        tenantId: "alpha",
        driver: "tg",
        monthTo: "2026-06",
      }),
    ).toEqual({
      tenant: "alpha",
      driver: "tg",
      month: { $lte: "2026-06" },
    });
    const bare = buildRagFilters({ tenantId: "alpha", driver: "tg" });
    expect(bare).toEqual({ tenant: "alpha", driver: "tg" });
    expect(Object.keys(bare)).toEqual(["tenant", "driver"]);
    expect(Object.hasOwn(bare, "chat")).toBe(false);
    expect(Object.hasOwn(bare, "source")).toBe(false);
    expect(Object.hasOwn(bare, "month")).toBe(false);
    const blanks = buildRagFilters({
      tenantId: "alpha",
      driver: "tg",
      chat: "",
      source: "",
      monthFrom: "",
      monthTo: "",
    });
    expect(Object.keys(blanks)).toEqual(["tenant", "driver"]);
  });

  it("clamps retrieval limits and builds retrieval options", () => {
    expect(getRagLimit(null)).toBe(DEFAULT_RAG_LIMIT);
    expect(getRagLimit(undefined)).toBe(DEFAULT_RAG_LIMIT);
    expect(getRagLimit(Number.NaN)).toBe(DEFAULT_RAG_LIMIT);
    expect(getRagLimit(Number.POSITIVE_INFINITY)).toBe(DEFAULT_RAG_LIMIT);
    expect(getRagLimit(0)).toBe(1);
    expect(getRagLimit(3.9)).toBe(3);
    expect(getRagLimit(999)).toBe(MAX_RAG_LIMIT);
    expect(getRagRetrieval({ filters: { tenant: "alpha" }, limit: 3 })).toEqual(
      { max_num_results: 3, filters: { tenant: "alpha" } },
    );
  });

  it("extracts text fields from model outputs", () => {
    expect(getModelTextField({ text: "  hi  " })).toBe("hi");
    expect(getModelTextField({ answer: "yes" }, "answer")).toBe("yes");
    expect(getModelTextField({ text: "" })).toBeNull();
    expect(getModelTextField({ text: 1 })).toBeNull();
    expect(getModelTextField(null)).toBeNull();
    expect(getModelTextField("text")).toBeNull();
    expect(getModelTextField(["x"])).toBeNull();
  });
});
