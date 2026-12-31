import { describe, expect, it } from "bun:test";

import { parseGramjsSessionString } from "../src/telegram/session-string.ts";

const createKey = (): Uint8Array => {
  return Uint8Array.from({ length: 256 }, (_, index) => index % 256);
};

const encodePrefixed = ({
  dcId,
  ip,
  port,
  key,
}: {
  dcId: number;
  ip: string;
  port: number;
  key: Uint8Array;
}): string => {
  const ipBytes = new TextEncoder().encode(ip);
  const bytes = new Uint8Array(1 + 2 + ipBytes.length + 2 + key.length);
  bytes[0] = dcId;
  bytes[1] = (ipBytes.length >> 8) & 0xff;
  bytes[2] = ipBytes.length & 0xff;
  bytes.set(ipBytes, 3);
  const portOffset = 3 + ipBytes.length;
  bytes[portOffset] = (port >> 8) & 0xff;
  bytes[portOffset + 1] = port & 0xff;
  bytes.set(key, portOffset + 2);
  return `1${Buffer.from(bytes).toString("base64")}`;
};

const encodeTelethon = ({
  dcId,
  ip,
  port,
  key,
}: {
  dcId: number;
  ip: string;
  port: number;
  key: Uint8Array;
}): string => {
  const octets = ip.split(".").map(Number);
  const bytes = new Uint8Array(1 + 4 + 2 + key.length);
  bytes[0] = dcId;
  bytes.set(octets, 1);
  bytes[5] = (port >> 8) & 0xff;
  bytes[6] = port & 0xff;
  bytes.set(key, 7);
  return `1${Buffer.from(bytes).toString("base64")}`;
};

describe("parseGramjsSessionString", () => {
  it("parses the length-prefixed GramJS format", () => {
    const key = createKey();
    const encoded = encodePrefixed({
      dcId: 5,
      ip: "149.154.171.5",
      port: 443,
      key,
    });
    const parsed = parseGramjsSessionString(`  ${encoded}\n`);
    expect(parsed.dcId).toBe(5);
    expect(parsed.ipAddress).toBe("149.154.171.5");
    expect(parsed.port).toBe(443);
    expect(Array.from(parsed.authKey)).toEqual(Array.from(key));
  });

  it("parses Telethon-style 4-byte IPv4 sessions", () => {
    const key = createKey();
    const encoded = encodeTelethon({
      dcId: 2,
      ip: "149.154.167.51",
      port: 443,
      key,
    });
    expect(encoded.length).toBe(1 + 352);
    const parsed = parseGramjsSessionString(encoded);
    expect(parsed.dcId).toBe(2);
    expect(parsed.ipAddress).toBe("149.154.167.51");
    expect(parsed.port).toBe(443);
    expect(parsed.authKey.length).toBe(256);
  });

  it("rejects malformed sessions", () => {
    expect(() => parseGramjsSessionString("")).toThrow("unsupported");
    expect(() => parseGramjsSessionString("2abc")).toThrow("unsupported");
    expect(() => parseGramjsSessionString("1not-base64!")).toThrow("base64");
    const shortKey = encodePrefixed({
      dcId: 2,
      ip: "149.154.167.51",
      port: 443,
      key: new Uint8Array(10),
    });
    expect(() => parseGramjsSessionString(shortKey)).toThrow("too short");
    const badDc = encodePrefixed({
      dcId: 9,
      ip: "149.154.167.51",
      port: 443,
      key: createKey(),
    });
    expect(() => parseGramjsSessionString(badDc)).toThrow("DC 9");
  });
});
