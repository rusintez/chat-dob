import { describe, expect, it } from "bun:test";

import { createApp } from "../src/routes.ts";
import { createFakeEnv, createFakeTgStub, createStatus } from "./fake-env.ts";

const app = createApp();

async function postJson({
  env,
  path,
  body,
}: {
  env: ReturnType<typeof createFakeEnv>;
  path: string;
  body: unknown;
}): Promise<Response> {
  return app.request(
    path,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    env,
  );
}

describe("telegram driver selection", () => {
  it("routes generic calls to the TG_SYNC stub when BRIDGE_DRIVER=tg", async () => {
    const { stub: tgStub } = createFakeTgStub({
      status: () => Promise.resolve(createStatus({ driver: "tg" })),
    });
    const env = createFakeEnv({ driver: "tg", tgStub });
    const response = await app.request("/status", {}, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ driver: "tg" });
  });

  it("returns a clear error when TG_SYNC is missing", async () => {
    const env = createFakeEnv({ driver: "tg" });
    const status = await app.request("/status", {}, env);
    expect(status.status).toBe(500);
    const login = await app.request("/telegram/login/status", {}, env);
    expect(login.status).toBe(404);
    expect(await login.json()).toEqual({
      error: "telegram driver not configured",
    });
  });

  it("does not expose telegram routes for a wa deployment", async () => {
    const { stub: tgStub } = createFakeTgStub();
    const env = createFakeEnv({ tgStub });
    const response = await app.request("/telegram/login/status", {}, env);
    expect(response.status).toBe(404);
  });
});

describe("telegram login routes", () => {
  it("proxies status, qr and relogin", async () => {
    const { stub: tgStub, calls } = createFakeTgStub();
    const env = createFakeEnv({ driver: "tg", tgStub });
    const status = await app.request("/telegram/login/status", {}, env);
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({
      phase: "qr",
      qrSvg: "<svg></svg>",
    });
    const qr = await postJson({ env, path: "/telegram/login/qr", body: {} });
    expect(qr.status).toBe(200);
    const relogin = await postJson({
      env,
      path: "/telegram/relogin",
      body: {},
    });
    expect(relogin.status).toBe(200);
    expect(calls.map((call) => call.method)).toEqual([
      "loginStatus",
      "loginQr",
      "relogin",
    ]);
  });

  it("validates and proxies phone, code and password", async () => {
    const { stub: tgStub, calls } = createFakeTgStub();
    const env = createFakeEnv({ driver: "tg", tgStub });
    const phone = await postJson({
      env,
      path: "/telegram/login/phone",
      body: { phone: "+15551234567" },
    });
    expect(phone.status).toBe(200);
    const code = await postJson({
      env,
      path: "/telegram/login/code",
      body: { code: "12345" },
    });
    expect(code.status).toBe(200);
    const password = await postJson({
      env,
      path: "/telegram/login/password",
      body: { password: "s3cret pass" },
    });
    expect(password.status).toBe(200);
    expect(calls.map((call) => [call.method, call.args])).toEqual([
      ["loginPhone", { phone: "+15551234567" }],
      ["loginCode", { code: "12345" }],
      ["loginPassword", { password: "s3cret pass" }],
    ]);
    const invalid = await postJson({
      env,
      path: "/telegram/login/phone",
      body: { phone: "" },
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "invalid input" });
  });

  it("decodes bounded telegram media", async () => {
    const { stub: tgStub, calls } = createFakeTgStub();
    const env = createFakeEnv({ driver: "tg", tgStub });
    const response = await app.request(
      "/telegram/media?chat=tg%3A42&id=7",
      {},
      env,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("content-length")).toBe("3");
    expect(await response.text()).toBe("abc");
    expect(calls[0]?.method).toBe("downloadMedia");
    expect(calls[0]?.args).toEqual({ chat: "tg:42", id: "7" });
    const missing = await app.request("/telegram/media?chat=tg%3A42", {}, env);
    expect(missing.status).toBe(400);
  });
});
