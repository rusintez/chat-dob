import { BridgeUnsupportedError } from "@rusintez/chat-dob";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export type IErrorBody = { readonly error: string };

export type IErrorResponse = {
  readonly status: ContentfulStatusCode;
  readonly body: IErrorBody;
};

const UNAVAILABLE_PATTERN =
  /not open|not connected|disconnected|connection closed|socket/i;
const MALFORMED_JSON_MESSAGE = "Malformed JSON in request body";

export type IAssertHttpOptions = {
  readonly message: string;
  readonly status?: ContentfulStatusCode;
};

export const assertHttp: (
  condition: unknown,
  options: IAssertHttpOptions,
) => asserts condition = (condition, { message, status = 400 }) => {
  if (condition) return;
  throw new HTTPException(status, { message });
};

export const isUnsupportedError = (error: unknown) => {
  if (error instanceof BridgeUnsupportedError) return true;
  if (!(error instanceof Error)) return false;
  if (error.name === "BridgeUnsupportedError") return true;
  return error.message.startsWith("bridge driver does not support");
};

export const isConnectionError = (error: unknown) => {
  if (!(error instanceof Error)) return false;
  return (
    UNAVAILABLE_PATTERN.test(error.name) ||
    UNAVAILABLE_PATTERN.test(error.message)
  );
};

export const classifyError = (error: unknown): IErrorResponse => {
  if (error instanceof HTTPException) {
    const message =
      error.message === MALFORMED_JSON_MESSAGE ? "invalid json" : error.message;
    return {
      status: error.status,
      body: { error: message || "request failed" },
    };
  }
  if (isUnsupportedError(error)) {
    return { status: 501, body: { error: "unsupported" } };
  }
  if (isConnectionError(error)) {
    return { status: 503, body: { error: "bridge unavailable" } };
  }
  return { status: 500, body: { error: "internal error" } };
};
