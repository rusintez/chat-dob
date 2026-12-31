import type { ISql, ISqlRow } from "./sql.ts";
import type {
  IBridgeChatRow,
  IBridgeEventDraft,
  IBridgeEventRow,
  IBridgeEventsPage,
  IBridgeMediaCounts,
  IBridgeMediaDraft,
  IBridgeMediaJob,
  IBridgeMediaKind,
  IBridgeMediaKindCount,
  IBridgeMediaRow,
  IBridgeMediaStatus,
  IBridgeMediaStored,
  IBridgeMessageRow,
  IBridgeWebhookRow,
} from "./types.ts";

export const DEFAULT_MESSAGE_LIMIT = 50;
export const MAX_MESSAGE_LIMIT = 200;
export const DEFAULT_EVENT_LIMIT = 200;
export const MAX_EVENT_LIMIT = 1000;
const MAX_EVENT_ROWS = 2000;

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)",
  `CREATE TABLE IF NOT EXISTS messages (
    id TEXT NOT NULL,
    chat TEXT NOT NULL,
    ts INTEGER NOT NULL,
    from_me INTEGER NOT NULL,
    sender TEXT,
    kind TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (chat, id)
  )`,
  `CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    kind TEXT NOT NULL,
    chat TEXT,
    sender TEXT,
    summary TEXT NOT NULL,
    payload TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS chats (
    id TEXT PRIMARY KEY,
    name TEXT,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS media (
    chat TEXT NOT NULL,
    id TEXT NOT NULL,
    kind TEXT NOT NULL,
    from_me INTEGER NOT NULL DEFAULT 0,
    participant TEXT,
    mime TEXT,
    filename TEXT,
    media_key TEXT NOT NULL DEFAULT '',
    direct_path TEXT,
    url TEXT,
    size INTEGER,
    status TEXT NOT NULL DEFAULT 'pending',
    workflow_id TEXT,
    r2_key TEXT,
    error TEXT,
    ts INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (chat, id)
  )`,
  `CREATE TABLE IF NOT EXISTS webhooks (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    secret TEXT NOT NULL,
    kinds TEXT NOT NULL DEFAULT '[]',
    cursor INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER,
    last_attempt_at INTEGER,
    last_error TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS outbound (
    chat TEXT NOT NULL,
    id TEXT NOT NULL,
    ts INTEGER NOT NULL,
    PRIMARY KEY (chat, id)
  )`,
  "CREATE INDEX IF NOT EXISTS media_status_idx ON media (status, ts DESC)",
  "CREATE INDEX IF NOT EXISTS messages_ts_idx ON messages (ts DESC, id DESC)",
  "CREATE INDEX IF NOT EXISTS messages_chat_ts_idx ON messages (chat, ts DESC)",
];

type IStoredMessage = {
  id: string;
  chat: string;
  ts: number;
  from_me: number;
  sender: string | null;
  kind: string;
  body: string;
};

type IStoredChat = {
  id: string;
  name: string | null;
  last_ts: number;
  messages: number;
  preview: string | null;
};

type IStoredEvent = {
  seq: number;
  ts: number;
  kind: string;
  chat: string | null;
  sender: string | null;
  summary: string;
  payload: string | null;
};

type IStoredMediaRow = {
  chat: string;
  messageId: string;
  kind: IBridgeMediaKind;
  mime: string | null;
  fileName: string | null;
  size: number | null;
  status: IBridgeMediaStatus;
  workflowId: string | null;
  r2Key: string | null;
  error: string | null;
  ts: number;
  updatedAt: number;
};

type IStoredMediaRecord = IBridgeMediaJob & {
  from_me: number;
  participant: string | null;
};

type IStoredWebhook = {
  id: string;
  url: string;
  kinds: string;
  cursor: number;
  attempts: number;
  next_attempt_at: number | null;
  last_attempt_at: number | null;
  last_error: string | null;
  created_at: number;
};

const countTotalChanges = (sql: ISql): number => {
  const row = sql
    .exec<{ n: number }>("SELECT total_changes() AS n")
    .toArray()[0];
  return row?.n ?? 0;
};

export const clampLimit = (limit: number): number => {
  if (!Number.isFinite(limit)) return DEFAULT_MESSAGE_LIMIT;
  return Math.min(MAX_MESSAGE_LIMIT, Math.max(1, Math.floor(limit)));
};

export const clampEventLimit = (limit: number): number => {
  if (!Number.isFinite(limit)) return DEFAULT_EVENT_LIMIT;
  return Math.min(MAX_EVENT_LIMIT, Math.max(1, Math.floor(limit)));
};

export const initBridgeSchema = (sql: ISql): void => {
  for (const statement of SCHEMA) sql.exec<ISqlRow>(statement);
};

export const getMeta = ({
  sql,
  key,
}: {
  sql: ISql;
  key: string;
}): string | null => {
  const row = sql
    .exec<{ v: string }>("SELECT v FROM meta WHERE k = ?", key)
    .toArray()[0];
  return row?.v ?? null;
};

export const setMeta = ({
  sql,
  key,
  value,
}: {
  sql: ISql;
  key: string;
  value: string;
}): void => {
  sql
    .exec<ISqlRow>(
      "INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)",
      key,
      value,
    )
    .toArray();
};

export const setMetaIfChanged = ({
  sql,
  key,
  value,
}: {
  sql: ISql;
  key: string;
  value: string;
}): boolean => {
  if (getMeta({ sql, key }) === value) return false;
  setMeta({ sql, key, value });
  return true;
};

export const getMetaNumber = ({
  sql,
  key,
}: {
  sql: ISql;
  key: string;
}): number => {
  const value = Number(getMeta({ sql, key }) ?? 0);
  return Number.isFinite(value) ? value : 0;
};

export const getMetaNumberOrNull = ({
  sql,
  key,
}: {
  sql: ISql;
  key: string;
}): number | null => {
  const raw = getMeta({ sql, key });
  if (raw === null || raw === "") return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
};

export const bumpMeta = ({
  sql,
  key,
  by = 1,
}: {
  sql: ISql;
  key: string;
  by?: number;
}): number => {
  const next = getMetaNumber({ sql, key }) + by;
  setMeta({ sql, key, value: String(next) });
  return next;
};

export const insertMessages = ({
  sql,
  rows,
}: {
  sql: ISql;
  rows: readonly IBridgeMessageRow[];
}): number => {
  const before = countTotalChanges(sql);
  for (const row of rows) {
    const cursor = sql.exec<ISqlRow>(
      "INSERT OR IGNORE INTO messages (id, chat, ts, from_me, sender, kind, body) VALUES (?, ?, ?, ?, ?, ?, ?)",
      row.id,
      row.chat,
      row.ts,
      row.fromMe ? 1 : 0,
      row.sender,
      row.kind,
      row.body,
    );
    cursor.toArray();
  }
  return countTotalChanges(sql) - before;
};

const mapMessageRow = (row: IStoredMessage): IBridgeMessageRow => {
  return {
    id: row.id,
    chat: row.chat,
    ts: row.ts,
    fromMe: row.from_me === 1,
    sender: row.sender,
    kind: row.kind,
    body: row.body,
  };
};

export const getMessageRow = ({
  sql,
  chat,
  id,
}: {
  sql: ISql;
  chat: string;
  id: string;
}): IBridgeMessageRow | null => {
  const row = sql
    .exec<IStoredMessage>(
      "SELECT id, chat, ts, from_me, sender, kind, body FROM messages WHERE chat = ? AND id = ? LIMIT 1",
      chat,
      id,
    )
    .toArray()[0];
  return row ? mapMessageRow(row) : null;
};

export const updateMessageRow = ({
  sql,
  row,
}: {
  sql: ISql;
  row: IBridgeMessageRow;
}): void => {
  sql
    .exec<ISqlRow>(
      "UPDATE messages SET ts = ?, from_me = ?, sender = ?, kind = ?, body = ? WHERE chat = ? AND id = ?",
      row.ts,
      row.fromMe ? 1 : 0,
      row.sender,
      row.kind,
      row.body,
      row.chat,
      row.id,
    )
    .toArray();
};

export const deleteMessageRow = ({
  sql,
  chat,
  id,
}: {
  sql: ISql;
  chat: string;
  id: string;
}): void => {
  sql
    .exec<ISqlRow>("DELETE FROM messages WHERE chat = ? AND id = ?", chat, id)
    .toArray();
};

export const countMessages = (sql: ISql): number => {
  const row = sql
    .exec<{ n: number }>("SELECT COUNT(*) AS n FROM messages")
    .toArray()[0];
  return row?.n ?? 0;
};

export const listLatestMessages = ({
  sql,
  limit,
  chat,
}: {
  sql: ISql;
  limit: number;
  chat?: string | null | undefined;
}): IBridgeMessageRow[] => {
  const params: (string | number)[] = [];
  let query = "SELECT id, chat, ts, from_me, sender, kind, body FROM messages";
  if (chat) {
    query += " WHERE chat = ?";
    params.push(chat);
  }
  query += " ORDER BY ts DESC, id DESC LIMIT ?";
  params.push(clampLimit(limit));
  const rows = sql.exec<IStoredMessage>(query, ...params).toArray();
  return rows.map(mapMessageRow);
};

export const upsertChats = ({
  sql,
  chats,
}: {
  sql: ISql;
  chats: readonly { id: string; name: string | null }[];
}): void => {
  const now = Date.now();
  for (const chat of chats) {
    if (!chat.name) continue;
    sql
      .exec<ISqlRow>(
        `INSERT INTO chats (id, name, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name, updated_at = excluded.updated_at`,
        chat.id,
        chat.name,
        now,
      )
      .toArray();
  }
};

export const listChats = ({
  sql,
  limit,
}: {
  sql: ISql;
  limit: number;
}): IBridgeChatRow[] => {
  const rows = sql
    .exec<IStoredChat>(
      `SELECT m.chat AS id, c.name AS name, MAX(m.ts) AS last_ts,
              COUNT(*) AS messages,
              (SELECT body FROM messages m2 WHERE m2.chat = m.chat
               ORDER BY m2.ts DESC LIMIT 1) AS preview
       FROM messages m LEFT JOIN chats c ON c.id = m.chat
       GROUP BY m.chat ORDER BY last_ts DESC LIMIT ?`,
      Math.min(200, Math.max(1, Math.floor(limit))),
    )
    .toArray();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    lastTs: row.last_ts,
    messages: row.messages,
    preview: row.preview ?? "",
  }));
};

export const listRecentChats = ({
  sql,
  limit,
}: {
  sql: ISql;
  limit: number;
}): string[] => {
  return sql
    .exec<{ chat: string }>(
      "SELECT chat FROM messages GROUP BY chat ORDER BY MAX(ts) DESC LIMIT ?",
      Math.max(1, Math.floor(limit)),
    )
    .toArray()
    .map((row) => row.chat);
};

export const insertEvents = ({
  sql,
  events,
}: {
  sql: ISql;
  events: readonly IBridgeEventDraft[];
}): number => {
  for (const event of events) {
    const payload =
      event.payload === undefined ? null : JSON.stringify(event.payload);
    sql
      .exec<ISqlRow>(
        "INSERT INTO events (ts, kind, chat, sender, summary, payload) VALUES (?, ?, ?, ?, ?, ?)",
        event.ts,
        event.kind,
        event.chat,
        event.sender,
        event.summary,
        payload,
      )
      .toArray();
  }
  sql.exec<ISqlRow>(
    "DELETE FROM events WHERE seq <= (SELECT MAX(seq) FROM events) - ?",
    MAX_EVENT_ROWS,
  );
  return events.length;
};

const parsePayload = (raw: string | null): unknown => {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
};

const mapEventRow = (row: IStoredEvent): IBridgeEventRow => {
  return {
    seq: row.seq,
    ts: row.ts,
    kind: row.kind,
    chat: row.chat,
    sender: row.sender,
    summary: row.summary,
    payload: parsePayload(row.payload),
  };
};

export const listLatestEvents = ({
  sql,
  limit,
}: {
  sql: ISql;
  limit: number;
}): IBridgeEventRow[] => {
  return sql
    .exec<IStoredEvent>(
      "SELECT seq, ts, kind, chat, sender, summary, payload FROM events ORDER BY seq DESC LIMIT ?",
      clampEventLimit(limit),
    )
    .toArray()
    .map(mapEventRow);
};

const buildEventsQuery = ({
  since,
  chat,
  kinds,
  limit,
}: {
  since: number;
  chat?: string | null | undefined;
  kinds?: readonly string[] | undefined;
  limit: number;
}): { query: string; params: (string | number)[] } => {
  const params: (string | number)[] = [since];
  let query =
    "SELECT seq, ts, kind, chat, sender, summary, payload FROM events WHERE seq > ?";
  if (chat) {
    query += " AND chat = ?";
    params.push(chat);
  }
  const clean = (kinds ?? []).filter((kind) => kind.length > 0);
  if (clean.length > 0) {
    query += ` AND kind IN (${clean.map(() => "?").join(", ")})`;
    params.push(...clean);
  }
  query += " ORDER BY seq ASC LIMIT ?";
  params.push(limit);
  return { query, params };
};

export const listEventsPage = ({
  sql,
  since,
  limit,
  kinds,
  chat,
}: {
  sql: ISql;
  since: number;
  limit: number;
  kinds?: readonly string[] | undefined;
  chat?: string | null | undefined;
}): IBridgeEventsPage => {
  const capped = clampEventLimit(limit);
  const { query, params } = buildEventsQuery({
    since,
    chat,
    kinds,
    limit: capped + 1,
  });
  const rows = sql.exec<IStoredEvent>(query, ...params).toArray();
  const hasMore = rows.length > capped;
  const events = (hasMore ? rows.slice(0, capped) : rows).map(mapEventRow);
  const last = events[events.length - 1];
  return { events, cursor: last ? last.seq : since, hasMore };
};

export const recordOutbound = ({
  sql,
  chat,
  id,
}: {
  sql: ISql;
  chat: string;
  id: string;
}): void => {
  sql
    .exec<ISqlRow>(
      "INSERT OR REPLACE INTO outbound (chat, id, ts) VALUES (?, ?, ?)",
      chat,
      id,
      Date.now(),
    )
    .toArray();
};

export const isOutbound = ({
  sql,
  chat,
  id,
}: {
  sql: ISql;
  chat: string;
  id: string;
}): boolean => {
  const row = sql
    .exec<{ found: number }>(
      "SELECT 1 AS found FROM outbound WHERE chat = ? AND id = ? LIMIT 1",
      chat,
      id,
    )
    .toArray()[0];
  return row !== undefined;
};

export const insertMedia = ({
  sql,
  items,
}: {
  sql: ISql;
  items: readonly IBridgeMediaDraft[];
}): number => {
  const before = countTotalChanges(sql);
  const now = Date.now();
  for (const item of items) {
    sql
      .exec<ISqlRow>(
        `INSERT OR IGNORE INTO media
          (chat, id, kind, from_me, participant, mime, filename, media_key,
           direct_path, url, size, status, ts, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
        item.chat,
        item.messageId,
        item.kind,
        item.fromMe ? 1 : 0,
        item.participant,
        item.mime,
        item.fileName,
        item.mediaKey,
        item.directPath,
        item.url,
        item.size,
        item.ts,
        now,
      )
      .toArray();
  }
  return countTotalChanges(sql) - before;
};

export const listPendingMedia = ({
  sql,
  limit,
}: {
  sql: ISql;
  limit: number;
}): IBridgeMediaJob[] => {
  return sql
    .exec<IBridgeMediaJob>(
      `SELECT chat, id AS messageId, kind, media_key AS mediaKey,
              direct_path AS directPath, url, mime, filename AS fileName, size
       FROM media WHERE status = 'pending'
       ORDER BY ts DESC LIMIT ?`,
      Math.max(1, Math.floor(limit)),
    )
    .toArray();
};

export type IErroredMedia = {
  readonly chat: string;
  readonly messageId: string;
  readonly workflowId: string | null;
};

export const listErroredMedia = ({
  sql,
  limit,
}: {
  sql: ISql;
  limit: number;
}): IErroredMedia[] => {
  return sql
    .exec<IErroredMedia>(
      `SELECT chat, id AS messageId, workflow_id AS workflowId
       FROM media WHERE status = 'error'
       ORDER BY ts DESC LIMIT ?`,
      Math.max(1, Math.floor(limit)),
    )
    .toArray();
};

export const resetMediaError = ({
  sql,
  chat,
  id,
}: {
  sql: ISql;
  chat: string;
  id: string;
}): void => {
  sql
    .exec<ISqlRow>(
      "UPDATE media SET status = 'pending', workflow_id = NULL, error = NULL, updated_at = ? WHERE chat = ? AND id = ? AND status = 'error'",
      Date.now(),
      chat,
      id,
    )
    .toArray();
};

export const markMediaQueued = ({
  sql,
  chat,
  id,
  workflowId,
}: {
  sql: ISql;
  chat: string;
  id: string;
  workflowId: string;
}): void => {
  sql
    .exec<ISqlRow>(
      "UPDATE media SET status = 'running', workflow_id = ?, error = NULL, updated_at = ? WHERE chat = ? AND id = ? AND status = 'pending'",
      workflowId,
      Date.now(),
      chat,
      id,
    )
    .toArray();
};

export const markMediaDone = ({
  sql,
  chat,
  id,
  r2Key,
}: {
  sql: ISql;
  chat: string;
  id: string;
  r2Key: string;
}): void => {
  sql
    .exec<ISqlRow>(
      "UPDATE media SET status = 'done', r2_key = ?, error = NULL, updated_at = ? WHERE chat = ? AND id = ?",
      r2Key,
      Date.now(),
      chat,
      id,
    )
    .toArray();
};

export const markMediaError = ({
  sql,
  chat,
  id,
  error,
}: {
  sql: ISql;
  chat: string;
  id: string;
  error: string;
}): void => {
  sql
    .exec<ISqlRow>(
      "UPDATE media SET status = 'error', error = ?, updated_at = ? WHERE chat = ? AND id = ?",
      error.slice(0, 500),
      Date.now(),
      chat,
      id,
    )
    .toArray();
};

export const listMedia = ({
  sql,
  limit,
  chat,
}: {
  sql: ISql;
  limit: number;
  chat?: string | null | undefined;
}): IBridgeMediaRow[] => {
  const params: (string | number)[] = [];
  let query = `SELECT chat, id AS messageId, kind, mime, filename AS fileName,
    size, status, workflow_id AS workflowId, r2_key AS r2Key, error,
    ts, updated_at AS updatedAt FROM media`;
  if (chat) {
    query += " WHERE chat = ?";
    params.push(chat);
  }
  query += " ORDER BY ts DESC, id DESC LIMIT ?";
  params.push(Math.min(200, Math.max(1, Math.floor(limit))));
  return sql.exec<IStoredMediaRow>(query, ...params).toArray();
};

export const getMediaRow = ({
  sql,
  chat,
  id,
}: {
  sql: ISql;
  chat: string;
  id: string;
}): IBridgeMediaRow | null => {
  const row = sql
    .exec<IStoredMediaRow>(
      `SELECT chat, id AS messageId, kind, mime, filename AS fileName,
              size, status, workflow_id AS workflowId, r2_key AS r2Key,
              error, ts, updated_at AS updatedAt
       FROM media WHERE chat = ? AND id = ? LIMIT 1`,
      chat,
      id,
    )
    .toArray()[0];
  return row ?? null;
};

export const getMediaRecord = ({
  sql,
  chat,
  id,
}: {
  sql: ISql;
  chat: string;
  id: string;
}): IBridgeMediaStored | null => {
  const row = sql
    .exec<IStoredMediaRecord>(
      `SELECT chat, id AS messageId, kind, from_me, participant, mime,
              filename AS fileName, media_key AS mediaKey,
              direct_path AS directPath, url, size
       FROM media WHERE chat = ? AND id = ?`,
      chat,
      id,
    )
    .toArray()[0];
  if (!row) return null;
  return {
    chat: row.chat,
    messageId: row.messageId,
    kind: row.kind,
    fromMe: row.from_me === 1,
    participant: row.participant,
    mime: row.mime,
    fileName: row.fileName,
    mediaKey: row.mediaKey,
    directPath: row.directPath,
    url: row.url,
    size: row.size,
  };
};

export const updateMediaLocation = ({
  sql,
  chat,
  id,
  directPath,
  url,
}: {
  sql: ISql;
  chat: string;
  id: string;
  directPath: string | null;
  url: string | null;
}): void => {
  sql
    .exec<ISqlRow>(
      "UPDATE media SET direct_path = ?, url = ?, updated_at = ? WHERE chat = ? AND id = ?",
      directPath,
      url,
      Date.now(),
      chat,
      id,
    )
    .toArray();
};

export const getMediaCounts = (sql: ISql): IBridgeMediaCounts => {
  const rows = sql
    .exec<{ status: string; n: number }>(
      "SELECT status, COUNT(*) AS n FROM media GROUP BY status",
    )
    .toArray();
  const counts = { pending: 0, running: 0, done: 0, error: 0 };
  for (const row of rows) {
    if (row.status === "pending") counts.pending = row.n;
    else if (row.status === "running") counts.running = row.n;
    else if (row.status === "done") counts.done = row.n;
    else if (row.status === "error") counts.error = row.n;
  }
  return counts;
};

export const getMediaKindStats = (sql: ISql): IBridgeMediaKindCount[] => {
  return sql
    .exec<IBridgeMediaKindCount>(
      "SELECT kind, status, COUNT(*) AS n FROM media GROUP BY kind, status ORDER BY kind, status",
    )
    .toArray();
};

const mapWebhookRow = (row: IStoredWebhook): IBridgeWebhookRow => {
  return {
    id: row.id,
    url: row.url,
    kinds: parseKinds(row.kinds),
    cursor: row.cursor,
    attempts: row.attempts,
    nextAttemptAt: row.next_attempt_at,
    lastAttemptAt: row.last_attempt_at,
    lastError: row.last_error,
    createdAt: row.created_at,
  };
};

const parseKinds = (raw: string): string[] => {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is string => typeof value === "string");
  } catch {
    return [];
  }
};

export const createWebhook = ({
  sql,
  id,
  url,
  secret,
  kinds,
}: {
  sql: ISql;
  id: string;
  url: string;
  secret: string;
  kinds: readonly string[];
}): IBridgeWebhookRow => {
  const now = Date.now();
  sql
    .exec<ISqlRow>(
      "INSERT INTO webhooks (id, url, secret, kinds, created_at) VALUES (?, ?, ?, ?, ?)",
      id,
      url,
      secret,
      JSON.stringify(kinds),
      now,
    )
    .toArray();
  return {
    id,
    url,
    kinds,
    cursor: 0,
    attempts: 0,
    nextAttemptAt: null,
    lastAttemptAt: null,
    lastError: null,
    createdAt: now,
  };
};

export const listWebhooks = ({ sql }: { sql: ISql }): IBridgeWebhookRow[] => {
  return sql
    .exec<IStoredWebhook>(
      "SELECT id, url, kinds, cursor, attempts, next_attempt_at, last_attempt_at, last_error, created_at FROM webhooks ORDER BY created_at ASC",
    )
    .toArray()
    .map(mapWebhookRow);
};

export const getWebhookSecret = ({
  sql,
  id,
}: {
  sql: ISql;
  id: string;
}): string | null => {
  const row = sql
    .exec<{ secret: string }>("SELECT secret FROM webhooks WHERE id = ?", id)
    .toArray()[0];
  return row?.secret ?? null;
};

export const removeWebhook = ({
  sql,
  id,
}: {
  sql: ISql;
  id: string;
}): boolean => {
  const before = sql
    .exec<{ found: number }>("SELECT 1 AS found FROM webhooks WHERE id = ?", id)
    .toArray().length;
  sql.exec<ISqlRow>("DELETE FROM webhooks WHERE id = ?", id).toArray();
  return before > 0;
};

export type IWebhookDeliveryUpdate = {
  readonly cursor: number;
  readonly attempts: number;
  readonly nextAttemptAt: number | null;
  readonly lastAttemptAt: number;
  readonly lastError: string | null;
};

export const updateWebhookDelivery = ({
  sql,
  id,
  delivery,
}: {
  sql: ISql;
  id: string;
  delivery: IWebhookDeliveryUpdate;
}): void => {
  sql
    .exec<ISqlRow>(
      "UPDATE webhooks SET cursor = ?, attempts = ?, next_attempt_at = ?, last_attempt_at = ?, last_error = ? WHERE id = ?",
      delivery.cursor,
      delivery.attempts,
      delivery.nextAttemptAt,
      delivery.lastAttemptAt,
      delivery.lastError === null ? null : delivery.lastError.slice(0, 500),
      id,
    )
    .toArray();
};
