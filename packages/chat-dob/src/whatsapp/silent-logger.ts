import type { UserFacingSocketConfig } from "baileys";

export type IBaileysLogger = NonNullable<UserFacingSocketConfig["logger"]>;

const createLogger = (): IBaileysLogger => {
  return {
    level: "silent",
    child: () => createLogger(),
    trace: () => undefined,
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };
};

/** Baileys' logger shape without writing anything. The bridge records events. */
export const createSilentLogger = (): IBaileysLogger => {
  return createLogger();
};
