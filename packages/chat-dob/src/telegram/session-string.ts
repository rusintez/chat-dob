const AUTH_KEY_BYTES = 256;
const TELEGRAM_DC_MIN = 1;
const TELEGRAM_DC_MAX = 5;

/** Parsed GramJS/Telethon string session (the format `tgcli` stores). */
export type ITgGramjsSession = {
  readonly dcId: number;
  readonly ipAddress: string;
  readonly port: number;
  readonly authKey: Uint8Array;
};

const decodeBase64 = (value: string): Uint8Array => {
  const clean = value.replace(/\s+/g, "");
  if (clean.length === 0 || clean.length % 4 !== 0) {
    throw new Error("invalid Telegram session string: bad base64");
  }
  try {
    return Uint8Array.from(atob(clean), (char) => char.charCodeAt(0));
  } catch {
    throw new Error("invalid Telegram session string: bad base64");
  }
};

const readIpv4Address = (
  raw: Uint8Array,
): {
  readonly ipAddress: string;
  readonly offset: number;
} => {
  if (raw.length < 7) {
    throw new Error("invalid Telegram session string: truncated");
  }
  const ipAddress = `${raw[1] ?? 0}.${raw[2] ?? 0}.${raw[3] ?? 0}.${raw[4] ?? 0}`;
  return { ipAddress, offset: 5 };
};

const readPrefixedAddress = (
  raw: Uint8Array,
): {
  readonly ipAddress: string;
  readonly offset: number;
} => {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const length = view.getInt16(1, false);
  if (length <= 0 || length > 100 || 3 + length + 2 > raw.length) {
    throw new Error("invalid Telegram session string: bad address length");
  }
  const ipAddress = new TextDecoder().decode(raw.subarray(3, 3 + length));
  return { ipAddress, offset: 3 + length };
};

const readAddress = ({
  raw,
  encodedLength,
}: {
  raw: Uint8Array;
  encodedLength: number;
}): { readonly ipAddress: string; readonly offset: number } => {
  return encodedLength === 352
    ? readIpv4Address(raw)
    : readPrefixedAddress(raw);
};

const readDcId = (raw: Uint8Array): number => {
  const dcId = raw[0] ?? 0;
  if (dcId < TELEGRAM_DC_MIN || dcId > TELEGRAM_DC_MAX) {
    throw new Error(`invalid Telegram session string: DC ${dcId}`);
  }
  return dcId;
};

const readPort = ({
  raw,
  offset,
}: {
  raw: Uint8Array;
  offset: number;
}): number => {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const port = view.getUint16(offset, false);
  if (port < 1 || port > 65_535) {
    throw new Error("invalid Telegram session string: bad port");
  }
  return port;
};

const readAuthKey = ({
  raw,
  offset,
}: {
  raw: Uint8Array;
  offset: number;
}): Uint8Array => {
  const authKey = raw.slice(offset);
  if (authKey.length !== AUTH_KEY_BYTES) {
    throw new Error("invalid Telegram session string: bad auth key length");
  }
  return authKey;
};

/**
 * Parse a GramJS/Telethon string session (`1` + base64 of
 * dcId, server address, port and the 256-byte auth key).
 */
export const parseGramjsSessionString = (session: string): ITgGramjsSession => {
  const trimmed = session.trim();
  if (!trimmed.startsWith("1")) {
    throw new Error(
      "unsupported Telegram session string (expected GramJS/Telethon format)",
    );
  }
  const encoded = trimmed.slice(1);
  const raw = decodeBase64(encoded);
  if (raw.length < 1 + 2 + 2 + AUTH_KEY_BYTES) {
    throw new Error("invalid Telegram session string: too short");
  }
  const dcId = readDcId(raw);
  const { ipAddress, offset } = readAddress({
    raw,
    encodedLength: encoded.length,
  });
  const port = readPort({ raw, offset });
  const authKey = readAuthKey({ raw, offset: offset + 2 });
  return { dcId, ipAddress, port, authKey };
};
