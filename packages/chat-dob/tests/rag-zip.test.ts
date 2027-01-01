import { describe, expect, it } from "bun:test";

import { deflateRawSync } from "node:zlib";

import {
  extractOdpMarkdown,
  extractPptxMarkdown,
  listZipEntries,
  readZipEntryText,
} from "../src/rag/zip.ts";

type IZipInput = {
  readonly name: string;
  readonly data: string | Uint8Array;
  readonly compression?: number;
  readonly extra?: string;
  readonly comment?: string;
  readonly uncompressedSizeOverride?: number;
};

const encode = (value: string) => new TextEncoder().encode(value);

const concatBytes = (chunks: readonly Uint8Array[]) => {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};

const createZip = (
  entries: readonly IZipInput[],
  options: { readonly comment?: string } = {},
) => {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encode(entry.name);
    const raw =
      typeof entry.data === "string" ? encode(entry.data) : entry.data;
    const method = entry.compression ?? 0;
    const data = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;
    const extra = entry.extra ? encode(entry.extra) : new Uint8Array();
    const comment = entry.comment ? encode(entry.comment) : new Uint8Array();
    const local = new Uint8Array(30 + name.length + extra.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(8, method, true);
    localView.setUint32(18, data.length, true);
    localView.setUint32(22, entry.uncompressedSizeOverride ?? raw.length, true);
    localView.setUint16(26, name.length, true);
    localView.setUint16(28, extra.length, true);
    local.set(name, 30);
    local.set(extra, 30 + name.length);
    localParts.push(local, data);

    const central = new Uint8Array(
      46 + name.length + extra.length + comment.length,
    );
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(10, method, true);
    centralView.setUint32(20, data.length, true);
    centralView.setUint32(
      24,
      entry.uncompressedSizeOverride ?? raw.length,
      true,
    );
    centralView.setUint16(28, name.length, true);
    centralView.setUint16(30, extra.length, true);
    centralView.setUint16(32, comment.length, true);
    centralView.setUint32(42, offset, true);
    central.set(name, 46);
    central.set(extra, 46 + name.length);
    central.set(comment, 46 + name.length + extra.length);
    centralParts.push(central);
    offset += local.length + data.length;
  }
  const centralOffset = offset;
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const zipComment = options.comment
    ? encode(options.comment)
    : new Uint8Array();
  const eocd = new Uint8Array(22 + zipComment.length);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, centralOffset, true);
  eocdView.setUint16(20, zipComment.length, true);
  eocd.set(zipComment, 22);
  return concatBytes([...localParts, ...centralParts, eocd]);
};

describe("zip reader", () => {
  it("lists and reads stored and deflated entries with extra fields", async () => {
    const bytes = createZip(
      [
        {
          name: "stored.txt",
          data: "hello",
          extra: "extra-local",
          comment: "entry-comment",
        },
        {
          name: "deflated.txt",
          data: "compressed hello",
          compression: 8,
          extra: "e2",
        },
      ],
      { comment: "zip comment with PK\x05\x06 inside" },
    );
    const entries = listZipEntries({ bytes });
    expect(entries.map((entry) => entry.name)).toEqual([
      "stored.txt",
      "deflated.txt",
    ]);
    expect(await readZipEntryText({ bytes, entry: entries[0]! })).toBe("hello");
    expect(await readZipEntryText({ bytes, entry: entries[1]! })).toBe(
      "compressed hello",
    );
  });

  it("accepts the entry limit and rejects oversized entries", async () => {
    const many = createZip(
      Array.from({ length: 1024 }, (_value, index) => ({
        name: `f${index}.txt`,
        data: "x",
      })),
    );
    expect(listZipEntries({ bytes: many })).toHaveLength(1024);
    const boundary = createZip([
      {
        name: "edge.txt",
        data: "x",
        uncompressedSizeOverride: 20 * 1024 * 1024,
      },
    ]);
    const [edge] = listZipEntries({ bytes: boundary });
    expect(await readZipEntryText({ bytes: boundary, entry: edge! })).toBe("x");
  });

  it("rejects invalid, unsupported, and oversized zips", async () => {
    expect(() => listZipEntries({ bytes: new Uint8Array(10) })).toThrow(
      "end of central directory",
    );
    const unsupported = createZip([
      { name: "a.txt", data: "x", compression: 12 },
    ]);
    const [entry] = listZipEntries({ bytes: unsupported });
    await expect(
      readZipEntryText({ bytes: unsupported, entry: entry! }),
    ).rejects.toThrow("unsupported zip compression");
    const oversized = createZip([
      {
        name: "big.txt",
        data: "x",
        uncompressedSizeOverride: 20 * 1024 * 1024 + 1,
      },
    ]);
    const [big] = listZipEntries({ bytes: oversized });
    await expect(
      readZipEntryText({ bytes: oversized, entry: big! }),
    ).rejects.toThrow("zip entry too large");
    const badHeader = createZip([{ name: "a.txt", data: "x" }]);
    badHeader[0] = 0;
    const [bad] = listZipEntries({ bytes: badHeader });
    await expect(
      readZipEntryText({ bytes: badHeader, entry: bad! }),
    ).rejects.toThrow("bad local header");
    const truncated = createZip([{ name: "a.txt", data: "abc" }]);
    const [truncatedEntry] = listZipEntries({ bytes: truncated });
    const sliced = truncated.slice(0, 36);
    await expect(
      readZipEntryText({ bytes: sliced, entry: truncatedEntry! }),
    ).rejects.toThrow("invalid zip: truncated entry");
  });

  it("bounds the actual decompressed size of deflate entries", async () => {
    const bytes = createZip([
      {
        name: "bomb.txt",
        data: "a".repeat(20 * 1024 * 1024 + 1),
        compression: 8,
        uncompressedSizeOverride: 10,
      },
    ]);
    const [entry] = listZipEntries({ bytes });
    await expect(readZipEntryText({ bytes, entry: entry! })).rejects.toThrow(
      "zip entry too large",
    );
  });

  it("rejects corrupted central directories and too many entries", () => {
    const bytes = createZip([{ name: "a.txt", data: "x" }], {
      comment: "zip-comment",
    });
    const corrupted = bytes.slice();
    const eocdOffset = bytes.length - 22 - "zip-comment".length;
    const centralOffset = new DataView(bytes.buffer).getUint32(
      eocdOffset + 16,
      true,
    );
    corrupted[centralOffset] = 0;
    expect(() => listZipEntries({ bytes: corrupted })).toThrow(
      "bad central directory entry",
    );
    const many = bytes.slice();
    many[eocdOffset + 10] = 0xff;
    many[eocdOffset + 11] = 0xff;
    expect(() => listZipEntries({ bytes: many })).toThrow("too many entries");
  });

  it("reads the 32-bit unsigned high bit in central fields", () => {
    const bytes = createZip([{ name: "a.txt", data: "x" }]);
    const eocdOffset = bytes.length - 22;
    const view = new DataView(bytes.buffer);
    const centralOffset = view.getUint32(eocdOffset + 16, true);
    const huge = new Uint8Array(bytes);
    new DataView(huge.buffer).setUint32(centralOffset + 20, 0xffffffff, true);
    const [entry] = listZipEntries({ bytes: huge });
    expect(entry?.compressedSize).toBe(0xffffffff);
  });
});

describe("pptx and odp extraction", () => {
  it("extracts ordered, entity-decoded pptx slides as Markdown", async () => {
    const bytes = createZip([
      {
        name: "ppt/slides/slide10.xml",
        data: `<p:sld><a:p><a:r><a:t>Slide &lt;ten&gt;</a:t></a:r></a:p></p:sld>`,
      },
      {
        name: "ppt/slides/slide2.xml",
        data: `<p:sld rtl="1"><a:p><a:r><a:t xml:space="preserve">  Second   slide  </a:t></a:r></a:p></p:sld>`,
      },
      {
        name: "ppt/slides/slide1.xml",
        data: `<p:sld><a:p><a:r><a:t>Hello &amp; welcome</a:t></a:r><a:br foo="1"/><a:r><a:t>&quot;q&quot; &apos;a&apos; &#65; &#x42; &amp;bogus;</a:t></a:r></a:p><a:p><a:r><a:t>   </a:t></a:r></a:p></p:sld>`,
      },
      {
        name: "ppt/slides/slideX.xml",
        data: `<p:sld><a:p><a:r><a:t>Ignored</a:t></a:r></a:p></p:sld>`,
      },
      {
        name: "notes/slide1.xml",
        data: `<p:sld><a:p><a:r><a:t>Notes slide</a:t></a:r></a:p></p:sld>`,
      },
      { name: "docProps/core.xml", data: "<core/>" },
    ]);
    const markdown = await extractPptxMarkdown({ bytes });
    expect(markdown).toBe(
      [
        "# Presentation",
        "",
        "## Slide 1",
        "",
        `Hello & welcome "q" 'a' A B &bogus;`,
        "",
        "## Slide 2",
        "",
        "Second slide",
        "",
        "## Slide 10",
        "",
        "Slide <ten>",
      ].join("\n"),
    );
  });

  it("rejects pptx files without slides", async () => {
    const bytes = createZip([{ name: "word/document.xml", data: "<w/>" }]);
    await expect(extractPptxMarkdown({ bytes })).rejects.toThrow(
      "pptx has no slides",
    );
  });

  it("extracts odp headings and paragraphs exactly", async () => {
    const content = [
      "<office:document-content><office:body><office:presentation>",
      `<text:h text:outline-level="2">Agenda &amp; notes</text:h>`,
      "<text:p>Item <text:s/>one<text:tab/>two</text:p>",
      "<text:p><text:span>Nested</text:span> &amp; more<text:line-break/>next</text:p>",
      "<text:p>   </text:p>",
      `<text:h text:outline-level="7">Deep</text:h>`,
      "<text:h>Plain heading</text:h>",
      "</office:presentation></office:body></office:document-content>",
    ].join("");
    const bytes = createZip([{ name: "content.xml", data: content }]);
    expect(await extractOdpMarkdown({ bytes })).toBe(
      [
        "## Agenda & notes",
        "Item  one two",
        "Nested & more\nnext",
        "###### Deep",
        "# Plain heading",
      ].join("\n\n"),
    );
  });

  it("accepts empty odp bodies and rejects missing content.xml", async () => {
    const empty = createZip([
      {
        name: "content.xml",
        data: "<office:document-content><text:p>  </text:p></office:document-content>",
      },
    ]);
    expect(await extractOdpMarkdown({ bytes: empty })).toBe("");
    const bytes = createZip([{ name: "mimetype", data: "text/plain" }]);
    await expect(extractOdpMarkdown({ bytes })).rejects.toThrow(
      "odp has no content.xml",
    );
  });
});
