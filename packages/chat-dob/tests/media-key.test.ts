import { describe, expect, it } from "bun:test";

import { getMediaObjectKey } from "../src/core/media-key.ts";

const createJob = (overrides = {}) => ({
  chat: "1203@g.us",
  messageId: "ABC",
  kind: "image" as const,
  mediaKey: "AQID",
  directPath: "/v/t",
  url: null,
  mime: null,
  fileName: null,
  size: 11,
  ...overrides,
});

describe("getMediaObjectKey", () => {
  it("scopes keys under the tenant bridge id", () => {
    expect(
      getMediaObjectKey(createJob({ tenantId: "alpha", mime: "image/png" })),
    ).toBe("media/alpha/1203_g.us/ABC.png");
    expect(
      getMediaObjectKey(createJob({ tenantId: "beta", mime: "image/png" })),
    ).toBe("media/beta/1203_g.us/ABC.png");
  });

  it("falls back to the default tenant for missing or blank bridge ids", () => {
    expect(getMediaObjectKey(createJob({ mime: "image/png" }))).toBe(
      "media/default/1203_g.us/ABC.png",
    );
    expect(
      getMediaObjectKey(createJob({ tenantId: "  ", mime: "image/png" })),
    ).toBe("media/default/1203_g.us/ABC.png");
  });

  it("sanitizes tenant ids and trims surrounding whitespace", () => {
    expect(getMediaObjectKey(createJob({ tenantId: " my/tenant 1 " }))).toBe(
      "media/my_tenant_1/1203_g.us/ABC",
    );
    expect(getMediaObjectKey(createJob({ tenantId: "..", chat: "..." }))).toBe(
      "media/unknown/unknown/ABC",
    );
    expect(getMediaObjectKey(createJob({ tenantId: ".alpha" }))).toBe(
      "media/.alpha/1203_g.us/ABC",
    );
    expect(getMediaObjectKey(createJob({ tenantId: "alpha." }))).toBe(
      "media/alpha./1203_g.us/ABC",
    );
  });

  it("derives extensions from file names before mime types", () => {
    expect(
      getMediaObjectKey(
        createJob({ fileName: "Report.FINAL.PDF", mime: "image/png" }),
      ),
    ).toBe("media/default/1203_g.us/ABC.pdf");
    expect(
      getMediaObjectKey(createJob({ fileName: "clip.b c", mime: null })),
    ).toBe("media/default/1203_g.us/ABC.b_c");
    expect(
      getMediaObjectKey(createJob({ fileName: ".hidden", mime: "image/png" })),
    ).toBe("media/default/1203_g.us/ABC.png");
    expect(
      getMediaObjectKey(createJob({ fileName: "notes", mime: "text/plain" })),
    ).toBe("media/default/1203_g.us/ABC.txt");
    expect(
      getMediaObjectKey(createJob({ fileName: "file.", mime: "image/png" })),
    ).toBe("media/default/1203_g.us/ABC.png");
    expect(getMediaObjectKey(createJob({ fileName: "file." }))).toBe(
      "media/default/1203_g.us/ABC",
    );
  });

  it("maps known mime types to extensions", () => {
    const cases = [
      ["image/jpeg", "jpg"],
      ["image/png", "png"],
      ["image/webp", "webp"],
      ["video/mp4", "mp4"],
      ["audio/ogg", "ogg"],
      ["audio/mpeg", "mp3"],
      ["application/pdf", "pdf"],
      ["text/plain", "txt"],
    ];
    for (const [mime, ext] of cases) {
      expect(getMediaObjectKey(createJob({ mime }))).toBe(
        `media/default/1203_g.us/ABC.${ext}`,
      );
    }
  });

  it("falls back to mime extensions and omits unknown ones", () => {
    expect(getMediaObjectKey(createJob({ mime: "IMAGE/JPEG" }))).toBe(
      "media/default/1203_g.us/ABC.jpg",
    );
    expect(getMediaObjectKey(createJob({ mime: "application/zip" }))).toBe(
      "media/default/1203_g.us/ABC",
    );
    expect(getMediaObjectKey(createJob({ mime: null }))).toBe(
      "media/default/1203_g.us/ABC",
    );
  });

  it("fills empty segments and caps segment length", () => {
    expect(
      getMediaObjectKey(createJob({ chat: "", messageId: "", tenantId: "" })),
    ).toBe("media/default/unknown/unknown");
    expect(
      getMediaObjectKey(
        createJob({
          tenantId: "t".repeat(150),
          chat: "a".repeat(150),
          messageId: "b".repeat(150),
        }),
      ),
    ).toBe(`media/${"t".repeat(100)}/${"a".repeat(100)}/${"b".repeat(100)}`);
  });

  it("rejects cross-tenant key collisions for the same chat and message", () => {
    const alpha = getMediaObjectKey(createJob({ tenantId: "alpha" }));
    const beta = getMediaObjectKey(createJob({ tenantId: "beta" }));
    expect(alpha).not.toBe(beta);
    expect(alpha.startsWith("media/alpha/")).toBe(true);
    expect(beta.startsWith("media/beta/")).toBe(true);
  });
});
