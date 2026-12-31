import { describe, expect, it } from "bun:test";

import { flushWebhooks, getWebhookRetryDelayMs } from "../src/core/delivery.ts";
import { signWebhook, verifyWebhook } from "../src/core/hmac.ts";
import {
  createWebhook,
  initBridgeSchema,
  insertEvents,
  listWebhooks,
} from "../src/core/store.ts";
import { createFakeSql } from "./fake-sql.ts";

describe("webhook hmac", () => {
  it("signs and verifies a body", async () => {
    const signature = await signWebhook({ secret: "top", body: "{}" });
    expect(signature.startsWith("sha256=")).toBe(true);
    expect(await verifyWebhook({ secret: "top", body: "{}", signature })).toBe(
      true,
    );
    expect(await verifyWebhook({ secret: "nope", body: "{}", signature })).toBe(
      false,
    );
    expect(
      await verifyWebhook({ secret: "top", body: "{}", signature: null }),
    ).toBe(false);
    expect(
      await verifyWebhook({
        secret: "top",
        body: "{}",
        signature: "sha256=00",
      }),
    ).toBe(false);
  });
});

describe("flushWebhooks", () => {
  it("delivers new events with a valid signature and advances the cursor", async () => {
    const sql = createFakeSql();
    initBridgeSchema(sql);
    createWebhook({
      sql,
      id: "h1",
      url: "https://example.com/hook",
      secret: "secret",
      kinds: [],
    });
    insertEvents({
      sql,
      events: [
        {
          ts: 1,
          kind: "message",
          chat: "c",
          sender: "s",
          summary: "one",
          payload: { id: "m1" },
        },
        {
          ts: 2,
          kind: "message",
          chat: "c",
          sender: "s",
          summary: "two",
          payload: { id: "m2" },
        },
      ],
    });
    let capturedBody = "";
    let capturedSig: string | null = null;
    const fakeFetch = (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      capturedBody = String(init?.body ?? "");
      capturedSig = new Headers(init?.headers).get("x-chat-dob-signature");
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    const delivered = await flushWebhooks({
      sql,
      bridgeId: "default",
      driver: "wa",
      fetchImpl: fakeFetch,
      now: 1000,
    });
    expect(delivered).toBe(2);
    expect(
      await verifyWebhook({
        secret: "secret",
        body: capturedBody,
        signature: capturedSig,
      }),
    ).toBe(true);
    expect(JSON.parse(capturedBody)).toMatchObject({
      bridgeId: "default",
      driver: "wa",
      events: [{ seq: 1 }, { seq: 2 }],
    });
    expect(listWebhooks({ sql })[0]?.cursor).toBe(2);
    const second = await flushWebhooks({
      sql,
      bridgeId: "default",
      driver: "wa",
      fetchImpl: fakeFetch,
      now: 1001,
    });
    expect(second).toBe(0);
  });

  it("keeps the cursor and backs off after a failure", async () => {
    const sql = createFakeSql();
    initBridgeSchema(sql);
    createWebhook({
      sql,
      id: "h1",
      url: "https://example.com/hook",
      secret: "s",
      kinds: ["message"],
    });
    insertEvents({
      sql,
      events: [
        {
          ts: 1,
          kind: "message",
          chat: "c",
          sender: "s",
          summary: "one",
          payload: { id: "m1" },
        },
      ],
    });
    const failing = (async () =>
      new Response("nope", { status: 500 })) as unknown as typeof fetch;
    await flushWebhooks({
      sql,
      bridgeId: "default",
      driver: "wa",
      fetchImpl: failing,
      now: 1000,
    });
    const hook = listWebhooks({ sql })[0];
    expect(hook?.cursor).toBe(0);
    expect(hook?.attempts).toBe(1);
    expect(hook?.lastError).toBe("HTTP 500");
    expect(hook?.nextAttemptAt).toBe(1000 + getWebhookRetryDelayMs(1));
  });

  it("only delivers subscribed kinds", async () => {
    const sql = createFakeSql();
    initBridgeSchema(sql);
    createWebhook({
      sql,
      id: "h1",
      url: "https://example.com/hook",
      secret: "s",
      kinds: ["message"],
    });
    insertEvents({
      sql,
      events: [
        {
          ts: 1,
          kind: "connection",
          chat: null,
          sender: null,
          summary: "open",
        },
        {
          ts: 2,
          kind: "message",
          chat: "c",
          sender: "s",
          summary: "hi",
          payload: { id: "m1" },
        },
      ],
    });
    let seen: string[] = [];
    const fakeFetch = (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const batch = JSON.parse(String(init?.body)) as {
        events: { kind: string }[];
      };
      seen = batch.events.map((e) => e.kind);
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    await flushWebhooks({
      sql,
      bridgeId: "default",
      driver: "tg",
      fetchImpl: fakeFetch,
      now: 10,
    });
    expect(seen).toEqual(["message"]);
  });
});
