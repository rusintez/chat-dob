import type { ISql } from "../core/sql.ts";
import { getMessageRow, isOutbound } from "../core/store.ts";

/**
 * Whether a message id belongs to the linked account (`fromMe`) so edit,
 * delete, react and read calls can address it. Stored message rows win; ids
 * recorded by send() cover echoes that have not arrived yet.
 */
export const isOwnTarget = ({
  sql,
  chat,
  id,
}: {
  sql: ISql;
  chat: string;
  id: string;
}): boolean => {
  const row = getMessageRow({ sql, chat, id });
  if (row) return row.fromMe;
  return isOutbound({ sql, chat, id });
};
