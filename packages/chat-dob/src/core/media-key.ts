import { sanitizeKeyPart } from "./key-part.ts";
import { normalizeTenantId } from "./tenancy.ts";
import type { IBridgeMediaJob } from "./types.ts";

const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "application/pdf": "pdf",
  "text/plain": "txt",
};

type IMediaKeyJob = IBridgeMediaJob & {
  readonly tenantId?: string;
};

const getExtensionFor = (job: IMediaKeyJob) => {
  if (job.fileName) {
    const dot = job.fileName.lastIndexOf(".");
    const extension = dot > 0 ? job.fileName.slice(dot + 1).toLowerCase() : "";
    if (extension) return sanitizeKeyPart(extension);
  }
  return job.mime ? (EXT_BY_MIME[job.mime.toLowerCase()] ?? "") : "";
};

/** Tenant-scoped R2 key: `media/<tenantId>/<chat>/<messageId>.<ext>`. */
export const getMediaObjectKey = (job: IMediaKeyJob) => {
  const ext = getExtensionFor(job);
  const suffix = ext ? `.${ext}` : "";
  const tenant = sanitizeKeyPart(normalizeTenantId(job.tenantId));
  const chat = sanitizeKeyPart(job.chat);
  const messageId = sanitizeKeyPart(job.messageId);
  return `media/${tenant}/${chat}/${messageId}${suffix}`;
};
