import { describe, expect, it } from "bun:test";

import {
  buildContentDisposition,
  buildMediaHeaders,
  getFileNameFor,
  sanitizeFileName,
} from "../src/media.ts";
import { createMediaRow } from "./fake-env.ts";

describe("sanitizeFileName", () => {
  it("replaces quotes, slashes and control characters", () => {
    expect(sanitizeFileName('a"b/c\\d\ne')).toBe("a_b_c_d_e");
  });

  it("falls back to media when empty", () => {
    expect(sanitizeFileName("   ")).toBe("media");
  });
});

describe("getFileNameFor", () => {
  it("prefers the stored file name and falls back to the message id", () => {
    expect(getFileNameFor({ fileName: "photo.png", messageId: "msg-1" })).toBe(
      "photo.png",
    );
    expect(getFileNameFor({ fileName: null, messageId: "msg-1" })).toBe(
      "msg-1",
    );
  });
});

describe("buildContentDisposition", () => {
  it("uses inline or attachment", () => {
    expect(buildContentDisposition({ fileName: "a.png", inline: true })).toBe(
      'inline; filename="a.png"',
    );
    expect(buildContentDisposition({ fileName: "a.pdf", inline: false })).toBe(
      'attachment; filename="a.pdf"',
    );
  });
});

describe("buildMediaHeaders", () => {
  it("sets type, length and inline disposition for images", () => {
    const headers = buildMediaHeaders({
      row: createMediaRow(),
      size: 1234,
    });
    expect(headers.get("content-type")).toBe("image/png");
    expect(headers.get("content-length")).toBe("1234");
    expect(headers.get("content-disposition")).toBe(
      'inline; filename="photo.png"',
    );
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("cache-control")).toBe("private, no-store");
  });

  it("prefers the explicit content type and attaches documents", () => {
    const row = createMediaRow({
      kind: "document",
      mime: null,
      fileName: "report.pdf",
    });
    const headers = buildMediaHeaders({
      row,
      size: 10,
      contentType: "application/pdf",
    });
    expect(headers.get("content-type")).toBe("application/pdf");
    expect(headers.get("content-disposition")).toBe(
      'attachment; filename="report.pdf"',
    );
  });

  it("falls back to octet-stream and message id", () => {
    const row = createMediaRow({
      kind: "document",
      mime: null,
      fileName: null,
      messageId: "msg-9",
    });
    const headers = buildMediaHeaders({ row, size: 1 });
    expect(headers.get("content-type")).toBe("application/octet-stream");
    expect(headers.get("content-disposition")).toBe(
      'attachment; filename="msg-9"',
    );
  });
});
