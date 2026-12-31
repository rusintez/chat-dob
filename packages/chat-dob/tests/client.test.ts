import { describe, expect, it } from "bun:test";

import { BridgeHttpError, createBridgeClient } from "../src/core/client.ts";

const createFakeFetch = (
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
) => {
  const calls: { url: string; init?: RequestInit | undefined }[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    const href =
      typeof url === "string"
        ? url
        : url instanceof URL
          ? url.toString()
          : url.url;
    calls.push({ url: href, init });
    return handler(href, init);
  }) as typeof fetch;
  return { impl, calls };
};

const createJsonResponse = (body: unknown, status = 200): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
};

describe("createBridgeClient", () => {
  it("builds typed URLs, sends auth, and parses JSON", async () => {
    const { impl, calls } = createFakeFetch(() =>
      createJsonResponse({ remaining: 3 }),
    );
    const client = createBridgeClient({
      baseUrl: "https://bridge.example/",
      token: "tok",
      fetchImpl: impl,
    });
    const page = await client.events({
      since: 5,
      limit: 10,
      kinds: ["message"],
      chat: "c@x",
    });
    expect(page).toEqual({ remaining: 3 } as never);
    expect(calls[0]?.url).toBe(
      "https://bridge.example/events?since=5&limit=10&kinds=message&chat=c%40x",
    );
    expect(new Headers(calls[0]?.init?.headers).get("authorization")).toBe(
      "Bearer tok",
    );
  });

  it("posts JSON payloads", async () => {
    const { impl, calls } = createFakeFetch(() =>
      createJsonResponse({ id: "m1" }),
    );
    const client = createBridgeClient({
      baseUrl: "https://b",
      fetchImpl: impl,
    });
    expect(await client.send({ to: "c", text: "hi" })).toEqual({ id: "m1" });
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      to: "c",
      text: "hi",
    });
    expect(new Headers(calls[0]?.init?.headers).get("content-type")).toBe(
      "application/json",
    );
  });

  it("throws BridgeHttpError with the response body", async () => {
    const { impl } = createFakeFetch(() =>
      createJsonResponse({ error: "not connected" }, 503),
    );
    const client = createBridgeClient({
      baseUrl: "https://b",
      fetchImpl: impl,
    });
    await expect(client.start()).rejects.toBeInstanceOf(BridgeHttpError);
    try {
      await client.start();
    } catch (error) {
      const httpError = error as BridgeHttpError;
      expect(httpError.status).toBe(503);
      expect(httpError.body).toContain("not connected");
    }
  });

  it("sends the driver selector header only when configured", async () => {
    const { impl, calls } = createFakeFetch(() => createJsonResponse({}));
    const tg = createBridgeClient({
      baseUrl: "https://b",
      driver: "tg",
      fetchImpl: impl,
    });
    const wa = createBridgeClient({ baseUrl: "https://b", fetchImpl: impl });
    await tg.status();
    await wa.status();
    expect(new Headers(calls[0]?.init?.headers).get("x-chat-dob-driver")).toBe(
      "tg",
    );
    expect(
      new Headers(calls[1]?.init?.headers).get("x-chat-dob-driver"),
    ).toBeNull();
  });

  it("returns the raw response for media files", async () => {
    const { impl } = createFakeFetch(
      () => new Response("bytes", { status: 200 }),
    );
    const client = createBridgeClient({
      baseUrl: "https://b",
      fetchImpl: impl,
    });
    const response = await client.mediaFile({ chat: "c", id: "m" });
    expect(await response.text()).toBe("bytes");
  });
});
