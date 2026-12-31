import { describe, expect, it } from "bun:test";

import { createSqliteAuthState } from "../src/whatsapp/auth-state.ts";
import { createFakeSql } from "./fake-sql.ts";

describe("createSqliteAuthState", () => {
  it("detects pairing state and round-trips credentials", async () => {
    const sql = createFakeSql();
    const auth = createSqliteAuthState(sql);
    expect(auth.isPaired()).toBe(false);

    auth.state.creds.me = { id: "123@s.whatsapp.net" };
    expect(auth.isPaired()).toBe(true);
    await auth.saveCreds();

    const reloaded = createSqliteAuthState(sql);
    expect(reloaded.isPaired()).toBe(true);
    expect(reloaded.state.creds.me?.id).toBe("123@s.whatsapp.net");
  });

  it("stores, reads, and deletes signal keys", async () => {
    const sql = createFakeSql();
    const auth = createSqliteAuthState(sql);
    await auth.state.keys.set({
      "lid-mapping": { lid: "123@s.whatsapp.net" },
      session: { "123:1": new Uint8Array([1, 2, 3]) },
    });

    const mapping = await auth.state.keys.get("lid-mapping", ["lid"]);
    expect(mapping["lid"]).toBe("123@s.whatsapp.net");
    const session = await auth.state.keys.get("session", ["123:1"]);
    expect(session["123:1"]).toBeDefined();
    expect(Buffer.from(session["123:1"] ?? [])).toEqual(Buffer.from([1, 2, 3]));

    await auth.state.keys.set({ session: { "123:1": null } });
    const gone = await auth.state.keys.get("session", ["123:1"]);
    expect(gone["123:1"]).toBeUndefined();
  });

  it("clears credentials in place", () => {
    const sql = createFakeSql();
    const auth = createSqliteAuthState(sql);
    auth.state.creds.me = { id: "123@s.whatsapp.net" };
    auth.clear();
    expect(auth.isPaired()).toBe(false);
    expect(auth.state.creds.me).toBeUndefined();

    const reloaded = createSqliteAuthState(sql);
    expect(reloaded.isPaired()).toBe(false);
  });
});
