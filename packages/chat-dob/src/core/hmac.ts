const encoder = new TextEncoder();

const encodeHex = (bytes: Uint8Array): string => {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

const decodeHex = (hex: string): Uint8Array => {
  const clean = hex.startsWith("sha256=") ? hex.slice(7) : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
};

export const signWebhook = async ({
  secret,
  body,
}: {
  secret: string;
  body: string;
}): Promise<string> => {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  return `sha256=${encodeHex(new Uint8Array(signature))}`;
};

export const verifyWebhook = async ({
  secret,
  body,
  signature,
}: {
  secret: string;
  body: string;
  signature: string | null;
}): Promise<boolean> => {
  if (!signature || !signature.startsWith("sha256=")) return false;
  const expected = await signWebhook({ secret, body });
  const a = decodeHex(expected);
  const b = decodeHex(signature);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
};
