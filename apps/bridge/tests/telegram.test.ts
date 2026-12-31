import { describe, expect, it } from "bun:test";

import { createApp } from "../src/app.ts";
import {
  createFakeEnv,
  createFakeStub,
  createFakeTgStub,
  createStatus,
} from "./fake-env.ts";

const app = createApp();

const postJson = async ({
  env,
  path,
  body,
}: {
  env: ReturnType<typeof createFakeEnv>;
  path: string;
  body: unknown;
}) => {
  return app.request(
    path,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    env,
  );
};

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
    expect(status.status).toBe(503);
    expect(await status.json()).toEqual({
      error: "telegram driver not configured",
    });
    const login = await app.request("/telegram/login/status", {}, env);
    expect(login.status).toBe(404);
    expect(await login.json()).toEqual({
      error: "telegram driver not configured",
    });
  });

  it("exposes telegram routes alongside the default wa driver", async () => {
    const { stub: tgStub } = createFakeTgStub();
    const env = createFakeEnv({ tgStub });
    const response = await app.request("/telegram/login/status", {}, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ phase: "qr" });
  });
});

describe("per-request driver selection", () => {
  it("selects the TG stub through the driver header", async () => {
    const wa = createFakeStub({
      status: () => Promise.resolve(createStatus({ driver: "whatsapp" })),
    });
    const tg = createFakeTgStub({
      status: () => Promise.resolve(createStatus({ driver: "telegram" })),
    });
    const env = createFakeEnv({
      driver: "wa",
      stub: wa.stub,
      tgStub: tg.stub,
    });
    const tagged = { headers: { "x-chat-dob-driver": "tg" } };
    const asTg = await app.request("/status", tagged, env);
    expect(await asTg.json()).toMatchObject({ driver: "telegram" });
    const asWa = await app.request("/status", {}, env);
    expect(await asWa.json()).toMatchObject({ driver: "whatsapp" });
    await app.request("/chats?limit=5", tagged, env);
    await app.request("/chats?limit=5", {}, env);
    expect(tg.calls.map((call) => call.method)).toEqual(["chats"]);
    expect(wa.calls.map((call) => call.method)).toEqual(["chats"]);
  });

  it("selects the TG stub through the driver query", async () => {
    const wa = createFakeStub();
    const tg = createFakeTgStub();
    const env = createFakeEnv({ stub: wa.stub, tgStub: tg.stub });
    const response = await app.request("/status?driver=tg", {}, env);
    expect(response.status).toBe(200);
    const started = await postJson({
      env,
      path: "/start?driver=tg",
      body: {},
    });
    expect(started.status).toBe(200);
    expect(tg.calls.map((call) => call.method)).toEqual(["status", "start"]);
    expect(wa.calls).toEqual([]);
  });

  it("rejects an unknown driver", async () => {
    const env = createFakeEnv({ tgStub: createFakeTgStub().stub });
    const response = await app.request(
      "/status",
      { headers: { "x-chat-dob-driver": "signal" } },
      env,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid driver" });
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

  it("imports a GramJS session string and rejects empty input", async () => {
    const { stub: tgStub, calls } = createFakeTgStub();
    const env = createFakeEnv({ driver: "tg", tgStub });
    const ok = await postJson({
      env,
      path: "/telegram/session/import",
      body: { session: "1abcdefghij" },
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ phase: "done", paired: true });
    expect(calls).toEqual([
      { method: "importSession", args: { session: "1abcdefghij" } },
    ]);
    const bad = await postJson({
      env,
      path: "/telegram/session/import",
      body: { session: "  " },
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "invalid input" });
  });

  it("creates a group and validates the title", async () => {
    const { stub: tgStub, calls } = createFakeTgStub();
    const env = createFakeEnv({ driver: "tg", tgStub });
    const created = await postJson({
      env,
      path: "/telegram/group",
      body: { title: "  chat-dob e2e  ", description: " bridge test " },
    });
    expect(created.status).toBe(200);
    expect(await created.json()).toMatchObject({
      chat: "tg:-100123",
      title: "chat-dob e2e",
      kind: "supergroup",
    });
    expect(calls).toEqual([
      {
        method: "createGroup",
        args: { title: "chat-dob e2e", description: "bridge test" },
      },
    ]);
    const bad = await postJson({ env, path: "/telegram/group", body: {} });
    expect(bad.status).toBe(400);
    const tooLong = await postJson({
      env,
      path: "/telegram/group",
      body: { title: "x".repeat(129) },
    });
    expect(tooLong.status).toBe(400);
  });

  it("validates and proxies media sends", async () => {
    const { stub: tgStub, calls } = createFakeTgStub();
    const env = createFakeEnv({ driver: "tg", tgStub });
    const input = {
      to: "tg:-100123",
      kind: "photo",
      fileName: "pic.png",
      mime: "image/png",
      dataBase64: "aGVsbG8=",
      caption: "hello",
    };
    const sent = await postJson({
      env,
      path: "/telegram/media/send",
      body: input,
    });
    expect(sent.status).toBe(200);
    expect(await sent.json()).toEqual({ id: "media-out-1" });
    expect(calls[0]).toEqual({ method: "sendMedia", args: input });
    const badKind = await postJson({
      env,
      path: "/telegram/media/send",
      body: { ...input, kind: "sticker" },
    });
    expect(badKind.status).toBe(400);
    const noData = await postJson({
      env,
      path: "/telegram/media/send",
      body: { ...input, dataBase64: "" },
    });
    expect(noData.status).toBe(400);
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
