import { describe, expect, it } from "bun:test";

import { createCipheriv, createHmac, hkdfSync } from "node:crypto";

import { proto, type WAMessage, type WAMessageContent } from "baileys";

import type { IBridgeMediaJob } from "../src/core/types.ts";
import { createSqliteAuthState } from "../src/whatsapp/auth-state.ts";
import {
  MediaExpiredError,
  createMediaWorkflowId,
  extractMedia,
  getMediaObjectKey,
  openMediaStream,
  resolveMediaUrl,
} from "../src/whatsapp/media.ts";
import {
  describeMessage,
  mapMessageRow,
  mapMessageRows,
} from "../src/whatsapp/message-format.ts";
import { createFakeSql } from "./fake-sql.ts";

const MEDIA_KEY = new Uint8Array(32).fill(7);

const TEST_INFO: Record<string, string> = {
  image: "WhatsApp Image Keys",
  sticker: "WhatsApp Image Keys",
  video: "WhatsApp Video Keys",
  audio: "WhatsApp Audio Keys",
  document: "WhatsApp Document Keys",
};

type IMediaKeys = {
  readonly iv: Buffer;
  readonly cipherKey: Buffer;
  readonly macKey: Buffer;
};

type IFetchHandler = (
  url: URL,
  init?: RequestInit,
) => Response | Promise<Response>;

type IFetchStub = {
  readonly calls: string[];
  readonly restore: () => void;
};

const deriveTestKeys = (kind: string): IMediaKeys => {
  const derived = Buffer.from(
    hkdfSync(
      "sha256",
      MEDIA_KEY,
      Buffer.alloc(32),
      Buffer.from(TEST_INFO[kind] ?? ""),
      112,
    ),
  );
  return {
    iv: derived.subarray(0, 16),
    cipherKey: derived.subarray(16, 48),
    macKey: derived.subarray(48, 80),
  };
};

const encryptMedia = ({
  keys,
  plaintext,
  corrupt = false,
}: {
  keys: IMediaKeys;
  plaintext: string;
  corrupt?: boolean;
}): Uint8Array => {
  const cipher = createCipheriv("aes-256-cbc", keys.cipherKey, keys.iv);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const mac = createHmac("sha256", keys.macKey)
    .update(keys.iv)
    .update(body)
    .digest()
    .subarray(0, 10);
  const file = Buffer.concat([body, mac]);
  if (corrupt) file[file.length - 1] ^= 0xff;
  return new Uint8Array(file);
};

const stubFetch = (handler: IFetchHandler): IFetchStub => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      calls.push(url.href);
      return handler(url, init);
    },
    { preconnect: original.preconnect },
  );
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
};

const createMessage = ({
  content,
  key = {},
  messageTimestamp = 1_700_000_000,
  participant = null,
}: {
  content: WAMessageContent | null | undefined;
  key?: Partial<WAMessage["key"]>;
  messageTimestamp?: number | null;
  participant?: string | null;
}) => {
  return {
    key: {
      id: "m1",
      remoteJid: "123:4@s.whatsapp.net",
      fromMe: false,
      ...key,
    },
    message: content ?? null,
    messageTimestamp,
    participant,
  };
};

const createJob = (
  overrides: Partial<IBridgeMediaJob> = {},
): IBridgeMediaJob => {
  return {
    chat: "123@s.whatsapp.net",
    messageId: "m1",
    kind: "image",
    mediaKey: Buffer.from(MEDIA_KEY).toString("base64"),
    directPath: "/v/t",
    url: null,
    mime: "image/jpeg",
    fileName: null,
    size: 11,
    ...overrides,
  };
};

const createChunkedStream = (bytes: Uint8Array, split: number) => {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.subarray(0, split));
      controller.enqueue(bytes.subarray(split));
      controller.close();
    },
  });
};

const captureStreamError = async (
  options: {
    handler?: IFetchHandler;
    job?: IBridgeMediaJob;
  } = {},
) => {
  const job = options.job ?? createJob();
  const stub = options.handler ? stubFetch(options.handler) : null;
  try {
    const stream = await openMediaStream(job);
    await new Response(stream).text();
    return null;
  } catch (error) {
    return error;
  } finally {
    stub?.restore();
  }
};

describe("extractMedia coverage", () => {
  it("extracts every supported media kind with empty defaults", () => {
    const key = new Uint8Array([1, 2, 3]);
    const cases: readonly {
      readonly content: WAMessageContent;
      readonly kind: string;
    }[] = [
      {
        content: { imageMessage: { mediaKey: key, directPath: "/i" } },
        kind: "image",
      },
      {
        content: { videoMessage: { mediaKey: key, directPath: "/v" } },
        kind: "video",
      },
      {
        content: { audioMessage: { mediaKey: key, directPath: "/a" } },
        kind: "audio",
      },
      {
        content: { stickerMessage: { mediaKey: key, directPath: "/s" } },
        kind: "sticker",
      },
      {
        content: { documentMessage: { mediaKey: key, directPath: "/d" } },
        kind: "document",
      },
    ];
    for (const item of cases) {
      const draft = extractMedia(createMessage({ content: item.content }));
      expect(draft).toMatchObject({
        kind: item.kind,
        chat: "123@s.whatsapp.net",
        messageId: "m1",
        mime: null,
        fileName: null,
        size: null,
      });
    }
  });

  it("keeps participant, timestamp, and media metadata", () => {
    const key = new Uint8Array([4, 5, 6]);
    const withKeyParticipant = extractMedia(
      createMessage({
        content: {
          documentMessage: {
            mediaKey: key,
            directPath: "/doc",
            mimetype: "application/pdf",
            fileName: "report.pdf",
            fileLength: 456,
          },
        },
        key: { participant: "456:2@s.whatsapp.net", fromMe: true },
      }),
    );
    expect(withKeyParticipant).toEqual({
      chat: "123@s.whatsapp.net",
      messageId: "m1",
      fromMe: true,
      participant: "456@s.whatsapp.net",
      kind: "document",
      mediaKey: "BAUG",
      directPath: "/doc",
      url: null,
      mime: "application/pdf",
      fileName: "report.pdf",
      size: 456,
      ts: 1_700_000_000,
    });

    const withTopParticipant = extractMedia(
      createMessage({
        content: {
          imageMessage: {
            mediaKey: key,
            url: "https://mmg.whatsapp.net/img",
          },
        },
        participant: "789:3@s.whatsapp.net",
      }),
    );
    expect(withTopParticipant).toMatchObject({
      participant: "789@s.whatsapp.net",
      directPath: null,
      url: "https://mmg.whatsapp.net/img",
    });

    const longSize = extractMedia(
      createMessage({
        content: {
          imageMessage: proto.Message.ImageMessage.fromObject({
            mediaKey: key,
            directPath: "/long",
            fileLength: 99,
          }),
        },
      }),
    );
    expect(longSize?.size).toBe(99);

    const before = Math.floor(Date.now() / 1000);
    const noTimestamp = extractMedia(
      createMessage({
        content: { imageMessage: { mediaKey: key, directPath: "/now" } },
        messageTimestamp: null,
      }),
    );
    const after = Math.floor(Date.now() / 1000);
    expect(noTimestamp?.ts).toBeGreaterThanOrEqual(before);
    expect(noTimestamp?.ts).toBeLessThanOrEqual(after);
  });

  it("returns null for missing identity, content, or location", () => {
    const key = new Uint8Array([1, 2, 3]);
    const image = { mediaKey: key, directPath: "/i" };
    expect(
      extractMedia(
        createMessage({ content: { imageMessage: image }, key: { id: null } }),
      ),
    ).toBeNull();
    expect(
      extractMedia(
        createMessage({
          content: { imageMessage: image },
          key: { remoteJid: null },
        }),
      ),
    ).toBeNull();
    expect(extractMedia(createMessage({ content: null }))).toBeNull();
    expect(
      extractMedia(createMessage({ content: { viewOnceMessage: {} } })),
    ).toBeNull();
    expect(
      extractMedia(createMessage({ content: { conversation: "hi" } })),
    ).toBeNull();
    expect(
      extractMedia(
        createMessage({
          content: {
            imageMessage: {
              mediaKey: new Uint8Array(0),
              directPath: "/empty",
            },
          },
        }),
      ),
    ).toBeNull();
    expect(
      extractMedia(
        createMessage({ content: { imageMessage: { mediaKey: key } } }),
      ),
    ).toBeNull();
    expect(
      extractMedia(
        createMessage({ content: { imageMessage: { mediaKey: key } } }),
      ),
    ).toBeNull();
  });
});

describe("media keys and URLs", () => {
  it("builds object keys from filenames, mime types, and sanitized parts", () => {
    expect(
      getMediaObjectKey(
        createJob({
          chat: "1203@g.us",
          messageId: "ABC",
          fileName: "Report.FINAL.PDF",
          mime: "image/png",
        }),
      ),
    ).toBe("media/default/1203_g.us/ABC.pdf");
    expect(
      getMediaObjectKey(
        createJob({
          chat: "1203@g.us",
          messageId: "ABC",
          fileName: "notes",
          mime: "application/pdf",
        }),
      ),
    ).toBe("media/default/1203_g.us/ABC.pdf");
    expect(
      getMediaObjectKey(
        createJob({
          chat: "1203@g.us",
          messageId: "ABC",
          fileName: ".hidden",
          mime: "image/png",
        }),
      ),
    ).toBe("media/default/1203_g.us/ABC.png");
    expect(
      getMediaObjectKey(
        createJob({
          chat: "1203@g.us",
          messageId: "ABC",
          fileName: null,
          mime: "IMAGE/JPEG",
        }),
      ),
    ).toBe("media/default/1203_g.us/ABC.jpg");
    expect(
      getMediaObjectKey(
        createJob({
          chat: "1203@g.us",
          messageId: "ABC",
          fileName: null,
          mime: null,
        }),
      ),
    ).toBe("media/default/1203_g.us/ABC");
    expect(
      getMediaObjectKey(
        createJob({
          chat: "1203@g.us",
          messageId: "ABC",
          fileName: "clip.b c",
          mime: null,
        }),
      ),
    ).toBe("media/default/1203_g.us/ABC.b_c");
    expect(
      getMediaObjectKey(
        createJob({
          chat: "",
          messageId: "",
          fileName: null,
          mime: null,
        }),
      ),
    ).toBe("media/default/unknown/unknown");
    expect(
      getMediaObjectKey(
        createJob({
          chat: "a".repeat(150),
          messageId: "b".repeat(150),
          fileName: null,
          mime: null,
        }),
      ),
    ).toBe(`media/default/${"a".repeat(100)}/${"b".repeat(100)}`);
  });

  it("creates stable tenant-scoped workflow ids", async () => {
    const first = await createMediaWorkflowId({
      tenantId: "alpha",
      chat: "1203@g.us",
      messageId: "ABC",
    });
    const second = await createMediaWorkflowId({
      tenantId: " alpha ",
      chat: "1203@g.us",
      messageId: "ABC",
    });
    const defaulted = await createMediaWorkflowId({
      chat: "1203@g.us",
      messageId: "ABC",
    });
    const explicitDefault = await createMediaWorkflowId({
      tenantId: "default",
      chat: "1203@g.us",
      messageId: "ABC",
    });
    const otherTenant = await createMediaWorkflowId({
      tenantId: "beta",
      chat: "1203@g.us",
      messageId: "ABC",
    });
    const other = await createMediaWorkflowId({
      tenantId: "alpha",
      chat: "1203@g.us",
      messageId: "XYZ",
    });
    expect(first).toBe(second);
    expect(defaulted).toBe(explicitDefault);
    expect(first).not.toBe(otherTenant);
    expect(first).not.toBe(other);
    expect(defaulted).not.toBe(otherTenant);
    expect(first).toMatch(/^media-[0-9a-f]{32}$/);
  });

  it("resolves only trusted media URLs", () => {
    expect(resolveMediaUrl({ directPath: "/v/t", url: null })?.href).toBe(
      "https://mmg.whatsapp.net/v/t",
    );
    expect(
      resolveMediaUrl({
        directPath: "/v/t",
        url: "https://mmg.whatsapp.net/other",
      })?.href,
    ).toBe("https://mmg.whatsapp.net/v/t");
    expect(
      resolveMediaUrl({ directPath: null, url: "https://whatsapp.net/v/t" })
        ?.hostname,
    ).toBe("whatsapp.net");
    expect(
      resolveMediaUrl({
        directPath: null,
        url: "https://cdn.whatsapp.net/v/t",
      })?.hostname,
    ).toBe("cdn.whatsapp.net");
    expect(resolveMediaUrl({ directPath: null, url: "not a url" })).toBeNull();
    expect(resolveMediaUrl({ directPath: null, url: "" })).toBeNull();
    expect(
      resolveMediaUrl({ directPath: "v/t", url: "https://mmg.whatsapp.net/x" })
        ?.href,
    ).toBe("https://mmg.whatsapp.net/x");
    expect(resolveMediaUrl({ directPath: "v/t", url: null })).toBeNull();
    expect(
      resolveMediaUrl({ directPath: "//evil.example/v", url: null }),
    ).toBeNull();
    expect(
      resolveMediaUrl({ directPath: null, url: "http://mmg.whatsapp.net/v" }),
    ).toBeNull();
    expect(
      resolveMediaUrl({
        directPath: null,
        url: "https://mmg.whatsapp.net:8443/v",
      }),
    ).toBeNull();
    expect(
      resolveMediaUrl({
        directPath: null,
        url: "https://mmg.whatsapp.net.evil.example/v",
      }),
    ).toBeNull();
    expect(
      resolveMediaUrl({
        directPath: null,
        url: "https://user:pass@mmg.whatsapp.net/v",
      }),
    ).toBeNull();
  });
});

describe("openMediaStream coverage", () => {
  it("streams decrypted media across split chunks", async () => {
    const keys = deriveTestKeys("image");
    const file = encryptMedia({ keys, plaintext: "hello split media" });
    const stub = stubFetch(
      () =>
        new Response(createChunkedStream(file, 5), {
          status: 200,
        }),
    );
    try {
      const stream = await openMediaStream(createJob());
      expect(await new Response(stream).text()).toBe("hello split media");
      expect(stub.calls).toEqual(["https://mmg.whatsapp.net/v/t"]);
    } finally {
      stub.restore();
    }
  });

  it("streams a single full cipher block", async () => {
    const keys = deriveTestKeys("image");
    const file = encryptMedia({ keys, plaintext: "0123456789abcdef" });
    const stub = stubFetch(() => new Response(file, { status: 200 }));
    try {
      const stream = await openMediaStream(createJob());
      expect(await new Response(stream).text()).toBe("0123456789abcdef");
    } finally {
      stub.restore();
    }
  });

  it("rejects tampered and truncated media", async () => {
    const keys = deriveTestKeys("image");
    const corrupt = encryptMedia({
      keys,
      plaintext: "hello media",
      corrupt: true,
    });
    const tampered = await captureStreamError({
      handler: () => new Response(corrupt, { status: 200 }),
    });
    expect(tampered instanceof Error ? tampered.message : "").toBe(
      "media integrity check failed",
    );

    const truncated = await captureStreamError({
      handler: () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    });
    expect(truncated instanceof Error ? truncated.message : "").toBe(
      "media file too short",
    );
  });

  it("follows trusted redirects", async () => {
    let count = 0;
    const keys = deriveTestKeys("image");
    const file = encryptMedia({ keys, plaintext: "redirected media" });
    const stub = stubFetch(() => {
      count += 1;
      if (count === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: "/v2/next" },
        });
      }
      return new Response(file, { status: 200 });
    });
    try {
      const stream = await openMediaStream(createJob());
      expect(await new Response(stream).text()).toBe("redirected media");
      expect(stub.calls).toEqual([
        "https://mmg.whatsapp.net/v/t",
        "https://mmg.whatsapp.net/v2/next",
      ]);
    } finally {
      stub.restore();
    }
  });

  it("rejects redirects that leave WhatsApp hosts", async () => {
    const stub = stubFetch(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://evil.example/v" },
        }),
    );
    try {
      const error = await openMediaStream(createJob()).catch(
        (caught: unknown) => caught,
      );
      expect(error instanceof Error ? error.message : "").toBe(
        "media redirect left WhatsApp hosts",
      );
      expect(stub.calls.length).toBe(1);
    } finally {
      stub.restore();
    }
  });

  it("rejects too many redirects", async () => {
    const stub = stubFetch(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "/loop" },
        }),
    );
    try {
      const error = await openMediaStream(createJob()).catch(
        (caught: unknown) => caught,
      );
      expect(error instanceof Error ? error.message : "").toBe(
        "too many media redirects",
      );
      expect(stub.calls.length).toBe(4);
    } finally {
      stub.restore();
    }
  });

  it("reports expired CDN responses", async () => {
    await Promise.all(
      [403, 404, 410].map(async (status) => {
        const error = await captureStreamError({
          handler: () => new Response("", { status }),
        });
        expect(error).toBeInstanceOf(MediaExpiredError);
        expect(error instanceof Error ? error.message : "").toBe(
          `media expired (${status})`,
        );
      }),
    );
  });

  it("reports download failures and missing bodies", async () => {
    const failed = await captureStreamError({
      handler: () => new Response("", { status: 500 }),
    });
    expect(failed instanceof Error ? failed.message : "").toBe(
      "media download failed (500)",
    );

    const noLocation = await captureStreamError({
      handler: () => new Response("", { status: 302 }),
    });
    expect(noLocation instanceof Error ? noLocation.message : "").toBe(
      "media download failed (302)",
    );

    const noBody = await captureStreamError({
      handler: () => new Response(null, { status: 200 }),
    });
    expect(noBody instanceof Error ? noBody.message : "").toBe(
      "media response has no body",
    );
  });

  it("rejects declared sizes above the limit", async () => {
    const error = await captureStreamError({
      handler: () =>
        new Response("x", {
          status: 200,
          headers: { "content-length": "2147483659" },
        }),
    });
    expect(error instanceof Error ? error.message : "").toBe(
      "media too large (2147483659 bytes)",
    );
  });

  it("rejects jobs without a trusted URL", async () => {
    await expect(
      openMediaStream(createJob({ directPath: null, url: null })),
    ).rejects.toThrow("no trusted media URL");
  });

  it("rejects unsupported media kinds", async () => {
    const error = await captureStreamError({
      job: createJob({ kind: "bogus" }),
      handler: () => new Response("x", { status: 200 }),
    });
    expect(error instanceof Error ? error.message : "").toBe(
      "unsupported media kind: bogus",
    );
  });
});

describe("describeMessage coverage", () => {
  it("summarizes text messages and wrappers", () => {
    expect(
      describeMessage(createMessage({ content: { conversation: "hi" } })),
    ).toEqual({ kind: "text", body: "hi" });
    expect(
      describeMessage(createMessage({ content: { conversation: "" } })),
    ).toEqual({ kind: "text", body: "" });
    expect(
      describeMessage(
        createMessage({ content: { extendedTextMessage: { text: "long" } } }),
      ),
    ).toEqual({ kind: "text", body: "long" });
    expect(
      describeMessage(createMessage({ content: { extendedTextMessage: {} } })),
    ).toEqual({ kind: "text", body: "" });
    expect(
      describeMessage(
        createMessage({
          content: {
            ephemeralMessage: { message: { conversation: "wrapped" } },
          },
        }),
      ),
    ).toEqual({ kind: "text", body: "wrapped" });
  });

  it("summarizes media with and without captions", () => {
    expect(
      describeMessage(
        createMessage({ content: { imageMessage: { caption: "pic" } } }),
      ),
    ).toEqual({ kind: "image", body: "[image] pic" });
    expect(
      describeMessage(createMessage({ content: { imageMessage: {} } })),
    ).toEqual({ kind: "image", body: "[image]" });
    expect(
      describeMessage(
        createMessage({ content: { imageMessage: { caption: "" } } }),
      ),
    ).toEqual({ kind: "image", body: "[image]" });
    expect(
      describeMessage(
        createMessage({ content: { imageMessage: { caption: null } } }),
      ),
    ).toEqual({ kind: "image", body: "[image]" });
    expect(
      describeMessage(
        createMessage({ content: { videoMessage: { caption: "clip" } } }),
      ),
    ).toEqual({ kind: "video", body: "[video] clip" });
    expect(
      describeMessage(createMessage({ content: { videoMessage: {} } })),
    ).toEqual({ kind: "video", body: "[video]" });
    expect(
      describeMessage(createMessage({ content: { stickerMessage: {} } })),
    ).toEqual({ kind: "sticker", body: "[sticker]" });
  });

  it("summarizes audio messages with voice notes", () => {
    expect(
      describeMessage(
        createMessage({
          content: { audioMessage: { ptt: true, seconds: 12 } },
        }),
      ),
    ).toEqual({ kind: "audio", body: "[voice note 12s]" });
    expect(
      describeMessage(
        createMessage({ content: { audioMessage: { ptt: true } } }),
      ),
    ).toEqual({ kind: "audio", body: "[voice note]" });
    expect(
      describeMessage(
        createMessage({ content: { audioMessage: { seconds: 5 } } }),
      ),
    ).toEqual({ kind: "audio", body: "[audio 5s]" });
    expect(
      describeMessage(createMessage({ content: { audioMessage: {} } })),
    ).toEqual({ kind: "audio", body: "[audio]" });
  });

  it("summarizes documents, contacts, and locations", () => {
    expect(
      describeMessage(
        createMessage({
          content: {
            documentMessage: { fileName: "report.pdf", caption: "q3" },
          },
        }),
      ),
    ).toEqual({ kind: "document", body: "[document: report.pdf] q3" });
    expect(
      describeMessage(createMessage({ content: { documentMessage: {} } })),
    ).toEqual({ kind: "document", body: "[document: file]" });
    expect(
      describeMessage(
        createMessage({
          content: { documentMessage: { fileName: "a.pdf", caption: "" } },
        }),
      ),
    ).toEqual({ kind: "document", body: "[document: a.pdf]" });
    expect(
      describeMessage(createMessage({ content: { locationMessage: {} } })),
    ).toEqual({ kind: "location", body: "[location]" });
    expect(
      describeMessage(createMessage({ content: { liveLocationMessage: {} } })),
    ).toEqual({ kind: "location", body: "[live location]" });
    expect(
      describeMessage(
        createMessage({ content: { contactMessage: { displayName: "Ada" } } }),
      ),
    ).toEqual({ kind: "contact", body: "[contact: Ada]" });
    expect(
      describeMessage(createMessage({ content: { contactMessage: {} } })),
    ).toEqual({ kind: "contact", body: "[contact: ]" });
  });

  it("returns null for empty or unsupported content", () => {
    expect(describeMessage(createMessage({ content: undefined }))).toBeNull();
    expect(describeMessage(createMessage({ content: {} }))).toBeNull();
    expect(
      describeMessage(createMessage({ content: { viewOnceMessage: {} } })),
    ).toBeNull();
    expect(
      describeMessage(
        createMessage({ content: { protocolMessage: { type: 0 } } }),
      ),
    ).toBeNull();
  });
});

describe("mapMessageRow coverage", () => {
  it("normalizes chats, senders, and timestamps", () => {
    expect(
      mapMessageRow(createMessage({ content: { conversation: "hello" } })),
    ).toEqual({
      id: "m1",
      chat: "123@s.whatsapp.net",
      ts: 1_700_000_000,
      fromMe: false,
      sender: "123@s.whatsapp.net",
      kind: "text",
      body: "hello",
    });
    expect(
      mapMessageRow(
        createMessage({
          content: { conversation: "hey" },
          key: {
            remoteJid: "group@g.us",
            participant: "456:2@s.whatsapp.net",
          },
        }),
      )?.sender,
    ).toBe("456@s.whatsapp.net");
    expect(
      mapMessageRow(
        createMessage({
          content: { conversation: "hey" },
          key: { remoteJid: "group@g.us", participant: null },
          participant: "789:3@s.whatsapp.net",
        }),
      )?.sender,
    ).toBe("789@s.whatsapp.net");
    expect(
      mapMessageRow(
        createMessage({
          content: { conversation: "hey" },
          key: { remoteJid: "group@g.us" },
        }),
      )?.sender,
    ).toBeNull();
    expect(
      mapMessageRow(
        createMessage({
          content: { conversation: "yo" },
          key: { fromMe: true, remoteJid: "group@g.us" },
        }),
      )?.sender,
    ).toBe("me");
    expect(
      mapMessageRow(
        createMessage({
          content: { conversation: "old" },
          messageTimestamp: null,
        }),
      )?.ts,
    ).toBe(0);
  });

  it("drops rows without an id, chat, or supported body", () => {
    expect(
      mapMessageRow(
        createMessage({ content: { conversation: "x" }, key: { id: null } }),
      ),
    ).toBeNull();
    expect(
      mapMessageRow(
        createMessage({
          content: { conversation: "x" },
          key: { remoteJid: null },
        }),
      ),
    ).toBeNull();
    expect(mapMessageRow(createMessage({ content: null }))).toBeNull();
    expect(
      mapMessageRow(
        createMessage({ content: { protocolMessage: { type: 0 } } }),
      ),
    ).toBeNull();
  });

  it("maps arrays and skips unsupported entries", () => {
    expect(mapMessageRows([])).toEqual([]);
    const rows = mapMessageRows([
      createMessage({ content: { conversation: "a" } }),
      createMessage({ content: undefined }),
      createMessage({ content: { conversation: "b" }, key: { id: "m2" } }),
    ]);
    expect(rows.map((row) => row.id)).toEqual(["m1", "m2"]);
  });
});

describe("createSqliteAuthState coverage", () => {
  it("tracks pairing across me, account, and pairing code", () => {
    const fresh = createSqliteAuthState(createFakeSql());
    expect(fresh.isPaired()).toBe(false);

    fresh.state.creds.me = { id: "123@s.whatsapp.net" };
    expect(fresh.isPaired()).toBe(true);

    const pending = createSqliteAuthState(createFakeSql());
    pending.state.creds.me = { id: "123@s.whatsapp.net" };
    pending.state.creds.pairingCode = "ABCD-1234";
    expect(pending.isPaired()).toBe(false);

    const account = createSqliteAuthState(createFakeSql());
    account.state.creds.me = { id: "123@s.whatsapp.net" };
    account.state.creds.pairingCode = "ABCD-1234";
    account.state.creds.account = {};
    expect(account.isPaired()).toBe(true);
  });

  it("saves and reloads credentials", async () => {
    const sql = createFakeSql();
    const auth = createSqliteAuthState(sql);
    auth.state.creds.me = { id: "123@s.whatsapp.net" };
    await auth.saveCreds();

    const reloaded = createSqliteAuthState(sql);
    expect(reloaded.isPaired()).toBe(true);
    expect(reloaded.state.creds.me?.id).toBe("123@s.whatsapp.net");
  });

  it("round-trips signal keys and app-state keys", async () => {
    const auth = createSqliteAuthState(createFakeSql());
    await auth.state.keys.set({});
    await auth.state.keys.set({
      "lid-mapping": { lid: "123@s.whatsapp.net", gone: null },
      session: { "123:1": new Uint8Array([1, 2, 3]), "123:2": null },
      "app-state-sync-key": {
        key1: {
          keyData: new Uint8Array([4, 5, 6]),
          fingerprint: { rawId: 9 },
        },
      },
    });

    const mappings = await auth.state.keys.get("lid-mapping", [
      "lid",
      "gone",
      "absent",
    ]);
    expect(mappings["lid"]).toBe("123@s.whatsapp.net");
    expect(mappings["gone"]).toBeUndefined();
    expect(mappings["absent"]).toBeUndefined();
    expect(Object.keys(mappings)).toEqual(["lid"]);

    const sessions = await auth.state.keys.get("session", ["123:1"]);
    expect(Buffer.from(sessions["123:1"] ?? [])).toEqual(
      Buffer.from([1, 2, 3]),
    );

    const appKeys = await auth.state.keys.get("app-state-sync-key", ["key1"]);
    expect(appKeys["key1"]?.keyData).toEqual(new Uint8Array([4, 5, 6]));
    expect(appKeys["key1"]?.fingerprint?.rawId).toBe(9);

    await auth.state.keys.set({ session: { "123:1": null } });
    const removed = await auth.state.keys.get("session", ["123:1"]);
    expect(Object.keys(removed)).toEqual([]);
  });

  it("clears stored credentials and keys", async () => {
    const sql = createFakeSql();
    const auth = createSqliteAuthState(sql);
    await auth.state.keys.set({
      "lid-mapping": { lid: "123@s.whatsapp.net" },
    });
    auth.state.creds.me = { id: "123@s.whatsapp.net" };
    await auth.saveCreds();

    auth.clear();
    expect(auth.isPaired()).toBe(false);
    expect(auth.state.creds.me).toBeUndefined();

    const reloaded = createSqliteAuthState(sql);
    expect(reloaded.isPaired()).toBe(false);
    const remaining = await reloaded.state.keys.get("lid-mapping", ["lid"]);
    expect(Object.keys(remaining)).toEqual([]);
  });
});
