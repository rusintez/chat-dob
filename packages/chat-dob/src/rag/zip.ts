const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_MIN_SIZE = 22;
const MAX_EOCD_COMMENT = 65_535;
const MAX_ENTRIES = 1024;
const MAX_DECOMPRESSED_BYTES = 20 * 1024 * 1024;

type IZipEntry = {
  readonly name: string;
  readonly compression: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
};

const readUint16 = (bytes: Uint8Array, offset: number) => {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
};

const readUint32 = (bytes: Uint8Array, offset: number) => {
  const value =
    (bytes[offset] ?? 0) |
    ((bytes[offset + 1] ?? 0) << 8) |
    ((bytes[offset + 2] ?? 0) << 16) |
    ((bytes[offset + 3] ?? 0) << 24);
  return value < 0 ? value + 0x1_0000_0000 : value;
};

const findEndOfCentralDirectory = (bytes: Uint8Array) => {
  const stop = Math.max(0, bytes.length - EOCD_MIN_SIZE - MAX_EOCD_COMMENT);
  for (let offset = bytes.length - EOCD_MIN_SIZE; offset >= stop; offset -= 1) {
    if (readUint32(bytes, offset) === EOCD_SIGNATURE) return offset;
  }
  throw new Error("invalid zip: end of central directory not found");
};

const decodeName = (bytes: Uint8Array) => {
  return new TextDecoder("utf-8").decode(bytes);
};

const readCentralEntries = ({
  bytes,
  offset,
  count,
}: {
  readonly bytes: Uint8Array;
  readonly offset: number;
  readonly count: number;
}): IZipEntry[] => {
  if (count > MAX_ENTRIES) throw new Error("invalid zip: too many entries");
  const entries: IZipEntry[] = [];
  let cursor = offset;
  for (let i = 0; i < count; i += 1) {
    if (readUint32(bytes, cursor) !== CENTRAL_SIGNATURE) {
      throw new Error("invalid zip: bad central directory entry");
    }
    const compression = readUint16(bytes, cursor + 10);
    const compressedSize = readUint32(bytes, cursor + 20);
    const uncompressedSize = readUint32(bytes, cursor + 24);
    const nameLength = readUint16(bytes, cursor + 28);
    const extraLength = readUint16(bytes, cursor + 30);
    const commentLength = readUint16(bytes, cursor + 32);
    const localHeaderOffset = readUint32(bytes, cursor + 42);
    const nameStart = cursor + 46;
    const name = decodeName(bytes.subarray(nameStart, nameStart + nameLength));
    entries.push({
      name,
      compression,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor = nameStart + nameLength + extraLength + commentLength;
  }
  return entries;
};

const concatChunks = (chunks: readonly Uint8Array[], total: number) => {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
};

const readBoundedStream = async ({
  reader,
  chunks,
  total,
  maxBytes,
}: {
  readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  readonly chunks: readonly Uint8Array[];
  readonly total: number;
  readonly maxBytes: number;
}): Promise<Uint8Array> => {
  const result = await reader.read();
  if (result.done) return concatChunks(chunks, total);
  const value = result.value;
  if (!value) return readBoundedStream({ reader, chunks, total, maxBytes });
  const next = total + value.byteLength;
  if (next > maxBytes) {
    await reader.cancel();
    throw new Error("zip entry too large");
  }
  return readBoundedStream({
    reader,
    chunks: [...chunks, value],
    total: next,
    maxBytes,
  });
};

const decompressRaw = async (data: Uint8Array) => {
  const source = new Blob([data]).stream();
  const stream = source.pipeThrough(new DecompressionStream("deflate-raw"));
  return readBoundedStream({
    reader: stream.getReader(),
    chunks: [],
    total: 0,
    maxBytes: MAX_DECOMPRESSED_BYTES,
  });
};

const getEntryDataStart = ({
  bytes,
  entry,
}: {
  readonly bytes: Uint8Array;
  readonly entry: IZipEntry;
}) => {
  if (readUint32(bytes, entry.localHeaderOffset) !== LOCAL_SIGNATURE) {
    throw new Error("invalid zip: bad local header");
  }
  const nameLength = readUint16(bytes, entry.localHeaderOffset + 26);
  const extraLength = readUint16(bytes, entry.localHeaderOffset + 28);
  return entry.localHeaderOffset + 30 + nameLength + extraLength;
};

const readEntryBytes = async ({
  bytes,
  entry,
}: {
  readonly bytes: Uint8Array;
  readonly entry: IZipEntry;
}) => {
  if (entry.uncompressedSize > MAX_DECOMPRESSED_BYTES) {
    throw new Error("zip entry too large");
  }
  const start = getEntryDataStart({ bytes, entry });
  if (start < 0 || start + entry.compressedSize > bytes.length) {
    throw new Error("invalid zip: truncated entry");
  }
  const compressed = bytes.subarray(start, start + entry.compressedSize);
  if (entry.compression === 0) return compressed;
  if (entry.compression === 8) return decompressRaw(compressed);
  throw new Error(`unsupported zip compression: ${entry.compression}`);
};

export const listZipEntries = ({
  bytes,
}: {
  readonly bytes: Uint8Array;
}): IZipEntry[] => {
  const eocd = findEndOfCentralDirectory(bytes);
  const count = readUint16(bytes, eocd + 10);
  const directoryOffset = readUint32(bytes, eocd + 16);
  return readCentralEntries({ bytes, offset: directoryOffset, count });
};

export const readZipEntryText = async ({
  bytes,
  entry,
}: {
  readonly bytes: Uint8Array;
  readonly entry: IZipEntry;
}) => {
  const data = await readEntryBytes({ bytes, entry });
  return new TextDecoder("utf-8").decode(data);
};

const decodeXmlEntities = (text: string) => {
  return text.replace(
    /&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g,
    (_match, entity: string) => {
      if (entity === "amp") return "&";
      if (entity === "lt") return "<";
      if (entity === "gt") return ">";
      if (entity === "quot") return '"';
      if (entity === "apos") return "'";
      const code = entity.startsWith("#x")
        ? Number.parseInt(entity.slice(2), 16)
        : Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    },
  );
};

const extractPptxParagraphs = (xml: string) => {
  const paragraphs: string[] = [];
  for (const paragraph of xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
    const inner = (paragraph[1] ?? "").replace(
      /<a:br\b[^>]*\/>/g,
      "<a:t> </a:t>",
    );
    const runs: string[] = [];
    for (const run of inner.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)) {
      runs.push(decodeXmlEntities(run[1] ?? ""));
    }
    const text = runs.join("").replace(/\s+/g, " ").trim();
    if (text.length > 0) paragraphs.push(text);
  }
  return paragraphs;
};

const getSlideNumber = (name: string) => {
  const match = /slide(\d+)\.xml$/.exec(name);
  return match ? Number(match[1]) : null;
};

export const extractPptxMarkdown = async ({
  bytes,
}: {
  readonly bytes: Uint8Array;
}) => {
  const entries = listZipEntries({ bytes });
  const slides = entries
    .map((entry) => ({ entry, number: getSlideNumber(entry.name) }))
    .filter(
      (item): item is { entry: IZipEntry; number: number } =>
        item.number !== null && item.entry.name.startsWith("ppt/slides/"),
    )
    .toSorted((a, b) => a.number - b.number);
  if (slides.length === 0) throw new Error("pptx has no slides");
  const sections = await Promise.all(
    slides.map(async (slide) => {
      const xml = await readZipEntryText({ bytes, entry: slide.entry });
      const paragraphs = extractPptxParagraphs(xml);
      return `## Slide ${slide.number}\n\n${paragraphs.join("\n\n")}`;
    }),
  );
  return `# Presentation\n\n${sections.join("\n\n")}`.trim();
};

const extractOdpBlockText = (xml: string) => {
  return decodeXmlEntities(
    xml
      .replace(/<text:s\b[^>]*\/>/g, " ")
      .replace(/<text:tab\b[^>]*\/>/g, " ")
      .replace(/<text:line-break\b[^>]*\/>/g, "\n")
      .replace(/<[^>]+>/g, ""),
  ).trim();
};

const getOdpHeadingLevel = (attributes: string) => {
  const match = /text:outline-level="(\d+)"/.exec(attributes);
  if (!match) return 1;
  return Math.min(6, Math.max(1, Number(match[1])));
};

export const extractOdpMarkdown = async ({
  bytes,
}: {
  readonly bytes: Uint8Array;
}) => {
  const entries = listZipEntries({ bytes });
  const content = entries.find((entry) => entry.name === "content.xml");
  if (!content) throw new Error("odp has no content.xml");
  const xml = await readZipEntryText({ bytes, entry: content });
  const blocks: string[] = [];
  for (const match of xml.matchAll(
    /<text:(h|p)\b([^>]*)>([\s\S]*?)<\/text:\1>/g,
  )) {
    const text = extractOdpBlockText(match[3] ?? "");
    if (text.length === 0) continue;
    if (match[1] === "h") {
      blocks.push(`${"#".repeat(getOdpHeadingLevel(match[2] ?? ""))} ${text}`);
    } else {
      blocks.push(text);
    }
  }
  return blocks.join("\n\n").trim();
};
