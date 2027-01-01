/** Sanitize one object-key segment to `[a-zA-Z0-9._-]`, max 100 chars. */
export const sanitizeKeyPart = (value: string) => {
  const sanitized = value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100);
  return sanitized && !/^\.+$/.test(sanitized) ? sanitized : "unknown";
};
