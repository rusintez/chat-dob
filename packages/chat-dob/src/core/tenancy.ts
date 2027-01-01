export const DEFAULT_TENANT_ID = "default";

/** Trim a configured tenant id, falling back to the default tenant id. */
export const normalizeTenantId = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : DEFAULT_TENANT_ID;
};

/** Resolve which tenant Durable Object a media workflow reports back to. */
export const resolveWorkflowTenantId = ({
  tenantId,
  envTenantId,
}: {
  readonly tenantId?: string | null | undefined;
  readonly envTenantId?: string | null | undefined;
}) => {
  return normalizeTenantId(tenantId ?? envTenantId);
};

/** Tenant-scoped input for deterministic media workflow ids. */
export const formatMediaWorkflowInput = ({
  tenantId,
  chat,
  messageId,
}: {
  readonly tenantId?: string | null | undefined;
  readonly chat: string;
  readonly messageId: string;
}) => {
  return `${normalizeTenantId(tenantId)}:${chat}:${messageId}`;
};
