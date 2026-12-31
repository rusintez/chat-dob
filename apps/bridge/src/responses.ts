import { BridgeUnsupportedError } from "@rusintez/chat-dob";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export type IErrorBody = { readonly error: string };

export type IErrorResponse = {
  readonly status: ContentfulStatusCode;
  readonly body: IErrorBody;
};

const UNAVAILABLE_PATTERN =
  /not open|not connected|disconnected|connection closed|socket/i;

export const isUnsupportedError = (error: unknown): boolean => {
  if (error instanceof BridgeUnsupportedError) return true;
  if (!(error instanceof Error)) return false;
  if (error.name === "BridgeUnsupportedError") return true;
  return error.message.startsWith("bridge driver does not support");
};

export const isConnectionError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false;
  return (
    UNAVAILABLE_PATTERN.test(error.name) ||
    UNAVAILABLE_PATTERN.test(error.message)
  );
};

export const classifyRpcError = (error: unknown): IErrorResponse => {
  if (isUnsupportedError(error)) {
    return { status: 501, body: { error: "unsupported" } };
  }
  if (isConnectionError(error)) {
    return { status: 503, body: { error: "bridge unavailable" } };
  }
  return { status: 500, body: { error: "internal error" } };
};
