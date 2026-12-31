import type {
  IAuthKeysRepository,
  IKeyValueRepository,
  IPeersRepository,
  IReferenceMessagesRepository,
  IStorageDriver,
  ITelegramStorageProvider,
} from "@mtcute/web";

import type { ISql, ISqlRow } from "../core/sql.ts";
import { decodeBase64, encodeBase64 } from "./bytes.ts";

/**
 * mtcute session storage on Durable Object SQLite.
 *
 * Blobs are stored as base64 text so the same adapter works on workerd's
 * SQLite and on the in-memory test fake. Writes apply immediately, so the
 * mtcute driver needs no load/save hooks.
 */
const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS tg_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  `CREATE TABLE IF NOT EXISTS tg_auth_keys (
    dc INTEGER PRIMARY KEY,
    key TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tg_temp_keys (
    dc INTEGER NOT NULL,
    idx INTEGER NOT NULL,
    key TEXT NOT NULL,
    expires INTEGER NOT NULL,
    PRIMARY KEY (dc, idx)
  )`,
  `CREATE TABLE IF NOT EXISTS tg_peers (
    id INTEGER PRIMARY KEY,
    access_hash TEXT NOT NULL,
    is_min INTEGER NOT NULL,
    usernames TEXT NOT NULL,
    updated INTEGER NOT NULL,
    phone TEXT,
    complete TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tg_ref_messages (
    peer_id INTEGER NOT NULL,
    chat_id INTEGER NOT NULL,
    msg_id INTEGER NOT NULL,
    PRIMARY KEY (peer_id, chat_id, msg_id)
  )`,
];

const TABLES = [
  "tg_kv",
  "tg_auth_keys",
  "tg_temp_keys",
  "tg_peers",
  "tg_ref_messages",
];

type IBinding = string | number | null;

type ITgPeerRow = {
  id: number;
  access_hash: string;
  is_min: number;
  usernames: string;
  updated: number;
  phone: string | null;
  complete: string;
};

export type ITgSessionStorage = ITelegramStorageProvider & {
  /** Delete every session row (logout or a fresh QR attempt). */
  readonly wipe: () => void;
  /** Whether any permanent auth key is stored (session exists). */
  readonly hasAuthKey: () => boolean;
};

export const initTgSessionSchema = (sql: ISql): void => {
  for (const statement of SCHEMA) sql.exec<ISqlRow>(statement);
};

const readFirst = <T extends ISqlRow>(
  sql: ISql,
  query: string,
  ...bindings: IBinding[]
): T | null => {
  return sql.exec<T>(query, ...bindings).toArray()[0] ?? null;
};

const run = (sql: ISql, query: string, ...bindings: IBinding[]): void => {
  sql.exec<ISqlRow>(query, ...bindings).toArray();
};

const createKv = (sql: ISql): IKeyValueRepository => {
  return {
    set: (key, value) => {
      run(
        sql,
        "INSERT OR REPLACE INTO tg_kv (key, value) VALUES (?, ?)",
        key,
        encodeBase64(value),
      );
    },
    get: (key) => {
      const row = readFirst<{ value: string }>(
        sql,
        "SELECT value FROM tg_kv WHERE key = ?",
        key,
      );
      return row ? decodeBase64(row.value) : null;
    },
    delete: (key) => {
      run(sql, "DELETE FROM tg_kv WHERE key = ?", key);
    },
    deleteAll: () => {
      run(sql, "DELETE FROM tg_kv");
    },
  };
};

const setAuthKey = (sql: ISql, dc: number, key: Uint8Array | null): void => {
  if (!key) {
    run(sql, "DELETE FROM tg_auth_keys WHERE dc = ?", dc);
    return;
  }
  run(
    sql,
    "INSERT OR REPLACE INTO tg_auth_keys (dc, key) VALUES (?, ?)",
    dc,
    encodeBase64(key),
  );
};

const setTempAuthKey = (
  sql: ISql,
  dc: number,
  idx: number,
  key: Uint8Array | null,
  expires: number,
): void => {
  if (!key) {
    run(sql, "DELETE FROM tg_temp_keys WHERE dc = ? AND idx = ?", dc, idx);
    return;
  }
  run(
    sql,
    `INSERT OR REPLACE INTO tg_temp_keys (dc, idx, key, expires)
     VALUES (?, ?, ?, ?)`,
    dc,
    idx,
    encodeBase64(key),
    expires,
  );
};

const createAuthKeys = (sql: ISql): IAuthKeysRepository => {
  return {
    set: (dc, key) => setAuthKey(sql, dc, key),
    get: (dc) => {
      const row = readFirst<{ key: string }>(
        sql,
        "SELECT key FROM tg_auth_keys WHERE dc = ?",
        dc,
      );
      return row ? decodeBase64(row.key) : null;
    },
    setTemp: (dc, idx, key, expires) =>
      setTempAuthKey(sql, dc, idx, key, expires),
    getTemp: (dc, idx, now) => {
      const row = readFirst<{ key: string }>(
        sql,
        `SELECT key FROM tg_temp_keys
         WHERE dc = ? AND idx = ? AND expires > ?`,
        dc,
        idx,
        now,
      );
      return row ? decodeBase64(row.key) : null;
    },
    deleteByDc: (dc) => {
      run(sql, "DELETE FROM tg_auth_keys WHERE dc = ?", dc);
      run(sql, "DELETE FROM tg_temp_keys WHERE dc = ?", dc);
    },
    deleteAll: () => {
      run(sql, "DELETE FROM tg_auth_keys");
      run(sql, "DELETE FROM tg_temp_keys");
    },
  };
};

const parseUsernames = (value: string): string[] => {
  return value.split(" ").filter((name) => name.length > 0);
};

const formatUsernames = (usernames: readonly string[]): string => {
  const names = usernames.map((name) => name.toLowerCase()).join(" ");
  return names.length > 0 ? ` ${names} ` : "";
};

const mapPeerInfo = (
  row: ITgPeerRow | null,
): IPeersRepository.PeerInfo | null => {
  if (!row) return null;
  const base = {
    id: Number(row.id),
    accessHash: String(row.access_hash),
    isMin: Number(row.is_min) === 1,
    usernames: parseUsernames(String(row.usernames)),
    updated: Number(row.updated),
    complete: decodeBase64(String(row.complete)),
  };
  if (row.phone === null) return base;
  return { ...base, phone: String(row.phone) };
};

const createPeers = (sql: ISql): IPeersRepository => {
  return {
    store: (peer) => {
      run(
        sql,
        `INSERT OR REPLACE INTO tg_peers
         (id, access_hash, is_min, usernames, updated, phone, complete)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        peer.id,
        peer.accessHash,
        peer.isMin ? 1 : 0,
        formatUsernames(peer.usernames),
        peer.updated,
        peer.phone ?? null,
        encodeBase64(peer.complete),
      );
    },
    getById: (id) => {
      const row = readFirst<ITgPeerRow>(
        sql,
        "SELECT * FROM tg_peers WHERE id = ?",
        id,
      );
      return mapPeerInfo(row);
    },
    getByUsername: (username) => {
      const row = readFirst<ITgPeerRow>(
        sql,
        "SELECT * FROM tg_peers WHERE is_min = 0 AND instr(usernames, ?) > 0",
        ` ${username.toLowerCase()} `,
      );
      return mapPeerInfo(row);
    },
    getByPhone: (phone) => {
      const row = readFirst<ITgPeerRow>(
        sql,
        "SELECT * FROM tg_peers WHERE is_min = 0 AND phone = ?",
        phone,
      );
      return mapPeerInfo(row);
    },
    deleteAll: () => {
      run(sql, "DELETE FROM tg_peers");
    },
  };
};

const createRefMessages = (sql: ISql): IReferenceMessagesRepository => {
  return {
    store: (peerId, chatId, msgId) => {
      run(
        sql,
        `INSERT OR REPLACE INTO tg_ref_messages (peer_id, chat_id, msg_id)
         VALUES (?, ?, ?)`,
        peerId,
        chatId,
        msgId,
      );
    },
    getByPeer: (peerId) => {
      const row = readFirst<{ chat_id: number; msg_id: number }>(
        sql,
        `SELECT chat_id, msg_id FROM tg_ref_messages
         WHERE peer_id = ? ORDER BY msg_id DESC LIMIT 1`,
        peerId,
      );
      return row ? [Number(row.chat_id), Number(row.msg_id)] : null;
    },
    delete: (chatId, msgIds) => {
      for (const msgId of msgIds) {
        run(
          sql,
          "DELETE FROM tg_ref_messages WHERE chat_id = ? AND msg_id = ?",
          chatId,
          msgId,
        );
      }
    },
    deleteByPeer: (peerId) => {
      run(sql, "DELETE FROM tg_ref_messages WHERE peer_id = ?", peerId);
    },
    deleteAll: () => {
      run(sql, "DELETE FROM tg_ref_messages");
    },
  };
};

export const createTgSessionStorage = ({
  sql,
}: {
  sql: ISql;
}): ITgSessionStorage => {
  initTgSessionSchema(sql);
  const kv = createKv(sql);
  const authKeys = createAuthKeys(sql);
  const peers = createPeers(sql);
  const refMessages = createRefMessages(sql);
  const driver: IStorageDriver = {};
  const wipe = (): void => {
    for (const table of TABLES) run(sql, `DELETE FROM ${table}`);
  };
  const hasAuthKey = (): boolean =>
    readFirst<{ found: number }>(
      sql,
      "SELECT 1 AS found FROM tg_auth_keys LIMIT 1",
    ) !== null;
  return { driver, kv, authKeys, peers, refMessages, wipe, hasAuthKey };
};
