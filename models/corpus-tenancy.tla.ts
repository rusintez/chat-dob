// Corpus tenancy model: exported Corpus documents and conversion cache keys are
// scoped by tenant, driver, and chat, never collide across scopes, and pass
// the corpus scope guards only for their owning tenant and driver.

import { TLA } from "tla";

import {
  buildMessageGroupDoc,
  getConversionCacheKey,
  getCorpusPrefix,
  getMessageDocKey,
  isCorpusPrefixAllowed,
  isKeyWithinCorpusScope,
  type ICorpusScope,
} from "../packages/chat-dob/src/rag/corpus.ts";

type Tenant = "alpha" | "beta";
type Driver = "wa" | "tg";
type Chat = "chat-1" | "chat-2";

type ICorpusEntry = {
  readonly key: string;
  readonly cacheKey: string;
  readonly tenant: Tenant;
  readonly driver: Driver;
  readonly chat: Chat;
  readonly metadataTenant: string;
  readonly metadataDriver: string;
  readonly metadataChat: string;
};

const MONTH = "2026-12";
const MESSAGE_ID = "m1";

let entries: readonly ICorpusEntry[] = [];

export const getModelView = TLA.view(() => {
  return {
    entries: new Set(
      entries.map(
        (entry) =>
          `${entry.tenant}:${entry.driver}:${entry.chat}:${entry.key}:${entry.cacheKey}`,
      ),
    ),
  };
});

const getScope = ({
  tenant,
  driver,
}: {
  readonly tenant: Tenant;
  readonly driver: Driver;
}): ICorpusScope => {
  return { tenantId: tenant, driver };
};

const upsertEntry = (entry: ICorpusEntry) => {
  const exists = entries.some((item) => item.key === entry.key);
  entries = exists
    ? entries.map((item) => (item.key === entry.key ? entry : item))
    : [...entries, entry];
};

/** Export one chat-month corpus doc and its attachment cache key. */
export const storeCorpusDoc = (tenant: Tenant, driver: Driver, chat: Chat) => {
  const scope = getScope({ tenant, driver });
  const doc = buildMessageGroupDoc({
    scope,
    group: { chat, chatName: "Chat", month: MONTH, rows: [] },
  });
  upsertEntry({
    key: doc.key,
    cacheKey: getConversionCacheKey({
      scope,
      chat,
      messageId: MESSAGE_ID,
    }),
    tenant,
    driver,
    chat,
    metadataTenant: doc.metadata.tenant,
    metadataDriver: doc.metadata.driver,
    metadataChat: doc.metadata.chat,
  });
};

const getOtherTenant = (tenant: Tenant): Tenant => {
  return tenant === "alpha" ? "beta" : "alpha";
};

const getOtherDriver = (driver: Driver): Driver => {
  return driver === "wa" ? "tg" : "wa";
};

export const docsAreTenantScoped = () => {
  return entries.every((entry) => {
    const scope = getScope(entry);
    const expected = getMessageDocKey({
      scope,
      chat: entry.chat,
      month: MONTH,
    });
    return (
      entry.key === expected &&
      entry.key.startsWith(`corpus/${entry.tenant}/${entry.driver}/`) &&
      entry.metadataTenant === entry.tenant &&
      entry.metadataDriver === entry.driver &&
      entry.metadataChat === entry.chat
    );
  });
};

const isSameChatDifferentScope = (a: ICorpusEntry, b: ICorpusEntry) => {
  const sameChat = a.chat === b.chat;
  const sameScope = a.tenant === b.tenant && a.driver === b.driver;
  return sameChat && !sameScope;
};

export const keysNeverCollideAcrossScopes = () => {
  return entries.every(
    (entry) =>
      !entries.some(
        (other) =>
          isSameChatDifferentScope(entry, other) &&
          (other.key === entry.key || other.cacheKey === entry.cacheKey),
      ),
  );
};

const passesOwnScopeGuard = (entry: ICorpusEntry) => {
  const scope = getScope(entry);
  return (
    isKeyWithinCorpusScope({ key: entry.key, scope }) &&
    !isKeyWithinCorpusScope({
      key: entry.key,
      scope: getScope({
        tenant: getOtherTenant(entry.tenant),
        driver: entry.driver,
      }),
    }) &&
    !isKeyWithinCorpusScope({
      key: entry.key,
      scope: getScope({
        tenant: entry.tenant,
        driver: getOtherDriver(entry.driver),
      }),
    })
  );
};

export const keysPassOnlyOwnScopeGuard = () => {
  return entries.every(passesOwnScopeGuard);
};

const prefixAllowedForOwner = (entry: ICorpusEntry) => {
  const scope = getScope(entry);
  const prefix = getCorpusPrefix(scope);
  return (
    isCorpusPrefixAllowed({ prefix, scope }) &&
    !isCorpusPrefixAllowed({
      prefix,
      scope: getScope({
        tenant: getOtherTenant(entry.tenant),
        driver: entry.driver,
      }),
    }) &&
    !isCorpusPrefixAllowed({
      prefix,
      scope: getScope({
        tenant: entry.tenant,
        driver: getOtherDriver(entry.driver),
      }),
    })
  );
};

export const prefixesAreScopedToOwner = () => {
  return entries.every(prefixAllowedForOwner);
};

export const cacheKeysAreTenantScoped = () => {
  return entries.every((entry) => {
    const scope = getScope(entry);
    const expected = getConversionCacheKey({
      scope,
      chat: entry.chat,
      messageId: MESSAGE_ID,
    });
    return (
      entry.cacheKey === expected &&
      entry.cacheKey.startsWith(`rag-cache/${entry.tenant}/${entry.driver}/`) &&
      !isKeyWithinCorpusScope({ key: entry.cacheKey, scope })
    );
  });
};
