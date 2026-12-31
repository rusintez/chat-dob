import { describe, expect, it } from "bun:test";

import { createTgQrSvg } from "../src/telegram/qr.ts";

describe("telegram qr", () => {
  it("renders an svg for a login url", () => {
    const svg = createTgQrSvg("tg://login?token=abc");
    expect(svg).toContain("<svg");
    expect(svg).toContain("</svg>");
  });
});
