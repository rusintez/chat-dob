import { describe, expect, it } from "bun:test";
import { hc } from "hono/client";

import { createApp, type IAppType } from "../src/app.ts";
import {
  createFakeEnv,
  createFakeStub,
  createFakeTgStub,
  createStatus,
} from "./fake-env.ts";

const app = createApp();

const createClient = ({ env }: { env: ReturnType<typeof createFakeEnv> }) => {
  return hc<IAppType>("http://bridge.test", {
    fetch: (input: RequestInfo | URL, init?: RequestInit) => {
      const raw =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const url = new URL(raw);
      return Promise.resolve(
        app.request(`${url.pathname}${url.search}`, init, env),
      );
    },
  });
};

describe("typed hono client", () => {
  it("calls namespaced driver routes with inferred paths", async () => {
    const wa = createFakeStub({
      status: () => Promise.resolve(createStatus({ driver: "whatsapp" })),
    });
    const tg = createFakeTgStub({
      status: () => Promise.resolve(createStatus({ driver: "telegram" })),
    });
    const env = createFakeEnv({ stub: wa.stub, tgStub: tg.stub });
    const client = createClient({ env });
    const waStatus = await client.api.whatsapp.status.$get();
    expect(await waStatus.json()).toMatchObject({ driver: "whatsapp" });
    const tgStatus = await client.api.telegram.status.$get();
    expect(await tgStatus.json()).toMatchObject({ driver: "telegram" });
    const sent = await client.api.whatsapp.send.$post({
      json: { to: "chat-1", text: "hi" },
    });
    expect(sent.status).toBe(200);
  });
});
