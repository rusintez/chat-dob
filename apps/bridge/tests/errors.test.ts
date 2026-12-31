import { describe, expect, it } from "bun:test";
import { HTTPException } from "hono/http-exception";

import { assertHttp, classifyError } from "../src/errors.ts";

describe("assertHttp", () => {
  it("passes truthy conditions through", () => {
    expect(() => assertHttp("ok", { message: "nope" })).not.toThrow();
  });

  it("throws an HTTPException with the given status and message", () => {
    let thrown: unknown;
    try {
      assertHttp(null, { message: "no QR code available", status: 404 });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(HTTPException);
    const failure = thrown as HTTPException;
    expect(failure.status).toBe(404);
    expect(failure.message).toBe("no QR code available");
  });

  it("defaults to status 400", () => {
    let thrown: unknown;
    try {
      assertHttp(false, { message: "invalid input" });
    } catch (error) {
      thrown = error;
    }
    expect((thrown as HTTPException).status).toBe(400);
  });
});

describe("classifyError", () => {
  it("passes HTTPException status and message through", () => {
    const error = new HTTPException(409, { message: "driver busy" });
    expect(classifyError(error)).toEqual({
      status: 409,
      body: { error: "driver busy" },
    });
  });

  it("maps malformed json validation errors to invalid json", () => {
    const error = new HTTPException(400, {
      message: "Malformed JSON in request body",
    });
    expect(classifyError(error)).toEqual({
      status: 400,
      body: { error: "invalid json" },
    });
  });

  it("maps unsupported, connection and unknown errors", () => {
    expect(
      classifyError(new Error("bridge driver does not support send")),
    ).toEqual({ status: 501, body: { error: "unsupported" } });
    expect(classifyError(new Error("socket not open"))).toEqual({
      status: 503,
      body: { error: "bridge unavailable" },
    });
    expect(classifyError(new Error("secret body text"))).toEqual({
      status: 500,
      body: { error: "internal error" },
    });
  });
});
