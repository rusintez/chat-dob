const CHUNK = 0x8000;

/** Encode bytes as base64 using the web-safe chunked path (no Node Buffer). */
export const encodeBase64 = (bytes: Uint8Array): string => {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return btoa(chunks.join(""));
};

export const decodeBase64 = (value: string): Uint8Array => {
  if (value.length === 0) return new Uint8Array(0);
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
};
