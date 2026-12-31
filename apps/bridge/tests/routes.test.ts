import { describe, expect, it } from "bun:test";

import { resolveBridgeId, type IEnv } from "../src/env.ts";
import { createApp } from "../src/routes.ts";
import {
  createFakeBucket,
  createFakeEnv,
  createFakeStub,
  createMediaRow,
  createStatus,
  createWebhookRow,
} from "./fake-env.ts";

const app = createApp();
const JSON_HEADERS = { "content-type": "application/json" };

const postJson = ({
  path,
  body,
  env,
  headers = {},
}: {
  readonly path: string;
  readonly body: unknown;
  readonly env: IEnv;
  readonly headers?: Record<string, string>;
}) => {
  return app.request(
    path,
    {
      method: "POST",
      headers: { ...JSON_HEADERS, ...headers },
      body: JSON.stringify(body),
    },
    env,
  );
};

const createNamedError = (name: string, message: string): Error => {
  const error = new Error(message);
  error.name = name;
  return error;
};

describe("bridge identity", () => {
  it("defaults the bridge id to default", () => {
    expect(resolveBridgeId(createFakeEnv())).toBe("default");
    expect(resolveBridgeId(createFakeEnv({ bridgeId: " team " }))).toBe("team");
  });
});

describe("message command routes", () => {
  it("proxies /send to the stub", async () => {
    const { stub, calls } = createFakeStub();
    const response = await postJson({
      path: "/send",
      body: { to: "chat-1", text: "hello" },
      env: createFakeEnv({ stub }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: "out-1" });
    expect(calls).toEqual([
      { method: "send", args: { to: "chat-1", text: "hello" } },
    ]);
  });

  it("rejects bad /send bodies with 400 and does not call the stub", async () => {
    const { stub, calls } = createFakeStub();
    const env = createFakeEnv({ stub });
    const badJson = await app.request(
      "/send",
      { method: "POST", headers: JSON_HEADERS, body: "{" },
      env,
    );
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toEqual({ error: "invalid json" });
    const missingText = await postJson({
      path: "/send",
      body: { to: "chat-1" },
      env,
    });
    expect(missingText.status).toBe(400);
    expect(await missingText.json()).toEqual({ error: "invalid input" });
    const blankTo = await postJson({
      path: "/send",
      body: { to: "  ", text: "hello" },
      env,
    });
    expect(blankTo.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("proxies edit, delete, react, read, and typing", async () => {
    const { stub, calls } = createFakeStub();
    const env = createFakeEnv({ stub });
    expect(
      (
        await postJson({
          path: "/edit",
          body: { to: "c", id: "m", text: "new" },
          env,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await postJson({
          path: "/delete",
          body: { to: "c", id: "m" },
          env,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await postJson({
          path: "/react",
          body: { to: "c", id: "m", emoji: "ok" },
          env,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await postJson({
          path: "/read",
          body: { to: "c", id: null },
          env,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await postJson({
          path: "/typing",
          body: { to: "c", on: true },
          env,
        })
      ).status,
    ).toBe(200);
    expect(calls).toEqual([
      { method: "edit", args: { to: "c", id: "m", text: "new" } },
      { method: "deleteMessage", args: { to: "c", id: "m" } },
      { method: "react", args: { to: "c", id: "m", emoji: "ok" } },
      { method: "markRead", args: { to: "c", id: null } },
      { method: "typing", args: { to: "c", on: true } },
    ]);
  });
});

describe("read routes", () => {
  it("parses /events query parameters", async () => {
    const { stub, calls } = createFakeStub();
    const env = createFakeEnv({ stub });
    const response = await app.request(
      "/events?since=5&limit=10&kinds=message,connection&chat=chat-1",
      {},
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      events: [],
      cursor: 5,
      hasMore: false,
    });
    expect(calls).toEqual([
      {
        method: "events",
        args: {
          since: 5,
          limit: 10,
          kinds: ["message", "connection"],
          chat: "chat-1",
        },
      },
    ]);
  });

  it("applies defaults for /events", async () => {
    const { stub, calls } = createFakeStub();
    const response = await app.request("/events", {}, createFakeEnv({ stub }));
    expect(response.status).toBe(200);
    expect(calls).toEqual([
      {
        method: "events",
        args: {
          since: 0,
          limit: 200,
          kinds: undefined,
          chat: null,
        },
      },
    ]);
  });

  it("proxies messages, chats, event-log, media and stats", async () => {
    const { stub, calls } = createFakeStub();
    const env = createFakeEnv({ stub });
    await app.request("/messages?limit=5&chat=chat-1", {}, env);
    await app.request("/chats?limit=7", {}, env);
    await app.request("/event-log?limit=3", {}, env);
    await app.request("/media?chat=chat-1", {}, env);
    await app.request("/media/stats", {}, env);
    expect(calls).toEqual([
      { method: "messages", args: { limit: 5, chat: "chat-1" } },
      { method: "chats", args: 7 },
      { method: "eventLog", args: 3 },
      { method: "media", args: { limit: 50, chat: "chat-1" } },
      { method: "mediaStats", args: undefined },
    ]);
  });
});

describe("webhook routes", () => {
  it("lists, creates and deletes webhooks", async () => {
    const { stub, calls } = createFakeStub({
      listWebhooks: async () => [createWebhookRow()],
    });
    const env = createFakeEnv({ stub });
    const list = await app.request("/webhooks", {}, env);
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual([createWebhookRow()]);
    const created = await postJson({
      path: "/webhooks",
      body: {
        url: "https://example.com/hook",
        secret: "s3cret",
        kinds: ["message"],
      },
      env,
    });
    expect(created.status).toBe(200);
    const deleted = await postJson({
      path: "/webhooks/delete",
      body: { id: "wh-1" },
      env,
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true });
    expect(calls).toEqual([
      {
        method: "subscribe",
        args: {
          url: "https://example.com/hook",
          secret: "s3cret",
          kinds: ["message"],
        },
      },
      { method: "unsubscribe", args: "wh-1" },
    ]);
  });

  it("rejects an invalid webhook body", async () => {
    const { stub, calls } = createFakeStub();
    const response = await postJson({
      path: "/webhooks",
      body: { url: "ftp://example.com", secret: "s" },
      env: createFakeEnv({ stub }),
    });
    expect(response.status).toBe(400);
    expect(calls).toEqual([]);
  });
});

describe("rpc error mapping", () => {
  it("maps unsupported errors to 501 by name or message", async () => {
    const byName = createFakeStub({
      send: () =>
        Promise.reject(
          createNamedError(
            "BridgeUnsupportedError",
            "bridge driver does not support send",
          ),
        ),
    });
    const response = await postJson({
      path: "/send",
      body: { to: "c", text: "hi" },
      env: createFakeEnv({ stub: byName.stub }),
    });
    expect(response.status).toBe(501);
    expect(await response.json()).toEqual({ error: "unsupported" });
    const byMessage = createFakeStub({
      edit: () =>
        Promise.reject(new Error("bridge driver does not support edit")),
    });
    const edit = await postJson({
      path: "/edit",
      body: { to: "c", id: "m", text: "hi" },
      env: createFakeEnv({ stub: byMessage.stub }),
    });
    expect(edit.status).toBe(501);
  });

  it("maps connection errors to 503", async () => {
    const { stub } = createFakeStub({
      send: () => Promise.reject(new Error("socket not open")),
    });
    const response = await postJson({
      path: "/send",
      body: { to: "c", text: "hi" },
      env: createFakeEnv({ stub }),
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "bridge unavailable" });
  });

  it("hides unexpected error messages and stacks behind 500", async () => {
    const { stub } = createFakeStub({
      status: () => Promise.reject(new Error("secret body text")),
    });
    const response = await app.request("/status", {}, createFakeEnv({ stub }));
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: "internal error" });
    expect(text).not.toContain("secret body text");
    expect(text).not.toContain("at ");
  });
});

describe("media routes", () => {
  it("streams a stored media object with headers", async () => {
    const row = createMediaRow();
    const recorded: unknown[] = [];
    const { stub } = createFakeStub({
      getMediaRow: async (args) => {
        recorded.push(args);
        return args.id === row.messageId ? row : null;
      },
    });
    const env = createFakeEnv({
      stub,
      bucket: createFakeBucket({
        "media/chat-1/msg-1.png": { bytes: "abc", contentType: "image/png" },
      }),
    });
    const response = await app.request(
      "/media/file?chat=chat-1&id=msg-1",
      {},
      env,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("content-length")).toBe("3");
    expect(response.headers.get("content-disposition")).toBe(
      'inline; filename="photo.png"',
    );
    expect(await response.text()).toBe("abc");
    expect(recorded).toEqual([{ chat: "chat-1", id: "msg-1" }]);
  });

  it("returns 404 when the row or object or readiness is missing", async () => {
    const pending = createMediaRow({ status: "pending", r2Key: null });
    const missingKey = createMediaRow({
      messageId: "msg-2",
      r2Key: "missing-key",
    });
    const { stub } = createFakeStub({
      getMediaRow: async (args) => {
        if (args.id === "msg-1") return pending;
        if (args.id === "msg-2") return missingKey;
        return null;
      },
    });
    const env = createFakeEnv({ stub, bucket: createFakeBucket({}) });
    const notFound = await app.request(
      "/media/file?chat=chat-1&id=nope",
      {},
      env,
    );
    expect(notFound.status).toBe(404);
    expect(await notFound.json()).toEqual({ error: "not found" });
    const notReady = await app.request(
      "/media/file?chat=chat-1&id=msg-1",
      {},
      env,
    );
    expect(notReady.status).toBe(404);
    expect(await notReady.json()).toEqual({ error: "media not ready" });
    const missing = await app.request(
      "/media/file?chat=chat-1&id=msg-2",
      {},
      env,
    );
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "object missing" });
  });

  it("validates the media file query", async () => {
    const response = await app.request(
      "/media/file?chat=chat-1",
      {},
      createFakeEnv(),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "chat and id are required",
    });
  });

  it("proxies drain and retry with clamped limits", async () => {
    const { stub, calls } = createFakeStub();
    const env = createFakeEnv({ stub });
    const drain = await postJson({
      path: "/media/drain",
      body: { limit: 25 },
      env,
    });
    expect(drain.status).toBe(200);
    expect(await drain.json()).toEqual({ queued: 2 });
    const retry = await app.request("/media/retry", { method: "POST" }, env);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ retried: 1 });
    const bad = await postJson({
      path: "/media/drain",
      body: { limit: "x" },
      env,
    });
    expect(bad.status).toBe(400);
    expect(calls).toEqual([
      { method: "drainMedia", args: 25 },
      { method: "retryMedia", args: 10 },
    ]);
  });
});

describe("qr route", () => {
  it("renders an SVG when the status has a QR string", async () => {
    const { stub } = createFakeStub({
      status: async () => createStatus({ qr: "2@abcdef" }),
    });
    const response = await app.request("/qr.svg", {}, createFakeEnv({ stub }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("image/svg+xml");
    const body = await response.text();
    expect(body).toContain("<svg");
  });

  it("returns 404 when no QR is available", async () => {
    const response = await app.request("/qr.svg", {}, createFakeEnv());
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "no QR code available" });
  });
});

describe("html shells", () => {
  it("does not embed status, messages, or secrets in the pages", async () => {
    const { stub } = createFakeStub({
      status: async () => createStatus({ qr: "2@secret-qr" }),
    });
    const env = createFakeEnv({ stub, token: "top-secret" });
    const paths = ["/", "/log?chat=chat-1", "/qr"];
    const responses = await Promise.all(
      paths.map((path) => app.request(path, {}, env)),
    );
    const htmls = await Promise.all(responses.map((page) => page.text()));
    for (const response of responses) expect(response.status).toBe(200);
    for (const html of htmls) {
      expect(html).toContain('id="token"');
      expect(html).not.toContain("whatsapp");
      expect(html).not.toContain("secret-qr");
      expect(html).not.toContain("chat-1");
      expect(html).not.toContain("top-secret");
      expect(html).not.toContain("Bearer top-secret");
    }
  });

  it("sets no-store on responses", async () => {
    const response = await app.request("/log", {}, createFakeEnv());
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
