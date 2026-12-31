import { describe, expect, it } from "bun:test";

import { BridgeHttpError, createBridgeClient } from "../src/core/client.ts";

type IRecordedCall = {
  readonly url: string;
  readonly init?: RequestInit | undefined;
};

const createStubFetch = (
  handler: (call: IRecordedCall) => Response | Promise<Response>,
) => {
  const calls: IRecordedCall[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { impl, calls };
};

const createJsonResponse = (body: unknown, status = 200) => {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
};

const createBrokenResponse = () => {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.error(new Error("broken body"));
      },
    }),
    { status: 502 },
  );
};

describe("createBridgeClient read routes", () => {
  it("calls every read endpoint with encoded queries", async () => {
    const { impl, calls } = createStubFetch(() => createJsonResponse([]));
    const client = createBridgeClient({
      baseUrl: "https://bridge.example/",
      fetchImpl: impl,
    });
    await client.status();
    await client.messages();
    await client.messages({ limit: 5, chat: "a b" });
    await client.chats();
    await client.chats(3);
    await client.events();
    await client.events({
      since: 0,
      limit: 1,
      kinds: ["message", "reaction"],
      chat: "c@x",
    });
    await client.eventLog();
    await client.eventLog(2);
    await client.media();
    await client.media({ limit: 4, chat: "c1" });
    await client.mediaStats();
    await client.listWebhooks();
    expect(calls.map((c) => c.url)).toEqual([
      "https://bridge.example/status",
      "https://bridge.example/messages",
      "https://bridge.example/messages?limit=5&chat=a%20b",
      "https://bridge.example/chats",
      "https://bridge.example/chats?limit=3",
      "https://bridge.example/events",
      "https://bridge.example/events?since=0&limit=1&kinds=message%2Creaction&chat=c%40x",
      "https://bridge.example/event-log",
      "https://bridge.example/event-log?limit=2",
      "https://bridge.example/media",
      "https://bridge.example/media?limit=4&chat=c1",
      "https://bridge.example/media/stats",
      "https://bridge.example/webhooks",
    ]);
    expect(calls.every((c) => c.init?.method === undefined)).toBe(true);
    expect(
      calls.every(
        (c) => new Headers(c.init?.headers).get("content-type") === null,
      ),
    ).toBe(true);
  });

  it("omits empty query values and keeps zero", async () => {
    const { impl, calls } = createStubFetch(() => createJsonResponse([]));
    const client = createBridgeClient({
      baseUrl: "https://b",
      fetchImpl: impl,
    });
    await client.messages({ limit: 0, chat: "" });
    await client.messages({ chat: null });
    await client.events({ kinds: [] });
    await client.media({ chat: null });
    expect(calls.map((c) => c.url)).toEqual([
      "https://b/messages?limit=0",
      "https://b/messages",
      "https://b/events",
      "https://b/media",
    ]);
  });
});

describe("createBridgeClient write routes", () => {
  it("posts every mutating endpoint as JSON", async () => {
    const { impl, calls } = createStubFetch(() =>
      createJsonResponse({ ok: true }),
    );
    const client = createBridgeClient({
      baseUrl: "https://b",
      fetchImpl: impl,
    });
    expect(await client.start()).toEqual({ ok: true } as never);
    await client.stop();
    await client.logout();
    await client.send({ to: "c1", text: "hi" });
    await client.edit({ to: "c1", id: "m1", text: "edit" });
    await client.deleteMessage({ to: "c1", id: "m1" });
    await client.react({ to: "c1", id: "m1", emoji: null });
    await client.markRead({ to: "c1" });
    await client.typing({ to: "c1", on: true });
    await client.subscribe({
      url: "https://hook",
      secret: "s",
      kinds: ["message"],
    });
    await client.unsubscribe("h1");
    expect(calls.map((c) => c.url)).toEqual([
      "https://b/start",
      "https://b/stop",
      "https://b/logout",
      "https://b/send",
      "https://b/edit",
      "https://b/delete",
      "https://b/react",
      "https://b/read",
      "https://b/typing",
      "https://b/webhooks",
      "https://b/webhooks/delete",
    ]);
    expect(calls.every((c) => c.init?.method === "POST")).toBe(true);
    expect(calls.map((c) => JSON.parse(String(c.init?.body)))).toEqual([
      {},
      {},
      {},
      { to: "c1", text: "hi" },
      { to: "c1", id: "m1", text: "edit" },
      { to: "c1", id: "m1" },
      { to: "c1", id: "m1", emoji: null },
      { to: "c1" },
      { to: "c1", on: true },
      { url: "https://hook", secret: "s", kinds: ["message"] },
      { id: "h1" },
    ]);
    expect(
      calls.every(
        (c) =>
          new Headers(c.init?.headers).get("content-type") ===
          "application/json",
      ),
    ).toBe(true);
  });
});

describe("createBridgeClient headers and base URL", () => {
  it("sends authorization and driver headers when configured", async () => {
    const { impl, calls } = createStubFetch(() => createJsonResponse({}));
    const client = createBridgeClient({
      baseUrl: "https://b/",
      token: "tok",
      driver: "wa",
      fetchImpl: impl,
    });
    await client.status();
    await client.stop();
    expect(calls.map((c) => c.url)).toEqual([
      "https://b/status",
      "https://b/stop",
    ]);
    for (const call of calls) {
      const headers = new Headers(call.init?.headers);
      expect(headers.get("authorization")).toBe("Bearer tok");
      expect(headers.get("x-chat-dob-driver")).toBe("wa");
    }
    expect(new Headers(calls[0]?.init?.headers).get("content-type")).toBeNull();
    expect(new Headers(calls[1]?.init?.headers).get("content-type")).toBe(
      "application/json",
    );
  });

  it("omits optional headers when not configured", async () => {
    const { impl, calls } = createStubFetch(() => createJsonResponse({}));
    const client = createBridgeClient({
      baseUrl: "https://b",
      fetchImpl: impl,
    });
    await client.status();
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("x-chat-dob-driver")).toBeNull();
  });

  it("strips trailing slashes from the base URL", async () => {
    const { impl, calls } = createStubFetch(() => createJsonResponse({}));
    const client = createBridgeClient({
      baseUrl: "https://b///",
      fetchImpl: impl,
    });
    await client.status();
    expect(calls[0]?.url).toBe("https://b/status");
  });
});

describe("createBridgeClient media files", () => {
  it("streams media files as raw responses with encoded query", async () => {
    const { impl, calls } = createStubFetch(
      () => new Response("bytes", { status: 200 }),
    );
    const client = createBridgeClient({
      baseUrl: "https://b",
      token: "tok",
      fetchImpl: impl,
    });
    const response = await client.mediaFile({ chat: "c 1", id: "m@1" });
    expect(await response.text()).toBe("bytes");
    expect(calls[0]?.url).toBe("https://b/media/file?chat=c%201&id=m%401");
    expect(calls[0]?.init?.method).toBeUndefined();
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get("authorization")).toBe("Bearer tok");
    expect(headers.get("content-type")).toBeNull();
  });
});

describe("createBridgeClient errors", () => {
  it("throws BridgeHttpError with status, path, and body", async () => {
    const { impl } = createStubFetch(() =>
      createJsonResponse({ error: "bad" }, 404),
    );
    const client = createBridgeClient({
      baseUrl: "https://b",
      fetchImpl: impl,
    });
    let caught: BridgeHttpError | null = null;
    try {
      await client.send({ to: "c", text: "hi" });
    } catch (error) {
      caught = error as BridgeHttpError;
    }
    expect(caught).toBeInstanceOf(BridgeHttpError);
    expect(caught?.name).toBe("BridgeHttpError");
    expect(caught?.status).toBe(404);
    expect(caught?.path).toBe("/send");
    expect(caught?.body).toContain("bad");
    expect(caught?.message).toBe("bridge request failed (404) /send");
  });

  it("falls back to an empty body when reading it fails", async () => {
    const { impl } = createStubFetch(() => createBrokenResponse());
    const client = createBridgeClient({
      baseUrl: "https://b",
      fetchImpl: impl,
    });
    let caught: BridgeHttpError | null = null;
    try {
      await client.status();
    } catch (error) {
      caught = error as BridgeHttpError;
    }
    expect(caught).toBeInstanceOf(BridgeHttpError);
    expect(caught?.status).toBe(502);
    expect(caught?.body).toBe("");
    expect(caught?.path).toBe("/status");
  });
});
