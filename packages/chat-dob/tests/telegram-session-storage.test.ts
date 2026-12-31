import { describe, expect, it } from "bun:test";

import { createTgSessionStorage } from "../src/telegram/session-storage.ts";
import { createFakeSql } from "./fake-sql.ts";

const createBytes = (...values: number[]): Uint8Array => {
  return new Uint8Array(values);
};

describe("telegram session storage", () => {
  it("roundtrips kv values and deletes them", async () => {
    const sql = createFakeSql();
    const storage = createTgSessionStorage({ sql });
    await storage.kv.set("alpha", createBytes(1, 2, 3));
    expect(Array.from((await storage.kv.get("alpha")) ?? [])).toEqual([
      1, 2, 3,
    ]);
    expect(await storage.kv.get("missing")).toBeNull();
    await storage.kv.set("alpha", createBytes(9));
    expect(Array.from((await storage.kv.get("alpha")) ?? [])).toEqual([9]);
    await storage.kv.delete("alpha");
    expect(await storage.kv.get("alpha")).toBeNull();
    await storage.kv.set("one", createBytes(1));
    await storage.kv.set("two", createBytes(2));
    await storage.kv.deleteAll();
    expect(await storage.kv.get("one")).toBeNull();
    expect(await storage.kv.get("two")).toBeNull();
  });

  it("roundtrips auth keys and temp keys", async () => {
    const sql = createFakeSql();
    const storage = createTgSessionStorage({ sql });
    expect(storage.hasAuthKey()).toBe(false);
    await storage.authKeys.set(2, createBytes(4, 5));
    expect(storage.hasAuthKey()).toBe(true);
    expect(Array.from((await storage.authKeys.get(2)) ?? [])).toEqual([4, 5]);
    expect(await storage.authKeys.get(3)).toBeNull();
    await storage.authKeys.set(2, null);
    expect(await storage.authKeys.get(2)).toBeNull();
    expect(storage.hasAuthKey()).toBe(false);

    await storage.authKeys.setTemp(2, 1, createBytes(7), 100);
    expect(
      Array.from((await storage.authKeys.getTemp(2, 1, 99)) ?? []),
    ).toEqual([7]);
    expect(await storage.authKeys.getTemp(2, 1, 100)).toBeNull();
    await storage.authKeys.setTemp(2, 1, null, 0);
    expect(await storage.authKeys.getTemp(2, 1, 0)).toBeNull();

    await storage.authKeys.set(1, createBytes(1));
    await storage.authKeys.setTemp(1, 0, createBytes(2), 500);
    await storage.authKeys.deleteByDc(1);
    expect(await storage.authKeys.get(1)).toBeNull();
    expect(await storage.authKeys.getTemp(1, 0, 0)).toBeNull();

    await storage.authKeys.set(2, createBytes(3));
    await storage.authKeys.deleteAll();
    expect(await storage.authKeys.get(2)).toBeNull();
  });

  it("caches peers and lookups by username or phone", async () => {
    const sql = createFakeSql();
    const storage = createTgSessionStorage({ sql });
    await storage.peers.store({
      id: 42,
      accessHash: "12345",
      isMin: false,
      usernames: ["Dana", "dana_bot"],
      updated: 1700,
      phone: "+15550001",
      complete: createBytes(8, 9),
    });
    const byId = await storage.peers.getById(42);
    expect(byId?.id).toBe(42);
    expect(byId?.accessHash).toBe("12345");
    expect(byId?.isMin).toBe(false);
    expect(byId?.usernames).toEqual(["dana", "dana_bot"]);
    expect(byId?.phone).toBe("+15550001");
    expect(Array.from(byId?.complete ?? [])).toEqual([8, 9]);
    expect((await storage.peers.getByUsername("DANA"))?.id).toBe(42);
    expect(await storage.peers.getByUsername("nobody")).toBeNull();
    expect((await storage.peers.getByPhone("+15550001"))?.id).toBe(42);
    expect(await storage.peers.getByPhone("+10000")).toBeNull();

    await storage.peers.store({
      id: 7,
      accessHash: "1",
      isMin: true,
      usernames: [],
      updated: 1,
      complete: createBytes(1),
    });
    const minPeer = await storage.peers.getById(7);
    expect(minPeer?.isMin).toBe(true);
    expect(minPeer?.phone).toBeUndefined();
    expect(await storage.peers.getByUsername("dana")).not.toBeNull();
    await storage.peers.deleteAll();
    expect(await storage.peers.getById(42)).toBeNull();
  });

  it("stores reference messages and deletes them", async () => {
    const sql = createFakeSql();
    const storage = createTgSessionStorage({ sql });
    await storage.refMessages.store(1, 10, 5);
    await storage.refMessages.store(1, 10, 7);
    expect(await storage.refMessages.getByPeer(1)).toEqual([10, 7]);
    await storage.refMessages.delete(10, [7]);
    expect(await storage.refMessages.getByPeer(1)).toEqual([10, 5]);
    await storage.refMessages.deleteByPeer(1);
    expect(await storage.refMessages.getByPeer(1)).toBeNull();
    await storage.refMessages.store(2, 20, 1);
    await storage.refMessages.deleteAll();
    expect(await storage.refMessages.getByPeer(2)).toBeNull();
  });

  it("persists over the same sql across adapter instances and wipes", async () => {
    const sql = createFakeSql();
    const first = createTgSessionStorage({ sql });
    await first.kv.set("session", createBytes(3, 1, 4));
    await first.authKeys.set(2, createBytes(6));
    await first.peers.store({
      id: 9,
      accessHash: "77",
      isMin: false,
      usernames: ["alice"],
      updated: 9,
      complete: createBytes(2),
    });

    const second = createTgSessionStorage({ sql });
    expect(Array.from((await second.kv.get("session")) ?? [])).toEqual([
      3, 1, 4,
    ]);
    expect(second.hasAuthKey()).toBe(true);
    expect((await second.peers.getById(9))?.accessHash).toBe("77");

    second.wipe();
    expect(await second.kv.get("session")).toBeNull();
    expect(second.hasAuthKey()).toBe(false);
    expect(await second.peers.getById(9)).toBeNull();
  });
});
