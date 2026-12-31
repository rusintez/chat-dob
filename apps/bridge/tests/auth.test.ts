import { describe, expect, it } from "bun:test";

import {
  equalTokens,
  isAuthorized,
  isAuthOpen,
  isPublicPath,
  parseBearer,
} from "../src/auth.ts";
import { createApp } from "../src/routes.ts";
import { createFakeEnv, createFakeStub } from "./fake-env.ts";

describe("equalTokens", () => {
  it("accepts identical tokens", () => {
    expect(equalTokens({ left: "abc123", right: "abc123" })).toBe(true);
  });

  it("rejects different tokens and different lengths", () => {
    expect(equalTokens({ left: "abc123", right: "abc124" })).toBe(false);
    expect(equalTokens({ left: "abc", right: "abc123" })).toBe(false);
    expect(equalTokens({ left: "", right: "a" })).toBe(false);
  });

  it("accepts two empty strings", () => {
    expect(equalTokens({ left: "", right: "" })).toBe(true);
  });
});

describe("parseBearer", () => {
  it("reads a bearer token", () => {
    expect(parseBearer("Bearer secret")).toBe("secret");
    expect(parseBearer("bearer   secret ")).toBe("secret");
  });

  it("rejects missing or malformed headers", () => {
    expect(parseBearer(undefined)).toBeNull();
    expect(parseBearer("")).toBeNull();
    expect(parseBearer("Basic abc")).toBeNull();
    expect(parseBearer("Bearer ")).toBeNull();
  });
});

describe("isAuthorized", () => {
  it("stays open when BRIDGE_TOKEN is unset or blank", () => {
    const env = createFakeEnv();
    expect(isAuthOpen(env)).toBe(true);
    expect(isAuthorized({ env, header: undefined })).toBe(true);
    expect(
      isAuthorized({ env: createFakeEnv({ token: "  " }), header: undefined }),
    ).toBe(true);
  });

  it("requires a matching bearer token when set", () => {
    const env = createFakeEnv({ token: "secret" });
    expect(isAuthOpen(env)).toBe(false);
    expect(isAuthorized({ env, header: undefined })).toBe(false);
    expect(isAuthorized({ env, header: "Bearer wrong" })).toBe(false);
    expect(isAuthorized({ env, header: "Bearer secret" })).toBe(true);
  });
});

describe("isPublicPath", () => {
  it("only allows the HTML shells", () => {
    expect(isPublicPath("/")).toBe(true);
    expect(isPublicPath("/log")).toBe(true);
    expect(isPublicPath("/qr")).toBe(true);
    expect(isPublicPath("/qr.svg")).toBe(false);
    expect(isPublicPath("/status")).toBe(false);
  });
});

describe("auth middleware", () => {
  const app = createApp();

  it("serves HTML shells without a token", async () => {
    const env = createFakeEnv({ token: "secret" });
    const paths = ["/", "/log", "/qr"];
    const responses = await Promise.all(
      paths.map((path) => app.request(path, {}, env)),
    );
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
    }
  });

  it("rejects data routes without or with a wrong token", async () => {
    const env = createFakeEnv({ token: "secret" });
    const anonymous = await app.request("/status", {}, env);
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toEqual({ error: "unauthorized" });
    const wrong = await app.request(
      "/status",
      { headers: { authorization: "Bearer nope" } },
      env,
    );
    expect(wrong.status).toBe(401);
    const qr = await app.request("/qr.svg", {}, env);
    expect(qr.status).toBe(401);
  });

  it("accepts the matching token on data routes", async () => {
    const { stub, calls } = createFakeStub();
    const env = createFakeEnv({ stub, token: "secret" });
    const response = await app.request(
      "/status",
      { headers: { authorization: "Bearer secret" } },
      env,
    );
    expect(response.status).toBe(200);
    expect(calls[0]?.method).toBe("status");
  });

  it("allows data routes when no token is configured", async () => {
    const { stub } = createFakeStub();
    const env = createFakeEnv({ stub });
    const response = await app.request("/status", {}, env);
    expect(response.status).toBe(200);
  });
});
