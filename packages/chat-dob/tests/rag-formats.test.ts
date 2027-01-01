import { describe, expect, it } from "bun:test";

import {
  decodeTextAttachment,
  getConversionPlan,
  normalizeMime,
} from "../src/rag/formats.ts";

const plan = (
  overrides: Partial<{
    kind: string;
    mime: string | null;
    fileName: string | null;
    r2Key: string | null;
    size: number | null;
  }> = {},
) => {
  return getConversionPlan({
    kind: "document",
    mime: null,
    fileName: null,
    r2Key: null,
    size: 100,
    ...overrides,
  });
};

describe("attachment format planning", () => {
  it("normalizes mime types", () => {
    expect(normalizeMime("Image/PNG; charset=utf-8")).toBe("image/png");
    expect(normalizeMime(" text/plain ; charset=utf-8")).toBe("text/plain");
    expect(normalizeMime(";")).toBe("");
    expect(normalizeMime("")).toBe("");
    expect(normalizeMime(null)).toBe("");
    expect(normalizeMime(undefined)).toBe("");
  });

  it("routes plain text, markdown, json, and code to text", () => {
    expect(plan({ fileName: "README" })).toMatchObject({ mode: "skip" });
    expect(plan({ fileName: "notes.md" })).toMatchObject({
      mode: "text",
      reason: null,
      extension: "md",
    });
    expect(
      plan({ mime: "application/json", r2Key: "a/b/x.json" }),
    ).toMatchObject({
      mode: "text",
      extension: "json",
      mime: "application/json",
    });
    expect(plan({ fileName: "data.jsonl" }).mode).toBe("text");
    expect(plan({ fileName: "script.ts" }).mode).toBe("text");
    expect(plan({ mime: "text/plain; charset=utf-8" }).mode).toBe("text");
    expect(plan({ mime: "text/calendar" }).mode).toBe("text");
    expect(plan({ mime: "application/typescript" }).mode).toBe("text");
  });

  it("routes formats supported by Workers AI toMarkdown", () => {
    expect(plan({ mime: "application/pdf" }).mode).toBe("to-markdown");
    expect(plan({ fileName: "photo.PNG" })).toMatchObject({
      mode: "to-markdown",
      extension: "png",
    });
    expect(plan({ mime: "image/webp", kind: "sticker" }).mode).toBe(
      "to-markdown",
    );
    expect(plan({ fileName: "page.html" }).mode).toBe("to-markdown");
    expect(plan({ mime: "application/xml" }).mode).toBe("to-markdown");
    expect(plan({ mime: "text/csv" }).mode).toBe("to-markdown");
    expect(plan({ fileName: "deck.docx" }).mode).toBe("to-markdown");
    expect(plan({ fileName: "sheet.xlsx" }).mode).toBe("to-markdown");
    expect(plan({ fileName: "book.odt" }).mode).toBe("to-markdown");
    expect(plan({ fileName: "budget.numbers" }).mode).toBe("to-markdown");
  });

  it("routes audio and voice notes to whisper", () => {
    expect(plan({ kind: "audio" }).mode).toBe("audio");
    expect(plan({ kind: "voice" }).mode).toBe("audio");
    expect(plan({ mime: "audio/ogg; codecs=opus" }).mode).toBe("audio");
    expect(plan({ fileName: "clip.opus" }).mode).toBe("audio");
    expect(plan({ kind: "audio", size: 20 * 1024 * 1024 })).toMatchObject({
      mode: "audio",
      reason: null,
    });
    expect(plan({ kind: "audio", size: 20 * 1024 * 1024 + 1 })).toMatchObject({
      mode: "skip",
      reason: "too large (20971521 > 20971520 bytes)",
    });
  });

  it("routes rtf, pptx, and odp to native converters", () => {
    expect(plan({ fileName: "letter.rtf" }).mode).toBe("rtf");
    expect(plan({ mime: "text/rtf" }).mode).toBe("rtf");
    expect(plan({ fileName: "slides.pptx" }).mode).toBe("pptx");
    expect(
      plan({
        mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      }).mode,
    ).toBe("pptx");
    expect(plan({ fileName: "slides.odp" }).mode).toBe("odp");
    expect(
      plan({ mime: "application/vnd.oasis.opendocument.presentation" }).mode,
    ).toBe("odp");
    expect(plan({ mime: "application/rtf", size: 2 * 1024 * 1024 }).mode).toBe(
      "rtf",
    );
    expect(
      plan({ mime: "application/rtf", size: 2 * 1024 * 1024 + 1 }).mode,
    ).toBe("skip");
    expect(
      plan({ fileName: "deck.pptx", size: 10 * 1024 * 1024 + 1 }).mode,
    ).toBe("skip");
  });

  it("skips unsupported kinds, formats, and oversized conversions", () => {
    expect(plan({ kind: "video", fileName: "clip.mp4" })).toMatchObject({
      mode: "skip",
      reason: "video attachments are metadata only",
    });
    expect(plan({ kind: "poll" })).toMatchObject({
      mode: "skip",
      reason: "poll attachments are metadata only",
    });
    expect(plan({ kind: "other" }).reason).toBe(
      "other attachments are metadata only",
    );
    expect(plan({ fileName: "archive.zip" })).toMatchObject({
      mode: "skip",
      reason: "unsupported attachment format: .zip",
      extension: "zip",
    });
    expect(plan({ mime: "application/octet-stream" })).toMatchObject({
      mode: "skip",
      reason: "unsupported attachment format",
      mime: "application/octet-stream",
    });
    expect(plan({ kind: "sticker", fileName: "sticker.tgs" }).mode).toBe(
      "skip",
    );
    expect(
      plan({ mime: "application/pdf", size: 4 * 1024 * 1024 + 1 }),
    ).toMatchObject({
      mode: "skip",
      reason: "too large (4194305 > 4194304 bytes)",
    });
    expect(
      plan({ fileName: "notes.txt", size: 2 * 1024 * 1024 + 1 }).mode,
    ).toBe("skip");
    expect(plan({ mime: "application/pdf", size: null }).mode).toBe(
      "to-markdown",
    );
    expect(
      plan({ fileName: "photo.png", r2Key: "media/alpha/c/m1.png" }),
    ).toMatchObject({ mode: "to-markdown", extension: "png" });
  });
});

describe("decodeTextAttachment", () => {
  it("decodes utf-8 text and trims whitespace", () => {
    const bytes = new TextEncoder().encode("\uFEFF  hello world \n");
    expect(decodeTextAttachment({ bytes })).toBe("hello world");
    expect(decodeTextAttachment({ bytes: new Uint8Array() })).toBe("");
  });
});
