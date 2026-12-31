import { DatabaseSync } from "node:sqlite";

import type { ISql, ISqlRow } from "../src/core/sql.ts";

type IBinding = string | number | null;

const createBinding = (value: unknown): IBinding => {
  if (value === null || typeof value === "string") return value;
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  throw new TypeError(`unsupported sqlite binding: ${typeof value}`);
};

const createCursor = <T extends ISqlRow>(
  rows: T[],
  rowsWritten: number,
): SqlStorageCursor<T> => {
  let index = 0;
  // Tests only read through toArray(); the cursor is an abstract class in
  // workers-types, so the remaining members are stubs.
  return {
    toArray: () => rows,
    one: () => {
      const row = rows[0];
      if (!row) throw new Error("expected one row");
      return row;
    },
    next: () => {
      const value = rows[index];
      index += 1;
      return value === undefined
        ? { done: true, value: undefined }
        : { done: false, value };
    },
    raw: () => rows.map((row) => Object.values(row)).values(),
    columnNames: rows[0] ? Object.keys(rows[0]) : [],
    rowsRead: rows.length,
    rowsWritten,
    [Symbol.iterator]: () => rows[Symbol.iterator](),
  } as unknown as SqlStorageCursor<T>;
};

const isReadQuery = (query: string): boolean => {
  return /^\s*(?:select|with|pragma)\b/i.test(query);
};

export const createFakeSql = (): ISql => {
  const db = new DatabaseSync(":memory:");
  return {
    exec<T extends ISqlRow>(
      query: string,
      ...bindings: unknown[]
    ): SqlStorageCursor<T> {
      const params = bindings.map(createBinding);
      if (isReadQuery(query)) {
        const rows = db.prepare(query).all(...params) as T[];
        return createCursor(rows, 0);
      }
      const result = db.prepare(query).run(...params);
      return createCursor<T>([], Number(result.changes));
    },
  };
};
