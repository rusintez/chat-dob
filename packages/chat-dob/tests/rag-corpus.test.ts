import { describe, expect, it } from "bun:test";

import type {
  IBridgeCorpusMediaGroup,
  IBridgeCorpusMediaRow,
  IBridgeCorpusMessageGroup,
  IBridgeCorpusMessageRow,
} from "../src/core/types.ts";
import {
  buildAttachmentSection,
  buildMediaGroupDoc,
  buildMessageGroupDoc,
  getAttachmentDocKey,
  getAttachmentExtension,
  getAttachmentFileName,
  getConversionCacheKey,
  getCorpusMonth,
  getCorpusPrefix,
  getCorpusScopePrefix,
  getMessageDocKey,
  isCorpusPrefixAllowed,
  isKeyWithinCorpusScope,
} from "../src/rag/corpus.ts";

const scope = { tenantId: "alpha", driver: "wa" };

const messageRow = (
  overrides: Partial<IBridgeCorpusMessageRow> = {},
): IBridgeCorpusMessageRow => ({
  id: "m1",
  chat: "1203@g.us",
  ts: 1_798_500_000,
  fromMe: false,
  sender: "123@lid",
  kind: "text",
  body: "hello",
  chatName: "Test group",
  ...overrides,
});

const mediaRow = (
  overrides: Partial<IBridgeCorpusMediaRow> = {},
): IBridgeCorpusMediaRow => ({
  chat: "1203@g.us",
  chatName: "Test group",
  messageId: "m1",
  kind: "document",
  mime: "application/pdf",
  fileName: "report.pdf",
  size: 1234,
  r2Key: "media/alpha/1203_g.us/m1.pdf",
  ts: 1_798_500_000,
  fromMe: false,
  participant: null,
  body: "[document: report.pdf] quarterly report",
  ...overrides,
});

const messageGroup = (
  rows: readonly IBridgeCorpusMessageRow[],
): IBridgeCorpusMessageGroup => ({
  chat: "1203@g.us",
  chatName: "Test group",
  month: "2026-12",
  rows,
});

const mediaGroup = (
  rows: readonly IBridgeCorpusMediaRow[],
): IBridgeCorpusMediaGroup => ({
  chat: "1203@g.us",
  chatName: "Test group",
  month: "2026-12",
  rows,
});

describe("corpus keys and scope", () => {
  it("formats UTC months from unix seconds", () => {
    expect(getCorpusMonth(0)).toBe("1970-01");
    expect(getCorpusMonth(1_798_500_000)).toBe("2026-12");
  });

  it("builds tenant and driver scoped prefixes and keys", () => {
    expect(getCorpusScopePrefix(scope)).toBe("corpus/alpha/wa");
    expect(getCorpusPrefix(scope)).toBe("corpus/alpha/wa/");
    expect(
      getCorpusScopePrefix({ tenantId: " my/tenant ", driver: "tg" }),
    ).toBe("corpus/my_tenant/tg");
    expect(getCorpusScopePrefix({ tenantId: "", driver: "wa" })).toBe(
      "corpus/default/wa",
    );
    expect(
      getMessageDocKey({ scope, chat: "1203@g.us", month: "2026-12" }),
    ).toBe("corpus/alpha/wa/chats/1203_g.us/2026-12.md");
    expect(
      getAttachmentDocKey({ scope, chat: "1203@g.us", month: "2026-12" }),
    ).toBe("corpus/alpha/wa/attachments/1203_g.us/2026-12.md");
    expect(
      getConversionCacheKey({
        scope,
        chat: "1203@g.us",
        messageId: "m1",
      }),
    ).toBe("rag-cache/alpha/wa/attachments/1203_g.us/m1.json");
  });

  it("guards corpus keys and prefixes inside the tenant scope", () => {
    expect(
      isKeyWithinCorpusScope({
        key: "corpus/alpha/wa/chats/c1/2026-12.md",
        scope,
      }),
    ).toBe(true);
    expect(
      isKeyWithinCorpusScope({
        key: "corpus/beta/wa/chats/c1/2026-12.md",
        scope,
      }),
    ).toBe(false);
    expect(
      isKeyWithinCorpusScope({
        key: "corpus/alpha/wa/../beta/wa/chats/c1/2026-12.md",
        scope,
      }),
    ).toBe(false);
    expect(
      isKeyWithinCorpusScope({
        key: "rag-cache/alpha/wa/attachments/c1/m1.json",
        scope,
      }),
    ).toBe(false);
    expect(isCorpusPrefixAllowed({ prefix: "corpus/alpha/wa", scope })).toBe(
      true,
    );
    expect(
      isCorpusPrefixAllowed({ prefix: "corpus/alpha/wa/chats", scope }),
    ).toBe(true);
    expect(isCorpusPrefixAllowed({ prefix: "corpus/alpha/wa2", scope })).toBe(
      false,
    );
    expect(
      isCorpusPrefixAllowed({ prefix: "  corpus/alpha/wa  ", scope }),
    ).toBe(true);
    expect(isCorpusPrefixAllowed({ prefix: "  ", scope })).toBe(false);
    expect(
      isCorpusPrefixAllowed({ prefix: "corpus/alpha/wa/../x", scope }),
    ).toBe(false);
    expect(isCorpusPrefixAllowed({ prefix: "corpus/beta/wa", scope })).toBe(
      false,
    );
  });

  it("names attachments from file names, object keys, and ids", () => {
    expect(getAttachmentFileName(mediaRow())).toBe("report.pdf");
    expect(
      getAttachmentFileName(mediaRow({ fileName: null, r2Key: "a/b/m1.jpg" })),
    ).toBe("m1.jpg");
    expect(
      getAttachmentFileName(
        mediaRow({ fileName: null, r2Key: "media/alpha/c/id" }),
      ),
    ).toBe("id");
    expect(
      getAttachmentFileName(mediaRow({ fileName: null, r2Key: null })),
    ).toBe("m1");
    expect(
      getAttachmentFileName(mediaRow({ fileName: "", r2Key: "media/a/" })),
    ).toBe("m1");
    expect(
      getAttachmentFileName(mediaRow({ fileName: "", r2Key: "a/b/m2.jpg" })),
    ).toBe("m2.jpg");
    expect(getAttachmentExtension(mediaRow())).toBe("pdf");
    expect(
      getAttachmentExtension(
        mediaRow({ fileName: null, r2Key: "a/b/m1.AUDIO" }),
      ),
    ).toBe("audio");
    expect(getAttachmentExtension(mediaRow({ fileName: "notes" }))).toBe("");
    expect(getAttachmentExtension(mediaRow({ fileName: ".hidden" }))).toBe("");
    expect(getAttachmentExtension(mediaRow({ fileName: "file." }))).toBe("");
    expect(getAttachmentExtension(mediaRow({ fileName: "a.b c" }))).toBe("b_c");
  });
});

describe("corpus message documents", () => {
  it("builds one month doc per chat with ordered messages", () => {
    const doc = buildMessageGroupDoc({
      scope,
      group: messageGroup([
        messageRow({ id: "b", ts: 1_798_500_100, body: "second" }),
        messageRow({ id: "a", ts: 1_798_500_000, body: "first" }),
        messageRow({
          id: "c",
          fromMe: true,
          sender: null,
          body: "from me",
        }),
      ]),
    });
    expect(doc.key).toBe("corpus/alpha/wa/chats/1203_g.us/2026-12.md");
    expect(doc.metadata).toEqual({
      tenant: "alpha",
      driver: "wa",
      chat: "1203@g.us",
      source: "messages",
      month: "2026-12",
    });
    expect(doc.body).toContain("# Chat history");
    expect(doc.body).toContain("Tenant: alpha");
    expect(doc.body).toContain("Driver: wa");
    expect(doc.body).toContain("Chat: Test group (1203@g.us)");
    expect(doc.body).toContain("Month (UTC): 2026-12");
    expect(doc.body).toContain("Messages: 3");
    expect(doc.body).toBe(
      [
        "# Chat history",
        "Tenant: alpha",
        "Driver: wa",
        "Chat: Test group (1203@g.us)",
        "Month (UTC): 2026-12",
        "Messages: 3",
        "",
        "[2026-12-28T23:20:00.000Z] 123@lid: first",
        "[2026-12-28T23:20:00.000Z] me: from me",
        "[2026-12-28T23:21:40.000Z] 123@lid: second",
      ].join("\n"),
    );
  });

  it("orders equal timestamps by message id", () => {
    const doc = buildMessageGroupDoc({
      scope,
      group: messageGroup([
        messageRow({ id: "b", body: "b" }),
        messageRow({ id: "a", body: "a" }),
      ]),
    });
    expect(doc.body.indexOf(": a")).toBeLessThan(doc.body.indexOf(": b"));
  });

  it("handles unnamed chats and unknown senders", () => {
    const doc = buildMessageGroupDoc({
      scope: { tenantId: "  ", driver: "tg" },
      group: {
        chat: "tg:42",
        chatName: null,
        month: "2026-01",
        rows: [messageRow({ sender: null, chatName: null })],
      },
    });
    expect(doc.metadata.tenant).toBe("default");
    expect(doc.body).toBe(
      [
        "# Chat history",
        "Tenant: default",
        "Driver: tg",
        "Chat: tg:42",
        "Month (UTC): 2026-01",
        "Messages: 1",
        "",
        "[2026-12-28T23:20:00.000Z] unknown: hello",
      ].join("\n"),
    );
  });
});

describe("corpus attachment documents", () => {
  it("renders converted content and fallback notes", () => {
    const ok = buildAttachmentSection({
      row: mediaRow(),
      conversion: { text: "## Invoice\nTotal 10", error: null },
    });
    expect(ok.converted).toBe(true);
    expect(ok.text).toContain("## document — m1");
    expect(ok.text).toContain("Caption or text: [document: report.pdf]");
    expect(ok.text).toContain("Original object: media/alpha/1203_g.us/m1.pdf");
    expect(ok.text).toContain("### Converted content");
    expect(ok.text).toContain("Total 10");

    const failed = buildAttachmentSection({
      row: mediaRow({ kind: "audio", mime: null, r2Key: null }),
      conversion: null,
    });
    expect(failed.converted).toBe(false);
    expect(failed.text).toContain("Original object: -");
    expect(failed.text).toContain("_No text conversion");
    expect(failed.text).toContain("unsupported or missing content");

    const errored = buildAttachmentSection({
      row: mediaRow(),
      conversion: { text: null, error: "boom" },
    });
    expect(errored.converted).toBe(false);
    expect(errored.text).toContain("_No text conversion (boom)._");

    const unknown = buildAttachmentSection({
      row: mediaRow(),
      conversion: { text: null, error: null },
    });
    expect(unknown.text).toContain("_No text conversion (unknown error)._");

    const bare = buildAttachmentSection({
      row: mediaRow({
        kind: "audio",
        mime: null,
        fileName: null,
        r2Key: null,
        size: null,
        body: null,
      }),
      conversion: { text: "converted", error: null },
    });
    expect(bare.text).toBe(
      [
        "## audio — m1 — 2026-12-28T23:20:00.000Z",
        "MIME: unknown",
        "Filename: m1",
        "Size: unknown bytes",
        "Caption or text: -",
        "Original object: -",
        "",
        "### Converted content",
        "",
        "converted",
      ].join("\n"),
    );
  });

  it("builds one month doc combining attachment sections", () => {
    const sections = [
      buildAttachmentSection({
        row: mediaRow({ messageId: "m1" }),
        conversion: { text: "content one", error: null },
      }),
      buildAttachmentSection({
        row: mediaRow({ messageId: "m2", kind: "image" }),
        conversion: null,
      }),
    ];
    const doc = buildMediaGroupDoc({
      scope,
      group: mediaGroup([mediaRow(), mediaRow({ messageId: "m2" })]),
      sections,
    });
    expect(doc.key).toBe("corpus/alpha/wa/attachments/1203_g.us/2026-12.md");
    expect(doc.metadata).toEqual({
      tenant: "alpha",
      driver: "wa",
      chat: "1203@g.us",
      source: "attachments",
      month: "2026-12",
    });
    expect(doc.body).toBe(
      [
        "# Attachments",
        "Tenant: alpha",
        "Driver: wa",
        "Chat: Test group (1203@g.us)",
        "Month (UTC): 2026-12",
        "Attachments: 2",
        "",
        sections[0]?.text,
        "\n---\n",
        sections[1]?.text,
      ].join("\n"),
    );
  });
});
