import { getTgStub } from "../env.ts";
import { getDriverStub, type IContext } from "../http.ts";
import { parseMediaFileQuery, type IMediaFileQuery } from "../input.ts";
import { buildMediaHeaders } from "../media.ts";
import { classifyRpcError } from "../responses.ts";
import { decodeBase64 } from "../utils.ts";

const readMediaQuery = (c: IContext) => {
  return parseMediaFileQuery({
    chat: c.req.query("chat"),
    id: c.req.query("id"),
  });
};

const streamStoredMedia = async (c: IContext, query: IMediaFileQuery) => {
  const stub = getDriverStub(c);
  const row = await stub.getMediaRow({ chat: query.chat, id: query.id });
  if (!row) return c.json({ error: "not found" }, 404);
  if (row.status !== "done" || !row.r2Key) {
    return c.json({ error: "media not ready" }, 404);
  }
  const object = await c.env.MEDIA_BUCKET.get(row.r2Key);
  if (!object) return c.json({ error: "object missing" }, 404);
  const headers = buildMediaHeaders({
    row,
    size: object.size,
    contentType: object.httpMetadata?.contentType,
  });
  return new Response(object.body, { headers });
};

const downloadTgMedia = async (c: IContext, query: IMediaFileQuery) => {
  const stub = getTgStub(c.env);
  if (!stub) return c.json({ error: "telegram driver not configured" }, 404);
  try {
    const media = await stub.downloadMedia(query);
    const bytes = decodeBase64(media.data);
    return new Response(bytes, {
      headers: {
        "content-type": media.mime ?? "application/octet-stream",
        "content-length": String(bytes.byteLength),
      },
    });
  } catch (error) {
    const failure = classifyRpcError(error);
    return c.json(failure.body, failure.status);
  }
};

/** WhatsApp streams from R2; Telegram downloads bounded media on demand. */
export const getMediaFileRoute = async (c: IContext): Promise<Response> => {
  const query = readMediaQuery(c);
  if (!query) return c.json({ error: "chat and id are required" }, 400);
  if (c.get("driver") === "tg") return downloadTgMedia(c, query);
  try {
    return await streamStoredMedia(c, query);
  } catch (error) {
    const failure = classifyRpcError(error);
    return c.json(failure.body, failure.status);
  }
};

/** Legacy `GET /telegram/media?chat=&id=` alias for the Telegram download. */
export const handleTgMediaRoute = async (c: IContext): Promise<Response> => {
  const query = readMediaQuery(c);
  if (!query) return c.json({ error: "chat and id are required" }, 400);
  return downloadTgMedia(c, query);
};
