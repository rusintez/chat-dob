// Workflow routing model: a media workflow always reports to a normalized
// tenant id. The job payload wins over the deployment env fallback, and blank
// ids collapse to the default tenant.

import {
  normalizeTenantId,
  resolveWorkflowTenantId,
} from "../packages/chat-dob/src/core/tenancy.ts";

type JobTenantId = "alpha" | " beta " | "" | "  " | undefined;
type EnvTenantId = "alpha" | "beta" | "" | undefined;

let jobTenantId: JobTenantId = undefined;
let envTenantId: EnvTenantId = undefined;
let target = "default";

/** Runs the real routing helper with every bounded job/env combination. */
export const resolveRoute = (job: JobTenantId, env: EnvTenantId) => {
  jobTenantId = job;
  envTenantId = env;
  target = resolveWorkflowTenantId({ tenantId: job, envTenantId: env });
};

const hasJobTenantId = () => jobTenantId !== undefined;

const isBlank = (value: string) => value.trim().length === 0;

export const routesToTrimmedJobTenantId = () => {
  if (!hasJobTenantId()) return true;
  if (isBlank(jobTenantId ?? "")) return true;
  return target === normalizeTenantId(jobTenantId);
};

export const blankJobTenantIdUsesDefault = () => {
  if (!hasJobTenantId()) return true;
  if (!isBlank(jobTenantId ?? "")) return true;
  return target === "default";
};

export const missingJobTenantIdFallsBackToEnv = () => {
  if (hasJobTenantId()) return true;
  if (envTenantId === undefined || isBlank(envTenantId)) {
    return target === "default";
  }
  return target === normalizeTenantId(envTenantId);
};

export const routesToNormalizedNonEmptyTenant = () => {
  return target.length > 0 && target === target.trim();
};
