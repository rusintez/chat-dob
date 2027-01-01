import { describe, expect, it } from "bun:test";

import type {
  IRagAi,
  IRagAiSearchInstance,
  IRagAiSearchNamespace,
} from "@rusintez/chat-dob/rag";
import type {
  ICorpusExportParams,
  IRagCorpusBucket,
  IRagCorpusObject,
  IRagIndexParams,
} from "@rusintez/chat-dob/rag/workflows";

import { createApp } from "../src/app.ts";
import {
  createFakeBucket,
  createFakeEnv,
  createFakeStub,
  createFakeTgStub,
  createMediaRow,
} from "./fake-env.ts";

const app = createApp();

const createFakeCorpusBucket = (
  entries: Record<
    string,
    { readonly body: string; readonly metadata?: Record<string, string> }
  > = {},
) => {
  const objects = new Map<
    string,
    { body: string; metadata: Record<string, string> }
  >(
    Object.entries(entries).map(([key, value]) => [
      key,
      { body: value.body, metadata: value.metadata ?? {} },
    ]),
  );
  const puts: { key: string; value: unknown; options: unknown }[] = [];
  const lists: unknown[] = [];
  const bucket: IRagCorpusBucket = {
    get: async (key) => {
      const found = objects.get(key);
      if (!found) return null;
      const object: IRagCorpusObject = {
        text: async () => found.body,
        blob: async () => new Blob([found.body]),
        size: found.body.length,
        etag: "etag-1",
        customMetadata: found.metadata,
      };
      return object;
    },
    put: async (key, value, options) => {
      puts.push({ key, value, options });
      objects.set(key, {
        body: typeof value === "string" ? value : "",
        metadata: options?.customMetadata ?? {},
      });
    },
    list: async (options) => {
      lists.push(options);
      const prefix = options?.prefix ?? "";
      const keys = [...objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .toSorted();
      const start = options?.cursor === undefined ? 0 : Number(options.cursor);
      const limit = options?.limit ?? 50;
      const page = keys.slice(start, start + limit);
      const truncated = start + limit < keys.length;
      const includeMetadata = options?.include?.includes("customMetadata");
      return {
        objects: page.map((key) => {
          const found = objects.get(key);
          if (!includeMetadata) return { key };
          return { key, customMetadata: found?.metadata ?? {} };
        }),
        truncated,
        cursor: truncated ? String(start + limit) : undefined,
      };
    },
  };
  return { bucket, puts, lists, objects };
};

const createFakeSearchInstance = () => {
  const searchCalls: unknown[] = [];
  const chatCalls: unknown[] = [];
  const uploaded: { name: string; content: unknown; options: unknown }[] = [];
  const deleted: string[] = [];
  const item = {
    id: "item-1",
    status: "completed",
  };
  const instance: IRagAiSearchInstance = {
    info: async () => ({ id: "chat-dob-rag" }),
    stats: async () => ({ items: 2 }),
    search: async (params) => {
      searchCalls.push(params);
      return {
        search_query: "query" in params ? (params.query ?? "") : "",
        chunks: [],
      };
    },
    chatCompletions: async (params) => {
      chatCalls.push(params);
      return { choices: [], chunks: [] };
    },
    items: {
      upload: async (name, content, options) => {
        uploaded.push({ name, content, options });
        return item;
      },
      uploadAndPoll: async (name, content, options) => {
        uploaded.push({ name, content, options });
        return item;
      },
      get: () => ({
        chunks: async () => ({
          result: [{ text: "ocr chunk one" }, { text: "ocr chunk two" }],
        }),
      }),
      delete: async (id) => {
        deleted.push(id);
      },
    },
  };
  return { instance, searchCalls, chatCalls, uploaded, deleted };
};

const createFakeSearchNamespace = ({
  existing = [],
  createError = false,
}: {
  readonly existing?: readonly string[];
  readonly createError?: boolean;
} = {}) => {
  const fake = createFakeSearchInstance();
  const instances = new Map<string, IRagAiSearchInstance>();
  const created: AiSearchConfig[] = [];
  const namespace: IRagAiSearchNamespace = {
    list: async () => ({
      result: existing.map((id) => ({ id })),
    }),
    get: (name) => {
      const found = instances.get(name);
      if (found) return found;
      instances.set(name, fake.instance);
      return fake.instance;
    },
    create: async (config) => {
      if (createError) throw new Error("create failed");
      created.push(config);
      instances.set(config.id, fake.instance);
      return fake.instance;
    },
  };
  return { namespace, created, ...fake };
};

const createFakeAi = (): IRagAi => ({
  toMarkdown: async (document) => ({
    id: "conv-1",
    name: document.name,
    mimeType: document.blob.type || "application/octet-stream",
    format: "markdown",
    tokens: 3,
    data: `md:${document.name}`,
  }),
  run: async (model) => {
    if (model.includes("whisper")) return { text: "hello audio" };
    return { answer: "ocr answer" };
  },
});

const createFakeWorkflow = () => {
  const created: { id: string; params: unknown }[] = [];
  const statuses = new Map<string, unknown>();
  const workflow = {
    create: async (options: { id: string; params: unknown }) => {
      created.push(options);
      statuses.set(options.id, { status: "complete", output: { ok: true } });
      return { id: options.id };
    },
    get: async (id: string) => {
      if (!statuses.has(id)) throw new Error("not found");
      return { status: async () => statuses.get(id) };
    },
  };
  return { workflow, created };
};

describe("rag status and setup routes", () => {
  it("requires AI Search for status and search routes", async () => {
    const env = createFakeEnv();
    const status = await app.request("/rag/status", {}, env);
    expect(status.status).toBe(503);
    expect(await status.json()).toEqual({
      error: "ai search not configured",
    });
    const search = await app.request("/rag/search?q=hello", {}, env);
    expect(search.status).toBe(503);
    const setup = await app.request("/rag/setup", { method: "POST" }, env);
    expect(setup.status).toBe(503);
  });

  it("reports instance status and creates missing instances during setup", async () => {
    const fake = createFakeSearchNamespace();
    const env = createFakeEnv({
      aiSearch: fake.namespace,
      ragInstanceId: "team-rag",
      ragOcrInstanceId: "team-ocr",
    });
    const status = await app.request("/rag/status", {}, env);
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({
      info: { id: "chat-dob-rag" },
      stats: { items: 2 },
    });
    const setup = await app.request("/rag/setup", { method: "POST" }, env);
    expect(setup.status).toBe(200);
    expect(await setup.json()).toMatchObject({
      created: true,
      info: { id: "chat-dob-rag" },
      stats: { items: 2 },
      ocrInstance: "team-ocr",
    });
    expect(fake.created.map((config) => config.id)).toEqual([
      "team-rag",
      "team-ocr",
    ]);
    expect(fake.created[1]).toMatchObject({
      indexing_options: { use_ocr: true },
    });
  });

  it("reports existing instances and unavailable OCR", async () => {
    const existing = createFakeSearchNamespace({
      existing: ["chat-dob-rag"],
    });
    const setup = await app.request(
      "/rag/setup",
      { method: "POST" },
      createFakeEnv({ aiSearch: existing.namespace }),
    );
    expect(setup.status).toBe(200);
    expect(await setup.json()).toMatchObject({
      created: false,
      ocrInstance: "chat-dob-rag-ocr",
    });
    const failing = createFakeSearchNamespace({
      existing: ["chat-dob-rag"],
      createError: true,
    });
    const failed = await app.request(
      "/rag/setup",
      { method: "POST" },
      createFakeEnv({ aiSearch: failing.namespace }),
    );
    expect(failed.status).toBe(200);
    expect(await failed.json()).toMatchObject({ ocrInstance: null });
  });
});

describe("rag search and ask routes", () => {
  it("scopes search by tenant, driver, and optional filters", async () => {
    const fake = createFakeSearchNamespace();
    const env = createFakeEnv({
      aiSearch: fake.namespace,
      bridgeId: "team",
    });
    const response = await app.request(
      "/api/telegram/rag/search?q=hello&chat=tg%3A42&source=attachments&monthFrom=2026-01&monthTo=2026-12&limit=3",
      {},
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      search_query: "hello",
      chunks: [],
    });
    expect(fake.searchCalls).toEqual([
      {
        query: "hello",
        ai_search_options: {
          retrieval: {
            max_num_results: 3,
            filters: {
              tenant: "team",
              driver: "tg",
              chat: "tg:42",
              source: "attachments",
              month: { $gte: "2026-01", $lte: "2026-12" },
            },
          },
        },
      },
    ]);
  });

  it("validates search and ask query parameters", async () => {
    const fake = createFakeSearchNamespace();
    const env = createFakeEnv({ aiSearch: fake.namespace });
    const invalidPaths = [
      "/rag/search",
      "/rag/search?q=%20%20",
      "/rag/search?q=x&source=other",
      "/rag/search?q=x&monthFrom=2026-13",
      "/rag/ask",
    ];
    await Promise.all(
      invalidPaths.map(async (path) => {
        const response = await app.request(path, {}, env);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: "invalid input" });
      }),
    );
    expect(fake.searchCalls).toEqual([]);
    expect(fake.chatCalls).toEqual([]);
  });

  it("answers with a tenant-scoped prompt and reranking", async () => {
    const fake = createFakeSearchNamespace();
    const env = createFakeEnv({
      aiSearch: fake.namespace,
      driver: "wa",
    });
    const response = await app.request(
      "/api/whatsapp/rag/ask?q=what+is+new&monthFrom=2026-12",
      {},
      env,
    );
    expect(response.status).toBe(200);
    expect(fake.chatCalls).toHaveLength(1);
    expect(fake.chatCalls[0]).toMatchObject({
      messages: [{ role: "system" }, { role: "user", content: "what is new" }],
      ai_search_options: {
        retrieval: {
          max_num_results: 10,
          filters: {
            tenant: "default",
            driver: "wa",
            month: { $gte: "2026-12" },
          },
        },
        reranking: { enabled: true },
      },
    });
  });
});

describe("corpus and rag workflow routes", () => {
  it("creates corpus export workflows and reports status", async () => {
    const fake = createFakeWorkflow();
    const env = createFakeEnv({
      corpusWorkflow: fake.workflow as unknown as Workflow<ICorpusExportParams>,
      bridgeId: "team",
    });
    const exported = await app.request(
      "/api/telegram/corpus/export",
      { method: "POST" },
      env,
    );
    expect(exported.status).toBe(200);
    const body = (await exported.json()) as { id: string };
    expect(body.id).toMatch(/^corpus-/);
    expect(fake.created[0]).toEqual({
      id: body.id,
      params: { tenantId: "team", driver: "tg", mode: "backfill" },
    });
    const status = await app.request(`/corpus/status?id=${body.id}`, {}, env);
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({
      id: body.id,
      status: "complete",
      output: { ok: true },
    });
    const missing = await app.request("/corpus/status?id=missing", {}, env);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "workflow not found" });
    const invalid = await app.request("/corpus/status", {}, env);
    expect(invalid.status).toBe(400);
    const unconfigured = await app.request(
      "/corpus/export",
      { method: "POST" },
      createFakeEnv(),
    );
    expect(unconfigured.status).toBe(503);
  });

  it("creates rag index workflows within the tenant prefix", async () => {
    const fake = createFakeWorkflow();
    const env = createFakeEnv({
      ragWorkflow: fake.workflow as unknown as Workflow<IRagIndexParams>,
      bridgeId: "team",
    });
    const response = await app.request(
      "/rag/index?prefix=corpus/team/wa/chats",
      { method: "POST" },
      env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { id: string };
    expect(body.id).toMatch(/^rag-index-/);
    expect(fake.created[0]).toEqual({
      id: body.id,
      params: {
        tenantId: "team",
        driver: "wa",
        mode: "backfill",
        prefix: "corpus/team/wa/chats",
      },
    });
    const defaulted = await app.request(
      "/api/whatsapp/rag/index",
      { method: "POST" },
      env,
    );
    expect(defaulted.status).toBe(200);
    expect(fake.created[1]?.params).toEqual({
      tenantId: "team",
      driver: "wa",
      mode: "backfill",
    });
    const forbidden = await app.request(
      "/rag/index?prefix=corpus/other/wa/",
      { method: "POST" },
      env,
    );
    expect(forbidden.status).toBe(400);
    expect(await forbidden.json()).toEqual({
      error: "prefix outside tenant corpus scope",
    });
    const status = await app.request(
      `/rag/index/status?id=${body.id}`,
      {},
      env,
    );
    expect(status.status).toBe(200);
    const missing = await app.request("/rag/index/status?id=missing", {}, env);
    expect(missing.status).toBe(404);
    const invalid = await app.request("/rag/index/status", {}, env);
    expect(invalid.status).toBe(400);
    const unconfigured = await app.request(
      "/rag/index",
      { method: "POST" },
      createFakeEnv(),
    );
    expect(unconfigured.status).toBe(503);
  });
});

describe("corpus object and list routes", () => {
  it("reads objects only inside the tenant corpus scope", async () => {
    const prefix = "corpus/team/wa/chats/c1/";
    const fake = createFakeCorpusBucket({
      [`${prefix}2026-12.md`]: {
        body: "# Chat\nhello".repeat(400),
        metadata: { tenant: "team", driver: "wa" },
      },
    });
    const env = createFakeEnv({
      corpusBucket: fake.bucket,
      bridgeId: "team",
    });
    const response = await app.request(
      `/api/whatsapp/corpus/object?key=${encodeURIComponent(`${prefix}2026-12.md`)}`,
      {},
      env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      exists: boolean;
      key: string;
      size: number;
      etag: string;
      preview: string;
    };
    expect(body.exists).toBe(true);
    expect(body.key).toBe(`${prefix}2026-12.md`);
    expect(body.size).toBe("# Chat\nhello".repeat(400).length);
    expect(body.etag).toBe("etag-1");
    expect(body.preview).toHaveLength(2000);
    const outside = await app.request(
      `/corpus/object?key=${encodeURIComponent("corpus/other/wa/x.md")}`,
      {},
      env,
    );
    expect(outside.status).toBe(400);
    const missing = await app.request(
      `/corpus/object?key=${encodeURIComponent(`${prefix}missing.md`)}`,
      {},
      env,
    );
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "object not found" });
    const noBucket = await app.request(
      `/corpus/object?key=${encodeURIComponent(`${prefix}2026-12.md`)}`,
      {},
      createFakeEnv({ bridgeId: "team" }),
    );
    expect(noBucket.status).toBe(503);
  });

  it("lists corpus objects inside the tenant prefix", async () => {
    const fake = createFakeCorpusBucket({
      "corpus/team/wa/chats/c1/a.md": { body: "a", metadata: { chat: "c1" } },
      "corpus/team/wa/chats/c1/b.md": { body: "b" },
      "corpus/other/wa/chats/c1/c.md": { body: "c" },
    });
    const env = createFakeEnv({
      corpusBucket: fake.bucket,
      bridgeId: "team",
    });
    const response = await app.request(
      "/api/whatsapp/corpus/list?limit=1",
      {},
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      objects: [
        {
          key: "corpus/team/wa/chats/c1/a.md",
          customMetadata: { chat: "c1" },
        },
      ],
      truncated: true,
      cursor: "1",
    });
    expect(fake.lists[0]).toEqual({
      prefix: "corpus/team/wa/",
      limit: 1,
      include: ["customMetadata"],
    });
    const second = await app.request("/corpus/list?limit=1&cursor=1", {}, env);
    expect(await second.json()).toEqual({
      objects: [{ key: "corpus/team/wa/chats/c1/b.md", customMetadata: {} }],
      truncated: false,
      cursor: null,
    });
    expect(fake.lists[1]).toEqual({
      prefix: "corpus/team/wa/",
      limit: 1,
      cursor: "1",
      include: ["customMetadata"],
    });
    const forbidden = await app.request(
      "/corpus/list?prefix=corpus/other/wa/",
      {},
      env,
    );
    expect(forbidden.status).toBe(400);
    expect(await forbidden.json()).toEqual({
      error: "prefix outside tenant corpus scope",
    });
    const noBucket = await app.request(
      "/corpus/list",
      {},
      createFakeEnv({ bridgeId: "team" }),
    );
    expect(noBucket.status).toBe(503);
  });
});

describe("media conversion stats and test routes", () => {
  it("proxies conversion stats to the selected driver stub", async () => {
    const wa = createFakeStub({
      conversionStats: () =>
        Promise.resolve([{ status: "done", n: 2, tokens: 10 }]),
    });
    const response = await app.request(
      "/media/conversion-stats",
      {},
      createFakeEnv({ stub: wa.stub }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { status: "done", n: 2, tokens: 10 },
    ]);
  });

  it("diagnoses whisper transcription from driver media", async () => {
    const wa = createFakeStub({
      media: () =>
        Promise.resolve([
          createMediaRow({
            kind: "audio",
            mime: "audio/ogg",
            r2Key: "media/alpha/c1/m1.ogg",
          }),
        ]),
    });
    const env = createFakeEnv({
      stub: wa.stub,
      ai: createFakeAi(),
      bucket: createFakeBucket({
        "media/alpha/c1/m1.ogg": {
          bytes: "voice-bytes",
          contentType: "audio/ogg",
        },
      }),
    });
    const response = await app.request("/media/test", { method: "POST" }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      chat: "chat-1",
      messageId: "msg-1",
      bytes: 11,
      text: "hello audio",
    });
    const noRow = await app.request(
      "/media/test",
      { method: "POST" },
      createFakeEnv({ ai: createFakeAi() }),
    );
    expect(noRow.status).toBe(404);
    const noAi = await app.request(
      "/media/test",
      { method: "POST" },
      createFakeEnv({ stub: wa.stub, bucket: createFakeEnv().MEDIA_BUCKET }),
    );
    expect(noAi.status).toBe(503);
    const invalid = await app.request(
      "/media/test?mode=bad",
      { method: "POST" },
      env,
    );
    expect(invalid.status).toBe(400);
  });

  it("diagnoses telegram whisper and OCR downloads", async () => {
    const tg = createFakeTgStub({
      media: () =>
        Promise.resolve([
          createMediaRow({
            kind: "voice",
            mime: "audio/ogg",
            r2Key: null,
          }),
        ]),
      downloadMedia: (args) =>
        Promise.resolve({
          chat: args.chat,
          messageId: args.id,
          mime: "audio/ogg",
          fileName: "voice.ogg",
          size: 3,
          data: btoa("abc"),
        }),
    });
    const ai = createFakeAi();
    const env = createFakeEnv({
      driver: "tg",
      tgStub: tg.stub,
      ai,
    });
    const whisper = await app.request("/media/test", { method: "POST" }, env);
    expect(whisper.status).toBe(200);
    expect(await whisper.json()).toMatchObject({
      chat: "chat-1",
      messageId: "msg-1",
      bytes: 3,
      text: "hello audio",
    });

    const pdfTg = createFakeTgStub({
      media: () =>
        Promise.resolve([
          createMediaRow({
            kind: "document",
            mime: "application/pdf",
            fileName: "report.pdf",
            r2Key: null,
          }),
        ]),
      downloadMedia: (args) =>
        Promise.resolve({
          chat: args.chat,
          messageId: args.id,
          mime: "application/pdf",
          fileName: "report.pdf",
          size: 3,
          data: btoa("pdf"),
        }),
    });
    const fakeSearch = createFakeSearchNamespace();
    const ocr = await app.request(
      "/media/test?mode=ocr",
      { method: "POST" },
      createFakeEnv({
        driver: "tg",
        tgStub: pdfTg.stub,
        aiSearch: fakeSearch.namespace,
      }),
    );
    expect(ocr.status).toBe(200);
    expect(await ocr.json()).toEqual({
      chat: "chat-1",
      messageId: "msg-1",
      status: "completed",
      chunks: 2,
      preview: "ocr chunk one\nocr chunk two",
    });
    expect(fakeSearch.uploaded[0]).toMatchObject({
      name: "ocr-test-msg-1.pdf",
    });
    expect(fakeSearch.deleted).toEqual(["item-1"]);

    const failed = createFakeSearchNamespace({ createError: true });
    const unavailable = await app.request(
      "/media/test?mode=ocr",
      { method: "POST" },
      createFakeEnv({
        driver: "tg",
        tgStub: pdfTg.stub,
        aiSearch: failed.namespace,
      }),
    );
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({
      error: "ocr instance unavailable",
    });
    const noPdf = await app.request(
      "/media/test?mode=ocr",
      { method: "POST" },
      createFakeEnv({
        aiSearch: createFakeSearchNamespace().namespace,
      }),
    );
    expect(noPdf.status).toBe(404);
  });
});
