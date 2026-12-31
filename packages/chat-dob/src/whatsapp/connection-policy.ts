import {
  decideWatchdog,
  describeError,
  getRetryDelayMs,
  getStatusCode,
  parsePositiveInt,
} from "../core/connection-policy.ts";

export type ICloseAction = "stop" | "restart" | "retry";

/** WhatsApp closes with these when retrying with the same credentials cannot help. */
const STOP_STATUS_CODES = new Set([401, 403, 405, 411, 440]);

export const decideClose = (statusCode: number | undefined): ICloseAction => {
  if (statusCode !== undefined && STOP_STATUS_CODES.has(statusCode)) {
    return "stop";
  }
  return statusCode === 515 ? "restart" : "retry";
};

export {
  decideWatchdog,
  describeError,
  getRetryDelayMs,
  getStatusCode,
  parsePositiveInt,
};
