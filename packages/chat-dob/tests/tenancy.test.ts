import { describe, expect, it } from "bun:test";

import {
  DEFAULT_TENANT_ID,
  formatMediaWorkflowInput,
  normalizeTenantId,
  resolveWorkflowTenantId,
} from "../src/core/tenancy.ts";

describe("normalizeTenantId", () => {
  it("keeps non-empty ids and trims whitespace", () => {
    expect(normalizeTenantId("alpha")).toBe("alpha");
    expect(normalizeTenantId("  alpha  ")).toBe("alpha");
  });

  it("falls back to the default tenant for empty input", () => {
    expect(normalizeTenantId(undefined)).toBe(DEFAULT_TENANT_ID);
    expect(normalizeTenantId(null)).toBe(DEFAULT_TENANT_ID);
    expect(normalizeTenantId("")).toBe("default");
    expect(normalizeTenantId("   ")).toBe("default");
  });
});

describe("resolveWorkflowTenantId", () => {
  it("prefers the job tenant id over the env fallback", () => {
    expect(
      resolveWorkflowTenantId({ tenantId: "alpha", envTenantId: "beta" }),
    ).toBe("alpha");
  });

  it("uses the env tenant id when the job has none", () => {
    expect(resolveWorkflowTenantId({ envTenantId: "beta" })).toBe("beta");
    expect(
      resolveWorkflowTenantId({ tenantId: null, envTenantId: "beta" }),
    ).toBe("beta");
    expect(
      resolveWorkflowTenantId({ tenantId: undefined, envTenantId: "beta" }),
    ).toBe("beta");
  });

  it("normalizes blank ids to the default tenant", () => {
    expect(resolveWorkflowTenantId({})).toBe("default");
    expect(
      resolveWorkflowTenantId({ tenantId: "  ", envTenantId: "beta" }),
    ).toBe("default");
    expect(
      resolveWorkflowTenantId({ tenantId: "alpha", envTenantId: "  " }),
    ).toBe("alpha");
    expect(resolveWorkflowTenantId({ envTenantId: "" })).toBe("default");
  });
});

describe("formatMediaWorkflowInput", () => {
  it("prefixes the normalized tenant id", () => {
    expect(
      formatMediaWorkflowInput({
        tenantId: "alpha",
        chat: "1203@g.us",
        messageId: "ABC",
      }),
    ).toBe("alpha:1203@g.us:ABC");
    expect(
      formatMediaWorkflowInput({
        tenantId: " alpha ",
        chat: "c1",
        messageId: "m1",
      }),
    ).toBe("alpha:c1:m1");
  });

  it("uses the default tenant when tenant id is missing or blank", () => {
    expect(formatMediaWorkflowInput({ chat: "c1", messageId: "m1" })).toBe(
      "default:c1:m1",
    );
    expect(
      formatMediaWorkflowInput({
        tenantId: "  ",
        chat: "c1",
        messageId: "m1",
      }),
    ).toBe("default:c1:m1");
  });

  it("scopes identical chats and messages per tenant", () => {
    const alpha = formatMediaWorkflowInput({
      tenantId: "alpha",
      chat: "c1",
      messageId: "m1",
    });
    const beta = formatMediaWorkflowInput({
      tenantId: "beta",
      chat: "c1",
      messageId: "m1",
    });
    expect(alpha).not.toBe(beta);
  });
});
