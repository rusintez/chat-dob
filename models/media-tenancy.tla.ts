// Media tenancy model: every R2 object key and media workflow input is
// tenant-scoped, idempotent per slot, and workflow reports route back to the
// tenant that stored the media. State is kept small so TLC exhausts the graph.

import { TLA } from "tla";

import { getMediaObjectKey } from "../packages/chat-dob/src/core/media-key.ts";
import {
  formatMediaWorkflowInput,
  resolveWorkflowTenantId,
} from "../packages/chat-dob/src/core/tenancy.ts";

type Tenant = "alpha" | "beta";
type Chat = "chat-1" | "chat-2";
type Message = "m1" | "m2";
type EnvTenant = "alpha" | "beta" | undefined;

type IMediaEntry = {
  readonly key: string;
  readonly tenant: Tenant;
  readonly chat: Chat;
  readonly messageId: Message;
};

type IWorkflowEntry = {
  readonly input: string;
  readonly tenant: Tenant;
  readonly chat: Chat;
  readonly messageId: Message;
  readonly reportedTo: string | null;
};

let bucket: readonly IMediaEntry[] = [];
let workflows: readonly IWorkflowEntry[] = [];

// Array order only reflects insertion order, so the view collapses it into
// sets keyed by tenant slot to keep the state space finite and small.
export const getModelView = TLA.view(() => {
  return {
    bucket: new Set(
      bucket.map(
        (item) => `${item.tenant}:${item.chat}:${item.messageId}:${item.key}`,
      ),
    ),
    workflows: new Set(
      workflows.map(
        (item) =>
          `${item.input}:${item.reportedTo === null ? "pending" : item.reportedTo}`,
      ),
    ),
  };
});

const createJob = (tenant: Tenant, chat: Chat, messageId: Message) => ({
  tenantId: tenant,
  chat,
  messageId,
  kind: "image",
  mediaKey: "AQID",
  directPath: "/v/t",
  url: null,
  mime: "image/png",
  fileName: null,
  size: 1,
});

const isSameSlot = (
  a: {
    readonly tenant: string;
    readonly chat: string;
    readonly messageId: string;
  },
  b: {
    readonly tenant: string;
    readonly chat: string;
    readonly messageId: string;
  },
) => {
  return (
    a.tenant === b.tenant && a.chat === b.chat && a.messageId === b.messageId
  );
};

const upsertBucket = (entry: IMediaEntry) => {
  const exists = bucket.some((item) => item.key === entry.key);
  bucket = exists
    ? bucket.map((item) => (item.key === entry.key ? entry : item))
    : [...bucket, entry];
};

const upsertWorkflow = (entry: IWorkflowEntry) => {
  const exists = workflows.some((item) => item.input === entry.input);
  if (exists) return;
  workflows = [...workflows, entry];
};

const createWorkflowEntry = (
  tenant: Tenant,
  chat: Chat,
  messageId: Message,
): IWorkflowEntry => {
  return {
    input: formatMediaWorkflowInput({ tenantId: tenant, chat, messageId }),
    tenant,
    chat,
    messageId,
    reportedTo: null,
  };
};

/** A live message queues a media row and its workflow for that tenant. */
export const storeMedia = (tenant: Tenant, chat: Chat, messageId: Message) => {
  const job = createJob(tenant, chat, messageId);
  upsertBucket({
    key: getMediaObjectKey(job),
    tenant,
    chat,
    messageId,
  });
  upsertWorkflow(createWorkflowEntry(tenant, chat, messageId));
};

const findPendingWorkflow = (
  tenant: Tenant,
  chat: Chat,
  messageId: Message,
) => {
  return workflows.find(
    (item) =>
      isSameSlot(item, { tenant, chat, messageId }) && item.reportedTo === null,
  );
};

const markReported = (
  item: IWorkflowEntry,
  reportedTo: string,
): IWorkflowEntry => {
  return {
    input: item.input,
    tenant: item.tenant,
    chat: item.chat,
    messageId: item.messageId,
    reportedTo,
  };
};

/**
 * A workflow finishes and reports to the DO resolved from its payload and the
 * deployment env fallback. The payload always carries the owning bridge id.
 */
export const runWorkflow = (
  tenant: Tenant,
  chat: Chat,
  messageId: Message,
  envTenant: EnvTenant,
) => {
  const entry = findPendingWorkflow(tenant, chat, messageId);
  if (entry === undefined) return;
  const target = resolveWorkflowTenantId({
    tenantId: entry.tenant,
    envTenantId: envTenant,
  });
  workflows = workflows.map((item) =>
    isSameSlot(item, entry) ? markReported(item, target) : item,
  );
};

export const bucketKeysAreTenantScoped = () => {
  return bucket.every((entry) => {
    const key = getMediaObjectKey(
      createJob(entry.tenant, entry.chat, entry.messageId),
    );
    return entry.key === key && entry.key.startsWith(`media/${entry.tenant}/`);
  });
};

export const bucketKeysAreUnique = () => {
  return bucket.every(
    (entry) => bucket.filter((item) => item.key === entry.key).length === 1,
  );
};

const isCollidingTenantPair = (a: IMediaEntry) => {
  const b = bucket.find(
    (item) =>
      item.tenant !== a.tenant &&
      item.chat === a.chat &&
      item.messageId === a.messageId,
  );
  return b !== undefined && b.key === a.key;
};

export const tenantsNeverShareObjectKeys = () => {
  return !bucket.some(isCollidingTenantPair);
};

export const workflowInputsAreTenantScoped = () => {
  return workflows.every((entry) => {
    const input = formatMediaWorkflowInput({
      tenantId: entry.tenant,
      chat: entry.chat,
      messageId: entry.messageId,
    });
    return entry.input === input && entry.input.startsWith(`${entry.tenant}:`);
  });
};

export const workflowInputsAreUnique = () => {
  return workflows.every(
    (entry) =>
      workflows.filter((item) => item.input === entry.input).length === 1,
  );
};

export const reportsRouteToOwningTenant = () => {
  return workflows.every(
    (entry) => entry.reportedTo === null || entry.reportedTo === entry.tenant,
  );
};

const hasStoredOwner = (entry: IWorkflowEntry) => {
  if (entry.reportedTo === null) return true;
  return bucket.some(
    (item) =>
      isSameSlot(item, entry) &&
      item.key.startsWith(`media/${entry.reportedTo}/`),
  );
};

export const reportsMatchStoredMedia = () => {
  return workflows.every(hasStoredOwner);
};
