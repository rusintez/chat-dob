// Connection watchdog model: the alarm-driven supervisor reconnects stale open
// sockets and stuck connect attempts, and never reconnects healthy or
// non-connected phases.

import type { IBridgePhase } from "../packages/chat-dob/src/core/types.ts";
import { decideWatchdog } from "../packages/chat-dob/src/core/connection-policy.ts";

type Time = 0 | 1 | 2 | 3 | 4 | 5;
type InactivePhase = "stopped" | "pairing" | "reconnecting";

const STALE_OPEN_MS = 3;
const CONNECT_TIMEOUT_MS = 2;

let phase: IBridgePhase = "stopped";
let now: Time = 0;
let lastActivityAt: Time = 0;
let connectingSince: Time | null = null;

const getDecision = () => {
  return decideWatchdog({
    phase,
    now,
    lastActivityAt,
    connectingSince,
    staleOpenMs: STALE_OPEN_MS,
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
  });
};

const isTimeTravel = (to: Time) => to < now;

export const advanceClock = (to: Time) => {
  if (isTimeTravel(to)) return;
  now = to;
};

export const openSocket = (at: Time) => {
  if (isTimeTravel(at)) return;
  phase = "open";
  now = at;
  lastActivityAt = at;
  connectingSince = null;
};

export const startConnecting = (at: Time) => {
  if (isTimeTravel(at)) return;
  phase = "connecting";
  now = at;
  connectingSince = at;
};

export const recordActivity = (at: Time) => {
  if (phase !== "open" || at > now) return;
  lastActivityAt = at;
};

export const stopDriver = (nextPhase: InactivePhase) => {
  phase = nextPhase;
  connectingSince = null;
};

const isStaleOpen = () => {
  return (
    phase === "open" &&
    lastActivityAt > 0 &&
    now - lastActivityAt > STALE_OPEN_MS
  );
};

const isStuckConnect = () => {
  return (
    phase === "connecting" &&
    connectingSince !== null &&
    now - connectingSince > CONNECT_TIMEOUT_MS
  );
};

export const reconnectsOnlyWhenUnhealthy = () => {
  if (getDecision() !== "reconnect") return true;
  return isStaleOpen() || isStuckConnect();
};

export const reconnectsEveryStaleOpen = () => {
  return !isStaleOpen() || getDecision() === "reconnect";
};

export const reconnectsEveryStuckConnect = () => {
  return !isStuckConnect() || getDecision() === "reconnect";
};

export const ignoresInactivePhases = () => {
  const isActive = phase === "open" || phase === "connecting";
  return isActive || getDecision() === "none";
};

export const ignoresUnknownActivity = () => {
  if (phase !== "open" || lastActivityAt !== 0) return true;
  return getDecision() === "none";
};
