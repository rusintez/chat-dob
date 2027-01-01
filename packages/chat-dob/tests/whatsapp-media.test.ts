import { describe, expect, it } from "bun:test";

import { createCipheriv, createHmac, hkdfSync } from "node:crypto";

import { proto, type WAMessage } from "baileys";

import {
  MediaExpiredError,
  extractMedia,
  getMediaObjectKey,
  createMediaWorkflowId,
  openMediaStream,
  resolveMediaUrl,
} from "../src/whatsapp/media.ts";

const createMediaMessage = (
  mediaKey: Uint8Array | null = new Uint8Array([1, 2, 3]),
): WAMessage => {
  return {
    key: {
      id: "m1",
      remoteJid: "123:4@s.whatsapp.net",
      fromMe: false,
    },
    message: {
      imageMessage: {
        mediaKey,
        directPath: "/v/t62/abc",
        url: "https://mmg.whatsapp.net/v/t62/abc",
        mimetype: "image/jpeg",
        fileLength: 123,
      },
    },
    messageTimestamp: 1_700_000_000,
  };
};

const stubFetch = (makeResponse: () => Response): (() => void) => {
  const original = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => makeResponse(), {
    preconnect: original.preconnect,
  });
  return () => {
    globalThis.fetch = original;
  };
};

const job = {
  chat: "123@s.whatsapp.net",
  messageId: "m1",
  kind: "image" as const,
  mediaKey: "AQID",
  directPath: "/v/t",
  url: null,
  mime: "image/jpeg",
  fileName: null,
  size: 11,
};

describe("extractMedia", () => {
  it("extracts downloadable media metadata", () => {
    expect(extractMedia(createMediaMessage())).toEqual({
      chat: "123@s.whatsapp.net",
      messageId: "m1",
      kind: "image",
      fromMe: false,
      participant: null,
      mediaKey: "AQID",
      directPath: "/v/t62/abc",
      url: "https://mmg.whatsapp.net/v/t62/abc",
      mime: "image/jpeg",
      fileName: null,
      size: 123,
      ts: 1_700_000_000,
    });
  });

  it("reads protobuf-style long sizes and url-only locations", () => {
    const message: WAMessage = {
      key: { id: "m2", remoteJid: "123@s.whatsapp.net", fromMe: false },
      message: {
        documentMessage: proto.Message.DocumentMessage.fromObject({
          mediaKey: new Uint8Array([4, 5, 6]),
          url: "https://mmg.whatsapp.net/v/t62/doc",
          mimetype: "application/pdf",
          fileName: "report.pdf",
          fileLength: 456,
        }),
      },
      messageTimestamp: 1_700_000_001,
    };
    expect(extractMedia(message)).toMatchObject({
      kind: "document",
      mediaKey: "BAUG",
      directPath: null,
      url: "https://mmg.whatsapp.net/v/t62/doc",
      fileName: "report.pdf",
      size: 456,
      ts: 1_700_000_001,
    });
  });

  it("ignores text, keyless, and location-less media", () => {
    const text = createMediaMessage();
    text.message = { conversation: "hi" };
    expect(extractMedia(text)).toBeNull();

    const keyless = createMediaMessage(null);
    expect(extractMedia(keyless)).toBeNull();

    const noLocation: WAMessage = {
      key: { id: "m3", remoteJid: "123@s.whatsapp.net", fromMe: false },
      message: { imageMessage: { mediaKey: new Uint8Array([1, 2, 3]) } },
      messageTimestamp: 1_700_000_000,
    };
    expect(extractMedia(noLocation)).toBeNull();
  });
});

describe("openMediaStream", () => {
  const mediaKey = new Uint8Array(32).fill(7);
  const info = Buffer.from("WhatsApp Image Keys");
  const derived = Buffer.from(
    hkdfSync("sha256", mediaKey, Buffer.alloc(32), info, 112),
  );
  const iv = derived.subarray(0, 16);
  const cipherKey = derived.subarray(16, 48);
  const macKey = derived.subarray(48, 80);

  const encryptBytes = (plaintext: string, corrupt = false): Uint8Array => {
    const cipher = createCipheriv("aes-256-cbc", cipherKey, iv);
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const mac = createHmac("sha256", macKey)
      .update(iv)
      .update(body)
      .digest()
      .subarray(0, 10);
    const file = Buffer.concat([body, mac]);
    if (corrupt) file[file.length - 1] ^= 0xff;
    return new Uint8Array(file);
  };

  const openJob = {
    chat: "123@s.whatsapp.net",
    messageId: "m1",
    kind: "image" as const,
    mediaKey: Buffer.from(mediaKey).toString("base64"),
    directPath: "/v/t",
    url: null,
    mime: "image/jpeg",
    fileName: null,
    size: 11,
  };

  it("streams and verifies decrypted media", async () => {
    const restore = stubFetch(
      () => new Response(encryptBytes("hello media"), { status: 200 }),
    );
    try {
      const stream = await openMediaStream(openJob);
      const text = await new Response(stream).text();
      expect(text).toBe("hello media");
    } finally {
      restore();
    }
  });

  it("rejects tampered media", async () => {
    const restore = stubFetch(
      () => new Response(encryptBytes("hello media", true), { status: 200 }),
    );
    try {
      const stream = await openMediaStream(openJob);
      await expect(new Response(stream).text()).rejects.toThrow(
        "media integrity check failed",
      );
    } finally {
      restore();
    }
  });

  it("reports expired CDN responses as MediaExpiredError", async () => {
    await Promise.all(
      [403, 404, 410].map(async (status) => {
        const restore = stubFetch(() => new Response("", { status }));
        try {
          const error = await openMediaStream(openJob).catch(
            (caught: unknown) => caught,
          );
          expect(error).toBeInstanceOf(MediaExpiredError);
          expect(error instanceof Error ? error.message : "").toBe(
            `media expired (${status})`,
          );
        } finally {
          restore();
        }
      }),
    );
  });
});

describe("media URLs and keys", () => {
  it("only accepts WhatsApp media hosts", () => {
    expect(resolveMediaUrl({ directPath: "/v/t", url: null })?.hostname).toBe(
      "mmg.whatsapp.net",
    );
    expect(
      resolveMediaUrl({
        directPath: "/v/t",
        url: "https://mmg.whatsapp.net/other",
      })?.href,
    ).toBe("https://mmg.whatsapp.net/v/t");
    expect(
      resolveMediaUrl({
        directPath: null,
        url: "https://mmg.whatsapp.net/v/t",
      })?.hostname,
    ).toBe("mmg.whatsapp.net");
    expect(
      resolveMediaUrl({
        directPath: null,
        url: "https://evil.example/v/t",
      }),
    ).toBeNull();
    expect(
      resolveMediaUrl({
        directPath: null,
        url: "https://mmg.whatsapp.net.evil.example/v/t",
      }),
    ).toBeNull();
    expect(
      resolveMediaUrl({
        directPath: null,
        url: "http://mmg.whatsapp.net/v/t",
      }),
    ).toBeNull();
    expect(
      resolveMediaUrl({
        directPath: null,
        url: "https://user:pass@mmg.whatsapp.net/v/t",
      }),
    ).toBeNull();
    expect(
      resolveMediaUrl({
        directPath: null,
        url: "https://mmg.whatsapp.net:8443/v/t",
      }),
    ).toBeNull();
    expect(
      resolveMediaUrl({
        directPath: "//evil.example/v/t",
        url: null,
      }),
    ).toBeNull();
  });

  it("builds stable keys and workflow ids", async () => {
    expect(
      getMediaObjectKey({
        ...job,
        chat: "1203@g.us",
        messageId: "ABC",
        kind: "document",
        mime: "text/plain",
        fileName: "hello.txt",
      }),
    ).toBe("media/default/1203_g.us/ABC.txt");
    expect(
      getMediaObjectKey({
        ...job,
        chat: "1203@g.us",
        messageId: "ABC",
        mime: "image/png",
        fileName: null,
      }),
    ).toBe("media/default/1203_g.us/ABC.png");
    expect(
      getMediaObjectKey({
        ...job,
        chat: "1203@g.us",
        messageId: "ABC",
        mime: "application/octet-stream",
        fileName: null,
      }),
    ).toBe("media/default/1203_g.us/ABC");
    const first = await createMediaWorkflowId({
      chat: "1203@g.us",
      messageId: "ABC",
    });
    const second = await createMediaWorkflowId({
      chat: "1203@g.us",
      messageId: "ABC",
    });
    expect(first).toBe(second);
    expect(first).toMatch(/^media-[0-9a-f]{32}$/);
  });
});
