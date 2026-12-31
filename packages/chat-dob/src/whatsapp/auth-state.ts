import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataSet,
  type SignalDataTypeMap,
} from "baileys";

import type { ISql, ISqlRow } from "../core/sql.ts";

const AUTH_TABLE =
  "CREATE TABLE IF NOT EXISTS auth (k TEXT PRIMARY KEY, v TEXT NOT NULL)";

export type IWaAuthState = {
  readonly state: AuthenticationState;
  readonly saveCreds: () => Promise<void>;
  readonly clear: () => void;
  readonly isPaired: () => boolean;
};

const resetCreds = (creds: AuthenticationCreds): void => {
  for (const key of Object.keys(creds)) Reflect.deleteProperty(creds, key);
  Object.assign(creds, initAuthCreds());
};

const readValue = <T>({ sql, key }: { sql: ISql; key: string }): T | null => {
  const row = sql
    .exec<{ v: string }>("SELECT v FROM auth WHERE k = ?", key)
    .toArray()[0];
  return row ? (JSON.parse(row.v, BufferJSON.reviver) as T) : null;
};

const writeValue = ({
  sql,
  key,
  value,
}: {
  sql: ISql;
  key: string;
  value: unknown;
}): void => {
  const encoded = JSON.stringify(value, BufferJSON.replacer);
  if (encoded === undefined) return;
  sql.exec<ISqlRow>(
    "INSERT OR REPLACE INTO auth (k, v) VALUES (?, ?)",
    key,
    encoded,
  );
};

const removeValue = ({ sql, key }: { sql: ISql; key: string }): void => {
  sql.exec<ISqlRow>("DELETE FROM auth WHERE k = ?", key);
};

const readSignalKey = <T extends keyof SignalDataTypeMap>({
  sql,
  type,
  id,
}: {
  sql: ISql;
  type: T;
  id: string;
}): SignalDataTypeMap[T] | null => {
  const value = readValue<unknown>({ sql, key: `${type}-${id}` });
  if (value === null || value === undefined) return null;
  let parsed: unknown = value;
  if (type === "app-state-sync-key") {
    parsed = proto.Message.AppStateSyncKeyData.fromObject(
      value as proto.Message.IAppStateSyncKeyData,
    );
  }
  return parsed as SignalDataTypeMap[T];
};

const createKeyStore = (sql: ISql): AuthenticationState["keys"] => {
  return {
    get: async <T extends keyof SignalDataTypeMap>(
      type: T,
      ids: string[],
    ): Promise<{ [id: string]: SignalDataTypeMap[T] }> => {
      const data: { [id: string]: SignalDataTypeMap[T] } = {};
      for (const id of ids) {
        const value = readSignalKey({ sql, type, id });
        if (value !== null) data[id] = value;
      }
      return data;
    },
    set: async (data: SignalDataSet): Promise<void> => {
      for (const [type, entries] of Object.entries(data)) {
        if (!entries || typeof entries !== "object") continue;
        for (const [id, value] of Object.entries(
          entries as Record<string, unknown>,
        )) {
          const key = `${type}-${id}`;
          if (value === null || value === undefined) removeValue({ sql, key });
          else writeValue({ sql, key, value });
        }
      }
    },
  };
};

export const createSqliteAuthState = (sql: ISql): IWaAuthState => {
  sql.exec<ISqlRow>(AUTH_TABLE);
  const creds =
    readValue<AuthenticationCreds>({ sql, key: "creds" }) ?? initAuthCreds();
  const state: AuthenticationState = { creds, keys: createKeyStore(sql) };
  const saveCreds = async (): Promise<void> => {
    writeValue({ sql, key: "creds", value: creds });
  };
  const clear = (): void => {
    sql.exec<ISqlRow>("DELETE FROM auth");
    resetCreds(creds);
  };
  const isPaired = (): boolean =>
    Boolean(creds.me?.id && (creds.account || !creds.pairingCode));
  return { state, saveCreds, clear, isPaired };
};
