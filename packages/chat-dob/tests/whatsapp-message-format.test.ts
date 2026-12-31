import { describe, expect, it } from "bun:test";

import type { WAMessage, WAMessageContent } from "baileys";

import {
  describeMessage,
  mapMessageRow,
  mapMessageRows,
} from "../src/whatsapp/message-format.ts";

const createMessage = ({
  content,
  key = {},
}: {
  content: WAMessageContent | undefined;
  key?: Partial<WAMessage["key"]>;
}): WAMessage => {
  return {
    key: {
      id: "m1",
      remoteJid: "123@s.whatsapp.net",
      fromMe: false,
      ...key,
    },
    message: content ?? null,
    messageTimestamp: 1_700_000_000,
  };
};

describe("describeMessage", () => {
  it("summarizes text messages", () => {
    expect(
      describeMessage(createMessage({ content: { conversation: "hi" } })),
    ).toEqual({ kind: "text", body: "hi" });
    expect(
      describeMessage(
        createMessage({
          content: { extendedTextMessage: { text: "long" } },
        }),
      ),
    ).toEqual({ kind: "text", body: "long" });
  });

  it("summarizes media with captions and labels", () => {
    expect(
      describeMessage(
        createMessage({
          content: { imageMessage: { caption: "pic" } },
        }),
      ),
    ).toEqual({ kind: "image", body: "[image] pic" });
    expect(
      describeMessage(createMessage({ content: { videoMessage: {} } })),
    ).toEqual({ kind: "video", body: "[video]" });
    expect(
      describeMessage(createMessage({ content: { stickerMessage: {} } })),
    ).toEqual({ kind: "sticker", body: "[sticker]" });
    expect(
      describeMessage(
        createMessage({
          content: { audioMessage: { ptt: true, seconds: 12 } },
        }),
      ),
    ).toEqual({ kind: "audio", body: "[voice note 12s]" });
    expect(
      describeMessage(
        createMessage({
          content: { audioMessage: { seconds: 5 } },
        }),
      ),
    ).toEqual({ kind: "audio", body: "[audio 5s]" });
  });

  it("summarizes documents and other structured messages", () => {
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
      describeMessage(
        createMessage({
          content: { locationMessage: {} },
        }),
      ),
    ).toEqual({ kind: "location", body: "[location]" });
    expect(
      describeMessage(
        createMessage({
          content: { contactMessage: { displayName: "Ada" } },
        }),
      ),
    ).toEqual({ kind: "contact", body: "[contact: Ada]" });
  });

  it("returns null for empty or unsupported content", () => {
    expect(describeMessage(createMessage({ content: undefined }))).toBeNull();
    expect(
      describeMessage(
        createMessage({ content: { protocolMessage: { type: 0 } } }),
      ),
    ).toBeNull();
  });
});

describe("mapMessageRow", () => {
  it("normalizes direct chats and group senders", () => {
    const direct = mapMessageRow(
      createMessage({
        content: { conversation: "hello" },
        key: { remoteJid: "123:4@s.whatsapp.net" },
      }),
    );
    expect(direct).toEqual({
      id: "m1",
      chat: "123@s.whatsapp.net",
      ts: 1_700_000_000,
      fromMe: false,
      sender: "123@s.whatsapp.net",
      kind: "text",
      body: "hello",
    });

    const group = mapMessageRow(
      createMessage({
        content: { conversation: "hey" },
        key: {
          remoteJid: "group@g.us",
          participant: "456:2@s.whatsapp.net",
        },
      }),
    );
    expect(group?.sender).toBe("456@s.whatsapp.net");

    const mine = mapMessageRow(
      createMessage({ content: { conversation: "yo" }, key: { fromMe: true } }),
    );
    expect(mine?.fromMe).toBe(true);
    expect(mine?.sender).toBe("me");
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
    expect(mapMessageRow(createMessage({ content: undefined }))).toBeNull();
  });

  it("maps arrays and skips unsupported entries", () => {
    const rows = mapMessageRows([
      createMessage({ content: { conversation: "a" } }),
      createMessage({ content: undefined }),
      createMessage({ content: { conversation: "b" }, key: { id: "m2" } }),
    ]);
    expect(rows.map((row) => row.id)).toEqual(["m1", "m2"]);
  });
});
