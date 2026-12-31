import type { IBridgeClient } from "../core/client.ts";
import type { ISql } from "../core/sql.ts";
import type { IBridgeEventsPage } from "../core/types.ts";

const CURSOR_KEY = "cursor";

export type ICreateBridgeInboxOptions = {
  readonly sql: ISql;
};

export type IBridgeInboxPollOptions = {
  readonly client: IBridgeClient;
  readonly limit?: number | undefined;
};

export type IBridgeInbox = {
  cursor(): number;
  poll(options: IBridgeInboxPollOptions): Promise<IBridgeEventsPage>;
  ack(cursor: number): void;
  reset(): void;
};

const parseCursor = (raw: string | undefined): number => {
  if (raw === undefined) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : 0;
};

const readCursor = (sql: ISql): number => {
  const rows = sql
    .exec<{ v: string }>("SELECT v FROM bridge_inbox WHERE k = ?", CURSOR_KEY)
    .toArray();
  return parseCursor(rows[0]?.v);
};

const writeCursor = ({
  sql,
  cursor,
}: {
  readonly sql: ISql;
  readonly cursor: number;
}): void => {
  sql.exec(
    "INSERT OR REPLACE INTO bridge_inbox (k, v) VALUES (?, ?)",
    CURSOR_KEY,
    String(cursor),
  );
};

export const createBridgeInbox = ({
  sql,
}: ICreateBridgeInboxOptions): IBridgeInbox => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS bridge_inbox (k TEXT PRIMARY KEY, v TEXT)",
  );
  return {
    cursor: () => readCursor(sql),
    poll: ({ client, limit }) =>
      client.events({
        since: readCursor(sql),
        kinds: ["message"],
        ...(limit === undefined ? {} : { limit }),
      }),
    ack: (cursor: number) => writeCursor({ sql, cursor }),
    reset: () => {
      sql.exec("DELETE FROM bridge_inbox WHERE k = ?", CURSOR_KEY);
    },
  };
};
