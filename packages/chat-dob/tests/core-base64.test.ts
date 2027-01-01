import { describe, expect, it } from "bun:test";

import { decodeBase64, encodeBase64 } from "../src/core/base64.ts";

describe("base64 helpers", () => {
  it("encodes and decodes empty and small byte arrays", () => {
    expect(encodeBase64(new Uint8Array())).toBe("");
    expect(decodeBase64("")).toEqual(new Uint8Array());
    expect(encodeBase64(new Uint8Array([97, 98, 99]))).toBe("YWJj");
    expect(decodeBase64("YWJj")).toEqual(new Uint8Array([97, 98, 99]));
  });

  it("handles chunk boundaries and roundtrips larger arrays", () => {
    const exact = new Uint8Array(0x8000).fill(7);
    expect(decodeBase64(encodeBase64(exact))).toEqual(exact);
    const larger = new Uint8Array(0x8000 + 5);
    for (let i = 0; i < larger.length; i += 1) larger[i] = i % 251;
    expect(decodeBase64(encodeBase64(larger))).toEqual(larger);
  });
});
