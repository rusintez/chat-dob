import { describeError } from "./connection-policy.ts";
import { signWebhook } from "./hmac.ts";
import type { ISql } from "./sql.ts";
import {
  getWebhookSecret,
  listEventsPage,
  listWebhooks,
  updateWebhookDelivery,
} from "./store.ts";
import type { IBridgeWebhookBatch, IBridgeWebhookRow } from "./types.ts";

export const WEBHOOK_SIGNATURE_HEADER = "x-chat-dob-signature";
export const WEBHOOK_BATCH_LIMIT = 100;
const WEBHOOK_TIMEOUT_MS = 10_000;
const MAX_BACKOFF_MS = 15 * 60_000;

export type IFetchLike = typeof fetch;

export type IDeliveryResult = {
  readonly ok: boolean;
  readonly status: number | null;
  readonly error: string | null;
};

type IDeliverOutcome = {
  readonly delivered: number;
};

const createFailure = (
  status: number | null,
  error: string,
): IDeliveryResult => {
  return { ok: false, status, error };
};

export const deliverWebhookBatch = async ({
  url,
  secret,
  batch,
  fetchImpl = fetch,
}: {
  url: string;
  secret: string;
  batch: IBridgeWebhookBatch;
  fetchImpl?: IFetchLike | undefined;
}): Promise<IDeliveryResult> => {
  const body = JSON.stringify(batch);
  const signature = await signWebhook({ secret, body });
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [WEBHOOK_SIGNATURE_HEADER]: signature,
        "user-agent": "chat-dob",
      },
      body,
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
    if (!response.ok) {
      return createFailure(response.status, `HTTP ${response.status}`);
    }
    return { ok: true, status: response.status, error: null };
  } catch (error) {
    return createFailure(null, describeError(error));
  }
};

export const getWebhookRetryDelayMs = (attempts: number): number => {
  const exponent = Math.max(0, Math.min(attempts, 10));
  return Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** exponent);
};

const isDue = (hook: IBridgeWebhookRow, now: number): boolean => {
  return hook.nextAttemptAt === null || hook.nextAttemptAt <= now;
};

type IDeliveryConfig = {
  readonly sql: ISql;
  readonly bridgeId: string;
  readonly driver: string;
  readonly fetchImpl: IFetchLike;
  readonly now: number;
};

const markDelivered = ({
  sql,
  id,
  cursor,
  now,
}: {
  sql: ISql;
  id: string;
  cursor: number;
  now: number;
}): void => {
  updateWebhookDelivery({
    sql,
    id,
    delivery: {
      cursor,
      attempts: 0,
      nextAttemptAt: null,
      lastAttemptAt: now,
      lastError: null,
    },
  });
};

const markFailed = ({
  sql,
  hook,
  now,
  error,
}: {
  sql: ISql;
  hook: IBridgeWebhookRow;
  now: number;
  error: string | null;
}): void => {
  const attempts = hook.attempts + 1;
  updateWebhookDelivery({
    sql,
    id: hook.id,
    delivery: {
      cursor: hook.cursor,
      attempts,
      nextAttemptAt: now + getWebhookRetryDelayMs(attempts),
      lastAttemptAt: now,
      lastError: error,
    },
  });
};

const deliverToWebhook = async ({
  config,
  hook,
}: {
  config: IDeliveryConfig;
  hook: IBridgeWebhookRow;
}): Promise<IDeliverOutcome> => {
  const { sql, bridgeId, driver, fetchImpl, now } = config;
  const kinds = hook.kinds.length > 0 ? hook.kinds : undefined;
  const events = listEventsPage({
    sql,
    since: hook.cursor,
    limit: WEBHOOK_BATCH_LIMIT,
    kinds,
  });
  if (events.events.length === 0) return { delivered: 0 };
  const secret = getWebhookSecret({ sql, id: hook.id });
  if (!secret) return { delivered: 0 };
  const result = await deliverWebhookBatch({
    url: hook.url,
    secret,
    batch: { bridgeId, driver, events: events.events },
    fetchImpl,
  });
  if (!result.ok) {
    markFailed({ sql, hook, now, error: result.error });
    return { delivered: 0 };
  }
  markDelivered({ sql, id: hook.id, cursor: events.cursor, now });
  return { delivered: events.events.length };
};

export const flushWebhooks = async ({
  sql,
  bridgeId,
  driver,
  fetchImpl = fetch,
  now = Date.now(),
}: {
  sql: ISql;
  bridgeId: string;
  driver: string;
  fetchImpl?: IFetchLike | undefined;
  now?: number | undefined;
}): Promise<number> => {
  const config: IDeliveryConfig = { sql, bridgeId, driver, fetchImpl, now };
  const due = listWebhooks({ sql }).filter((hook) => isDue(hook, now));
  const outcomes = await Promise.all(
    due.map((hook) => deliverToWebhook({ config, hook })),
  );
  return outcomes.reduce((sum, outcome) => sum + outcome.delivered, 0);
};
