// Retry backoff model: retries never exceed the configured cap, never fall
// below the first attempt (unless capped), and double per failure until the
// attempt clamp at ten.

import { getRetryDelayMs } from "../packages/chat-dob/src/core/connection-policy.ts";

type Failures = -1 | 0 | 1 | 2 | 3 | 4 | 9 | 10 | 11;
type BaseMs = 1 | 2 | 4;
type MaxMs = 2 | 4 | 8;

let failures: Failures = 0;
let baseMs: BaseMs = 1;
let maxMs: MaxMs = 4;
let delay = 1;

export const computeRetry = (f: Failures, base: BaseMs, max: MaxMs) => {
  failures = f;
  baseMs = base;
  maxMs = max;
  delay = getRetryDelayMs({ failures: f, baseMs: base, maxMs: max });
};

const getDelayAt = (nextFailures: number) => {
  return getRetryDelayMs({
    failures: nextFailures,
    baseMs: baseMs,
    maxMs: maxMs,
  });
};

export const staysWithinCap = () => delay >= 0 && delay <= maxMs;

export const staysAtOrAboveFirstAttempt = () => {
  return delay >= Math.min(baseMs, maxMs);
};

export const clampsEarlyFailuresToFirstAttempt = () => {
  if (failures > 1) return true;
  return delay === Math.min(maxMs, baseMs);
};

export const neverDecreasesWithMoreFailures = () => {
  return getDelayAt(failures + 1) >= delay;
};

export const doublesUntilCapped = () => {
  if (failures < 1 || failures >= 10 || delay >= maxMs) return true;
  return getDelayAt(failures + 1) === delay * 2;
};
