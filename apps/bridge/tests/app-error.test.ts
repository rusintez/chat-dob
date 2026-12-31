import { describe, expect, it } from "bun:test";

import { createApp } from "../src/app.ts";
import { createFakeEnv, createFakeStub } from "./fake-env.ts";

const app = createApp();

describe("app error boundary", () => {
  it("maps unexpected failures behind 500 internal error", async () => {
    const original = console.error;
    console.error = () => undefined;
    try {
      const { stub } = createFakeStub({
        status: () => Promise.reject("boom"),
      });
      const response = await app.request(
        "/status",
        {},
        createFakeEnv({ stub }),
      );
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: "internal error" });
    } finally {
      console.error = original;
    }
  });
});
