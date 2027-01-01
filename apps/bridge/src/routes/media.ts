import { decodeBase64 } from "@rusintez/chat-dob";

import { getTgStub } from "../env.ts";
import { assertHttp } from "../errors.ts";
import { getDriverStub, type IContext } from "../http.ts";
import type { IMediaFileQuery } from "../schemas.ts";
import { buildMediaHeaders } from "../media.ts";

const streamStoredMedia = async (c: IContext, query: IMediaFileQuery) => {
  const stub = getDriverStub(c);
  const row = await stub.getMediaRow({ chat: query.chat, id: query.id });
  assertHttp(row, { message: "not found", status: 404 });
  const r2Key = row.r2Key;
  assertHttp(row.status === "done" && r2Key, {
    message: "media not ready",
    status: 404,
  });
  const object = await c.env.MEDIA_BUCKET.get(r2Key);
  assertHttp(object, { message: "object missing", status: 404 });
  const headers = buildMediaHeaders({
    row,
    size: object.size,
    contentType: object.httpMetadata?.contentType,
  });
  return new Response(object.body, { headers });
};

const downloadTgMedia = async (c: IContext, query: IMediaFileQuery) => {
  const stub = getTgStub(c.env);
  assertHttp(stub, { message: "telegram driver not configured", status: 404 });
  const media = await stub.downloadMedia(query);
  const bytes = decodeBase64(media.data);
  return new Response(bytes, {
    headers: {
      "content-type": media.mime ?? "application/octet-stream",
      "content-length": String(bytes.byteLength),
    },
  });
};

/** WhatsApp streams from R2; Telegram downloads bounded media on demand. */
export const getMediaFileRoute = async (
  c: IContext,
  query: IMediaFileQuery,
) => {
  if (c.get("driver") === "tg") return downloadTgMedia(c, query);
  return streamStoredMedia(c, query);
};

/** Legacy `GET /telegram/media?chat=&id=` alias for the Telegram download. */
export const handleTgMediaRoute = async (
  c: IContext,
  query: IMediaFileQuery,
) => {
  return downloadTgMedia(c, query);
};
