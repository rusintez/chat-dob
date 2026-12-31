/**
 * Internal value guards shared across SDK modules. Not re-exported from the
 * package index: consumers use the payload parsers instead.
 */
export const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

export const isString = (value: unknown): value is string => {
  return typeof value === "string";
};

export const isNumber = (value: unknown): value is number => {
  return typeof value === "number";
};

export const isBoolean = (value: unknown): value is boolean => {
  return typeof value === "boolean";
};

export const isNullableString = (value: unknown): value is string | null => {
  return value === null || typeof value === "string";
};
