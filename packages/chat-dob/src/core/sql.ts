export type ISqlRow = Record<string, ArrayBuffer | string | number | null>;

/** The subset of Cloudflare's SqlStorage the bridge uses (and tests fake). */
export type ISql = Pick<SqlStorage, "exec">;
