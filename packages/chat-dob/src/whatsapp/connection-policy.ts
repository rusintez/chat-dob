import {
  decideWatchdog,
  describeError,
  parsePositiveInt,
  getRetryDelayMs,
} from "../core/connection-policy.ts";

export type ICloseAction = "stop" | "restart" | "retry";

/** WhatsApp closes with these when retrying with the same credentials cannot help. */
const STOP_STATUS_CODES = new Set([401, 403, 405, 411, 440]);

export const getStatusCode = (error: unknown): number | undefined => {
  if (typeof error !== "object" || error === null) return undefined;
  const record = error as Record<string, unknown>;
  const direct = record["statusCode"];
  if (typeof direct === "number") return direct;
  const output = record["output"];
  if (typeof output !== "object" || output === null) return undefined;
  const code = (output as Record<string, unknown>)["statusCode"];
  return typeof code === "number" ? code : undefined;
};

export const decideClose = (statusCode: number | undefined): ICloseAction => {
  if (statusCode !== undefined && STOP_STATUS_CODES.has(statusCode)) {
    return "stop";
  }
  return statusCode === 515 ? "restart" : "retry";
};

export { decideWatchdog, describeError, parsePositiveInt, getRetryDelayMs };
