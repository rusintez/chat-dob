import { describe, expect, it } from "bun:test";

import { createApp } from "../src/routes.ts";
import {
  createFakeBucket,
  createFakeEnv,
  createFakeStub,
  createFakeTgStub,
  createMediaRow,
  createStatus,
} from "./fake-env.ts";

const app = createApp();
const TG_HEADER = { "x-chat-dob-driver": "tg" };

const post = (path: string, env: ReturnType<typeof createFakeEnv>) => {
  return app.request(
    path,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    },
    env,
  );
};

describe("driver-scoped api routes", () => {
  it("routes /api/whatsapp and /api/telegram by path", async () => {
    const wa = createFakeStub({
      status: () => Promise.resolve(createStatus({ driver: "whatsapp" })),
    });
    const tg = createFakeTgStub({
      status: () => Promise.resolve(createStatus({ driver: "telegram" })),
    });
    const env = createFakeEnv({
      driver: "tg",
      stub: wa.stub,
      tgStub: tg.stub,
    });
    const waStatus = await app.request(
      "/api/whatsapp/status",
      { headers: TG_HEADER },
      env,
    );
    expect(waStatus.status).toBe(200);
    expect(await waStatus.json()).toMatchObject({ driver: "whatsapp" });
    const tgStatus = await app.request("/api/telegram/status", {}, env);
    expect(tgStatus.status).toBe(200);
    expect(await tgStatus.json()).toMatchObject({ driver: "telegram" });
  });

  it("routes pair and signout to the namespaced driver", async () => {
    const wa = createFakeStub();
    const tg = createFakeTgStub();
    const env = createFakeEnv({ stub: wa.stub, tgStub: tg.stub });
    expect((await post("/api/whatsapp/pair", env)).status).toBe(200);
    expect((await app.request("/api/whatsapp/pair", {}, env)).status).toBe(200);
    expect((await post("/api/whatsapp/signout", env)).status).toBe(200);
    expect((await app.request("/api/telegram/pair", {}, env)).status).toBe(200);
    expect((await post("/api/telegram/pair", env)).status).toBe(200);
    expect(wa.calls.map((call) => call.method)).toEqual([
      "start",
      "status",
      "logout",
    ]);
    expect(tg.calls.map((call) => call.method)).toEqual([
      "loginStatus",
      "loginQr",
    ]);
  });

  it("exposes telegram extras and media under /api/telegram", async () => {
    const tg = createFakeTgStub();
    const env = createFakeEnv({ tgStub: tg.stub });
    const login = await app.request("/api/telegram/login/status", {}, env);
    expect(login.status).toBe(200);
    const media = await app.request(
      "/api/telegram/media/file?chat=tg%3A42&id=7",
      {},
      env,
    );
    expect(media.status).toBe(200);
    expect(await media.text()).toBe("abc");
    const sent = await app.request(
      "/api/telegram/send",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ to: "tg:42", text: "hi" }),
      },
      env,
    );
    expect(sent.status).toBe(200);
    expect(tg.calls.map((call) => call.method)).toEqual([
      "loginStatus",
      "downloadMedia",
      "send",
    ]);
  });

  it("streams whatsapp media from r2 and renders a qr per driver", async () => {
    const wa = createFakeStub({
      status: () => Promise.resolve(createStatus({ qr: "2@abc" })),
      getMediaRow: () => Promise.resolve(createMediaRow({ r2Key: "k" })),
    });
    const tg = createFakeTgStub();
    const env = createFakeEnv({
      stub: wa.stub,
      tgStub: tg.stub,
      bucket: createFakeBucket({
        k: { bytes: "png", contentType: "image/png" },
      }),
    });
    const file = await app.request(
      "/api/whatsapp/media/file?chat=c&id=m",
      {},
      env,
    );
    expect(file.status).toBe(200);
    expect(await file.text()).toBe("png");
    const waQr = await app.request("/api/whatsapp/qr.svg", {}, env);
    expect(waQr.status).toBe(200);
    expect(await waQr.text()).toContain("<svg");
    const tgQr = await app.request("/api/telegram/qr.svg", {}, env);
    expect(tgQr.status).toBe(200);
    expect(await tgQr.text()).toBe("<svg></svg>");
  });

  it("rejects unknown driver namespaces and keeps auth", async () => {
    const env = createFakeEnv({
      token: "secret",
      tgStub: createFakeTgStub().stub,
    });
    const unknown = await app.request(
      "/api/signal/status",
      { headers: { authorization: "Bearer secret" } },
      env,
    );
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: "unknown driver" });
    const guarded = await app.request("/api/whatsapp/status", {}, env);
    expect(guarded.status).toBe(401);
  });
});
