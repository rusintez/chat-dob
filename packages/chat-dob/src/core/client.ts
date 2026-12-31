import { BRIDGE_DRIVER_HEADER, type IBridgeDriverChoice } from "./types.ts";
import type {
  IBridgeChatRow,
  IBridgeEventRow,
  IBridgeEventsPage,
  IBridgeMediaKindCount,
  IBridgeMediaRow,
  IBridgeMessageRow,
  IBridgeOk,
  IBridgeSendResult,
  IBridgeStatus,
  IBridgeSubscribeInput,
  IBridgeWebhookRow,
} from "./types.ts";

export class BridgeHttpError extends Error {
  readonly status: number;
  readonly path: string;
  readonly body: string;

  constructor(args: { status: number; path: string; body: string }) {
    super(`bridge request failed (${args.status}) ${args.path}`);
    this.name = "BridgeHttpError";
    this.status = args.status;
    this.path = args.path;
    this.body = args.body;
  }
}

export type IBridgeClient = {
  status(): Promise<IBridgeStatus>;
  start(): Promise<IBridgeStatus>;
  stop(): Promise<IBridgeStatus>;
  logout(): Promise<IBridgeStatus>;
  messages(args?: {
    limit?: number;
    chat?: string | null;
  }): Promise<IBridgeMessageRow[]>;
  chats(limit?: number): Promise<IBridgeChatRow[]>;
  events(args?: {
    since?: number;
    limit?: number;
    kinds?: readonly string[];
    chat?: string | null;
  }): Promise<IBridgeEventsPage>;
  eventLog(limit?: number): Promise<IBridgeEventRow[]>;
  send(args: { to: string; text: string }): Promise<IBridgeSendResult>;
  edit(args: {
    to: string;
    id: string;
    text: string;
  }): Promise<IBridgeSendResult>;
  deleteMessage(args: { to: string; id: string }): Promise<IBridgeOk>;
  react(args: {
    to: string;
    id: string;
    emoji: string | null;
  }): Promise<IBridgeOk>;
  markRead(args: { to: string; id?: string | null }): Promise<IBridgeOk>;
  typing(args: { to: string; on: boolean }): Promise<IBridgeOk>;
  media(args?: {
    limit?: number;
    chat?: string | null;
  }): Promise<IBridgeMediaRow[]>;
  mediaStats(): Promise<IBridgeMediaKindCount[]>;
  mediaFile(args: { chat: string; id: string }): Promise<Response>;
  listWebhooks(): Promise<IBridgeWebhookRow[]>;
  subscribe(args: IBridgeSubscribeInput): Promise<IBridgeWebhookRow>;
  unsubscribe(id: string): Promise<IBridgeOk>;
};

export type ICreateBridgeClientOptions = {
  readonly baseUrl: string;
  readonly token?: string | undefined;
  /** Choose a driver when the deployment exposes more than one. */
  readonly driver?: IBridgeDriverChoice | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
};

type IQueryValue = string | number | boolean | null | undefined;

const appendQuery = (
  path: string,
  query: Record<string, IQueryValue>,
): string => {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    parts.push(
      `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`,
    );
  }
  return parts.length === 0 ? path : `${path}?${parts.join("&")}`;
};

const ensureOk = async (
  response: Response,
  path: string,
): Promise<Response> => {
  if (response.ok) return response;
  const body = await response.text().catch(() => "");
  throw new BridgeHttpError({ status: response.status, path, body });
};

const createRequester = ({
  baseUrl,
  token,
  driver,
  fetchImpl,
}: {
  baseUrl: string;
  token: string | undefined;
  driver: IBridgeDriverChoice | undefined;
  fetchImpl: typeof fetch;
}) => {
  const root = baseUrl.replace(/\/+$/, "");
  const buildHeaders = (json: boolean): Headers => {
    const out = new Headers();
    if (json) out.set("content-type", "application/json");
    if (token) out.set("authorization", `Bearer ${token}`);
    if (driver) out.set(BRIDGE_DRIVER_HEADER, driver);
    return out;
  };
  const requestJson = async <T>(
    path: string,
    init?: RequestInit,
  ): Promise<T> => {
    const response = await ensureOk(
      await fetchImpl(`${root}${path}`, {
        ...init,
        headers: buildHeaders(init?.body !== undefined),
      }),
      path,
    );
    return (await response.json()) as T;
  };
  const postJson = <T>(path: string, body: unknown): Promise<T> =>
    requestJson<T>(path, { method: "POST", body: JSON.stringify(body) });
  const getRaw = async (path: string): Promise<Response> =>
    ensureOk(
      await fetchImpl(`${root}${path}`, { headers: buildHeaders(false) }),
      path,
    );
  return { requestJson, postJson, getRaw };
};

export const createBridgeClient = ({
  baseUrl,
  token,
  driver,
  fetchImpl = fetch,
}: ICreateBridgeClientOptions): IBridgeClient => {
  const req = createRequester({ baseUrl, token, driver, fetchImpl });
  return {
    status: () => req.requestJson<IBridgeStatus>("/status"),
    start: () => req.postJson<IBridgeStatus>("/start", {}),
    stop: () => req.postJson<IBridgeStatus>("/stop", {}),
    logout: () => req.postJson<IBridgeStatus>("/logout", {}),
    messages: (args = {}) =>
      req.requestJson<IBridgeMessageRow[]>(
        appendQuery("/messages", { limit: args.limit, chat: args.chat }),
      ),
    chats: (limit) =>
      req.requestJson<IBridgeChatRow[]>(appendQuery("/chats", { limit })),
    events: (args = {}) =>
      req.requestJson<IBridgeEventsPage>(
        appendQuery("/events", {
          since: args.since,
          limit: args.limit,
          kinds: args.kinds?.join(","),
          chat: args.chat,
        }),
      ),
    eventLog: (limit) =>
      req.requestJson<IBridgeEventRow[]>(appendQuery("/event-log", { limit })),
    send: (args) => req.postJson<IBridgeSendResult>("/send", args),
    edit: (args) => req.postJson<IBridgeSendResult>("/edit", args),
    deleteMessage: (args) => req.postJson<IBridgeOk>("/delete", args),
    react: (args) => req.postJson<IBridgeOk>("/react", args),
    markRead: (args) => req.postJson<IBridgeOk>("/read", args),
    typing: (args) => req.postJson<IBridgeOk>("/typing", args),
    media: (args = {}) =>
      req.requestJson<IBridgeMediaRow[]>(
        appendQuery("/media", { limit: args.limit, chat: args.chat }),
      ),
    mediaStats: () => req.requestJson<IBridgeMediaKindCount[]>("/media/stats"),
    mediaFile: (args) =>
      req.getRaw(appendQuery("/media/file", { chat: args.chat, id: args.id })),
    listWebhooks: () => req.requestJson<IBridgeWebhookRow[]>("/webhooks"),
    subscribe: (args) => req.postJson<IBridgeWebhookRow>("/webhooks", args),
    unsubscribe: (id) => req.postJson<IBridgeOk>("/webhooks/delete", { id }),
  };
};
