import { describe, expect, it } from "bun:test";
import type {
  Audio,
  Document,
  Message,
  MessageMedia,
  Photo,
  Poll,
  RawUpdateInfo,
  Sticker,
  Video,
  Voice,
} from "@mtcute/web";

import {
  mapMessage,
  mapMessageMedia,
  mapReactionUpdate,
  mapServiceMessage,
  readMediaDownloadMeta,
} from "../src/telegram/map.ts";

type IPhotoFields = {
  fileId?: string;
  fileSize?: number | null;
};

type IDocumentFields = {
  fileId?: string;
  mimeType?: string;
  fileName?: string | null;
  fileSize?: number | null;
  duration?: number;
  isRound?: boolean;
  isAnimation?: boolean;
  title?: string | null;
  emoji?: string;
};

type IMessageOptions = {
  id?: number;
  chatId?: number;
  date?: Date;
  isOutgoing?: boolean;
  senderName?: string | null;
  text?: string;
  media?: MessageMedia;
  isTopicMessage?: boolean;
  replyToMessage?: { readonly threadId: number | null } | null;
  action?: unknown;
};

const createPhoto = (fields: IPhotoFields = {}): Photo => {
  return {
    type: "photo",
    fileId: fields.fileId ?? "photo-1",
    fileSize: fields.fileSize === undefined ? null : fields.fileSize,
  } as unknown as Photo;
};

const createDocumentFields = (type: string, fields: IDocumentFields = {}) => {
  return {
    type,
    fileId: fields.fileId ?? "doc-1",
    mimeType: fields.mimeType ?? "application/octet-stream",
    fileName: fields.fileName === undefined ? null : fields.fileName,
    fileSize: fields.fileSize === undefined ? null : fields.fileSize,
    duration: fields.duration ?? 0,
    isRound: fields.isRound ?? false,
    isAnimation: fields.isAnimation ?? false,
    title: fields.title === undefined ? null : fields.title,
    emoji: fields.emoji ?? "",
  };
};

const createVideo = (fields: IDocumentFields = {}): Video => {
  return createDocumentFields("video", fields) as unknown as Video;
};

const createVoice = (fields: IDocumentFields = {}): Voice => {
  return createDocumentFields("voice", fields) as unknown as Voice;
};

const createAudio = (fields: IDocumentFields = {}): Audio => {
  return createDocumentFields("audio", fields) as unknown as Audio;
};

const createSticker = (fields: IDocumentFields = {}): Sticker => {
  return createDocumentFields("sticker", fields) as unknown as Sticker;
};

const createDocument = (fields: IDocumentFields = {}): Document => {
  return createDocumentFields("document", fields) as unknown as Document;
};

const createPoll = (question = "Lunch?"): Poll => {
  return { type: "poll", question } as unknown as Poll;
};

type IMedia = Exclude<MessageMedia, null>;

const createWebpageMedia = (): IMedia => {
  return { type: "webpage" } as unknown as IMedia;
};

const createOtherMedia = (type = "location"): IMedia => {
  return { type } as unknown as IMedia;
};

const createMessage = (options: IMessageOptions = {}): Message => {
  const {
    id = 7,
    chatId = -1001234567890,
    date = new Date(1700000000123),
    isOutgoing = false,
    senderName = "Dana",
    text = "hello",
    media = null,
    isTopicMessage = false,
    replyToMessage = null,
    action = null,
  } = options;
  return {
    id,
    chat: { id: chatId },
    date,
    isOutgoing,
    sender: { displayName: senderName },
    text,
    media,
    isTopicMessage,
    replyToMessage,
    action,
  } as unknown as Message;
};

const createReactionUpdate = (update: unknown): RawUpdateInfo => {
  return { update, peers: {} } as unknown as RawUpdateInfo;
};

const createReactionResult = ({
  reaction,
  chosenOrder,
}: {
  reaction: { readonly _: string; [key: string]: unknown };
  chosenOrder?: number;
}) => {
  return {
    _: "reactionCount",
    reaction,
    count: 1,
    ...(chosenOrder === undefined ? {} : { chosenOrder }),
  };
};

describe("mapMessageMedia", () => {
  it("returns null for missing and webpage media", () => {
    expect(mapMessageMedia(null)).toBeNull();
    expect(mapMessageMedia(createWebpageMedia())).toBeNull();
  });

  it("maps photos with a fixed jpeg mime", () => {
    expect(
      mapMessageMedia(createPhoto({ fileId: "p1", fileSize: 1024 })),
    ).toEqual({
      kind: "image",
      mediaKey: '{"fileId":"p1"}',
      mime: "image/jpeg",
      fileName: null,
      size: 1024,
    });
    expect(mapMessageMedia(createPhoto({ fileId: "p2" }))).toEqual({
      kind: "image",
      mediaKey: '{"fileId":"p2"}',
      mime: "image/jpeg",
      fileName: null,
      size: null,
    });
  });

  it("maps videos with duration, round and animation flags", () => {
    expect(
      mapMessageMedia(
        createVideo({
          fileId: "v1",
          mimeType: "video/mp4",
          fileName: "clip.mp4",
          fileSize: 5000,
          duration: 12,
          isRound: true,
          isAnimation: false,
        }),
      ),
    ).toEqual({
      kind: "video",
      mediaKey: '{"fileId":"v1"}',
      mime: "video/mp4",
      fileName: "clip.mp4",
      size: 5000,
      durationSec: 12,
      isRound: true,
      isAnimation: false,
    });
    expect(
      mapMessageMedia(
        createVideo({
          fileId: "v2",
          mimeType: "",
          fileName: null,
          fileSize: null,
          duration: 0,
          isAnimation: true,
        }),
      ),
    ).toEqual({
      kind: "video",
      mediaKey: '{"fileId":"v2"}',
      mime: null,
      fileName: null,
      size: null,
      durationSec: 0,
      isRound: false,
      isAnimation: true,
    });
  });

  it("maps voices, audios and stickers", () => {
    expect(
      mapMessageMedia(
        createVoice({
          fileId: "vo1",
          mimeType: "audio/ogg",
          fileSize: 900,
          duration: 5,
        }),
      ),
    ).toEqual({
      kind: "voice",
      mediaKey: '{"fileId":"vo1"}',
      mime: "audio/ogg",
      fileName: null,
      size: 900,
      durationSec: 5,
    });
    expect(
      mapMessageMedia(
        createAudio({
          fileId: "au1",
          mimeType: "audio/mpeg",
          fileName: "song.mp3",
          fileSize: 3000,
          duration: 180,
          title: "Song",
        }),
      ),
    ).toEqual({
      kind: "audio",
      mediaKey: '{"fileId":"au1"}',
      mime: "audio/mpeg",
      fileName: "song.mp3",
      size: 3000,
      durationSec: 180,
      title: "Song",
    });
    expect(
      mapMessageMedia(
        createSticker({
          fileId: "st1",
          mimeType: "image/webp",
          fileSize: 512,
          emoji: "😀",
        }),
      ),
    ).toEqual({
      kind: "sticker",
      mediaKey: '{"fileId":"st1"}',
      mime: "image/webp",
      fileName: null,
      size: 512,
      emoji: "😀",
    });
  });

  it("maps documents, polls and unknown media", () => {
    expect(
      mapMessageMedia(
        createDocument({
          fileId: "d1",
          mimeType: "application/pdf",
          fileName: "file.pdf",
          fileSize: 2048,
        }),
      ),
    ).toEqual({
      kind: "document",
      mediaKey: '{"fileId":"d1"}',
      mime: "application/pdf",
      fileName: "file.pdf",
      size: 2048,
    });
    expect(mapMessageMedia(createDocument())).toEqual({
      kind: "document",
      mediaKey: '{"fileId":"doc-1"}',
      mime: "application/octet-stream",
      fileName: null,
      size: null,
    });
    expect(mapMessageMedia(createPoll())).toEqual({
      kind: "poll",
      question: "Lunch?",
    });
    expect(mapMessageMedia(createOtherMedia())).toEqual({ kind: "other" });
  });
});

describe("readMediaDownloadMeta", () => {
  it("reads metadata from downloadable media", () => {
    expect(
      readMediaDownloadMeta(
        createDocument({
          fileId: "d1",
          mimeType: "application/pdf",
          fileName: "file.pdf",
          fileSize: 2048,
        }),
      ),
    ).toEqual({ mime: "application/pdf", fileName: "file.pdf", size: 2048 });
    expect(
      readMediaDownloadMeta(createPhoto({ fileId: "p1", fileSize: 321 })),
    ).toEqual({ mime: "image/jpeg", fileName: null, size: 321 });
  });

  it("returns null fields for non-downloadable media", () => {
    expect(readMediaDownloadMeta(createWebpageMedia())).toEqual({
      mime: null,
      fileName: null,
      size: null,
    });
    expect(readMediaDownloadMeta(createPoll())).toEqual({
      mime: null,
      fileName: null,
      size: null,
    });
    expect(readMediaDownloadMeta(createOtherMedia())).toEqual({
      mime: null,
      fileName: null,
      size: null,
    });
    expect(readMediaDownloadMeta(createDocument({ mimeType: "" }))).toEqual({
      mime: null,
      fileName: null,
      size: null,
    });
  });
});

describe("mapMessage", () => {
  it("maps a plain message without topic or media", () => {
    const mapped = mapMessage(createMessage());
    expect(mapped).toEqual({
      id: "7",
      chatId: -1001234567890,
      ts: 1700000000,
      fromMe: false,
      sender: "Dana",
      text: "hello",
      media: null,
    });
    expect(Object.hasOwn(mapped, "topicId")).toBe(false);
  });

  it("maps topic messages, outgoing media and nullable senders", () => {
    const mapped = mapMessage(
      createMessage({
        id: 55,
        chatId: -1001234,
        date: new Date(1700000000999),
        isOutgoing: true,
        senderName: null,
        text: "caption",
        media: createPhoto({ fileId: "p1", fileSize: 64 }),
        isTopicMessage: true,
        replyToMessage: { threadId: 42 },
      }),
    );
    expect(mapped).toEqual({
      id: "55",
      chatId: -1001234,
      topicId: 42,
      ts: 1700000000,
      fromMe: true,
      sender: null,
      text: "caption",
      media: {
        kind: "image",
        mediaKey: '{"fileId":"p1"}',
        mime: "image/jpeg",
        fileName: null,
        size: 64,
      },
    });
  });

  it("omits topic id when topic message has no thread", () => {
    const withoutReply = mapMessage(
      createMessage({ isTopicMessage: true, replyToMessage: null }),
    );
    expect(Object.hasOwn(withoutReply, "topicId")).toBe(false);
    const nullThread = mapMessage(
      createMessage({
        isTopicMessage: true,
        replyToMessage: { threadId: null },
      }),
    );
    expect(Object.hasOwn(nullThread, "topicId")).toBe(false);
  });
});

describe("mapServiceMessage", () => {
  it("maps service actions with titles and topics", () => {
    const mapped = mapServiceMessage(
      createMessage({
        id: 9,
        chatId: -100777,
        date: new Date(1700000001000),
        senderName: "Alice",
        action: {
          type: "chat_created",
          title: "Team",
          users: [1, 2],
        },
        isTopicMessage: true,
        replyToMessage: { threadId: 77 },
      }),
    );
    expect(mapped).toEqual({
      chatId: -100777,
      topicId: 77,
      ts: 1700000001,
      action: "chat_created",
      sender: "Alice",
      detail: "Team",
    });
  });

  it("describes user lists and ignores non-string titles", () => {
    const mapped = mapServiceMessage(
      createMessage({
        chatId: -100888,
        senderName: null,
        action: { type: "users_added", title: 123, users: [1, 2, 3] },
      }),
    );
    expect(mapped.chatId).toBe(-100888);
    expect(mapped.action).toBe("users_added");
    expect(mapped.sender).toBeNull();
    expect(mapped.detail).toBe("3 user(s)");
    expect(Object.hasOwn(mapped, "topicId")).toBe(false);
  });

  it("falls back to service for empty, non-object and unknown actions", () => {
    expect(mapServiceMessage(createMessage({ action: null }))).toEqual({
      chatId: -1001234567890,
      ts: 1700000000,
      action: "service",
      sender: "Dana",
      detail: null,
    });
    const unknownAction = mapServiceMessage(
      createMessage({ action: { type: "message_pinned" } }),
    );
    expect(unknownAction.action).toBe("message_pinned");
    expect(unknownAction.detail).toBeNull();
    const nonObject = mapServiceMessage(createMessage({ action: "raw" }));
    expect(nonObject.action).toBe("service");
    expect(nonObject.detail).toBeNull();
    const badUsers = mapServiceMessage(
      createMessage({ action: { type: "x", users: "none" } }),
    );
    expect(badUsers.detail).toBeNull();
  });
});

describe("mapReactionUpdate", () => {
  it("ignores non-reaction updates", () => {
    expect(
      mapReactionUpdate(createReactionUpdate({ _: "updateNewMessage" })),
    ).toBeNull();
  });

  it("maps chosen reactions with emoji and custom emoji", () => {
    const info = createReactionUpdate({
      _: "updateMessageReactions",
      peer: { _: "peerChannel", channelId: 123 },
      msgId: 55,
      topMsgId: 42,
      reactions: {
        results: [
          createReactionResult({
            reaction: { _: "reactionEmoji", emoticon: "👍" },
            chosenOrder: 1,
          }),
          createReactionResult({
            reaction: { _: "reactionEmoji", emoticon: "❤️" },
          }),
          createReactionResult({
            reaction: { _: "reactionCustomEmoji", documentId: 777 },
            chosenOrder: 2,
          }),
        ],
      },
    });
    expect(mapReactionUpdate(info)).toEqual({
      chatId: -1000000000123,
      topicId: 42,
      id: "55",
      emoji: "👍 custom:777",
    });
  });

  it("uses all reactions when none are chosen and skips unsupported", () => {
    const info = createReactionUpdate({
      _: "updateMessageReactions",
      peer: { _: "peerChat", chatId: 123 },
      msgId: 10,
      reactions: {
        results: [
          createReactionResult({
            reaction: { _: "reactionEmoji", emoticon: "😀" },
          }),
          createReactionResult({ reaction: { _: "reactionEmpty" } }),
          createReactionResult({
            reaction: { _: "reactionCustomEmoji", documentId: "9" },
          }),
        ],
      },
    });
    expect(mapReactionUpdate(info)).toEqual({
      chatId: -123,
      topicId: null,
      id: "10",
      emoji: "😀 custom:9",
    });
  });

  it("returns null emoji when no supported reaction remains", () => {
    const info = createReactionUpdate({
      _: "updateMessageReactions",
      peer: { _: "peerUser", userId: 123 },
      msgId: 11,
      reactions: {
        results: [createReactionResult({ reaction: { _: "reactionPaid" } })],
      },
    });
    expect(mapReactionUpdate(info)).toEqual({
      chatId: 123,
      topicId: null,
      id: "11",
      emoji: null,
    });
    const empty = createReactionUpdate({
      _: "updateMessageReactions",
      peer: { _: "peerUser", userId: 5 },
      msgId: 12,
      reactions: { results: [] },
    });
    expect(mapReactionUpdate(empty)?.emoji).toBeNull();
  });
});
