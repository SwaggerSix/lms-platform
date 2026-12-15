import { describe, it, expect, vi, beforeEach } from "vitest";

// The program report is the one place a sponsor's contact, a client's admin
// and platform staff all meet, so who gets in is pinned down here.

const state = {
  tenantOf: {} as Record<string, string | null>,
  programs: {} as Record<string, { tenant_id: string | null }>,
  viewers: new Set<string>(), // "programId:userId"
};

vi.mock("@/lib/tenants/tenant-queries", () => ({
  resolveTenantForUser: vi.fn(async (userId: string, role: string) =>
    role === "super_admin" ? null : (state.tenantOf[userId] ?? null)
  ),
  getTenantUserIds: vi.fn(async (tenantId: string) =>
    Object.entries(state.tenantOf)
      .filter(([, t]) => t === tenantId)
      .map(([id]) => id)
  ),
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from(table: string) {
      const filters: Record<string, string> = {};
      const query = {
        select: () => query,
        eq(column: string, value: string) {
          filters[column] = value;
          return query;
        },
        async maybeSingle() {
          if (table === "mentorship_programs") {
            return { data: state.programs[filters.id] ?? null };
          }
          const isViewer =
            filters.role === "viewer" && state.viewers.has(`${filters.program_id}:${filters.user_id}`);
          return { data: isViewer ? { program_id: filters.program_id } : null };
        },
      };
      return query;
    },
  }),
}));

import { getProgramAccess, withinActorTenant } from "@/lib/mentorship/program-access";

beforeEach(() => {
  state.tenantOf = { "admin-a": "tenant-a", "admin-b": "tenant-b", "user-a": "tenant-a", "user-b": "tenant-b" };
  state.programs = { "prog-a": { tenant_id: "tenant-a" }, "prog-open": { tenant_id: null } };
  state.viewers = new Set(["prog-a:poc"]);
});

describe("getProgramAccess", () => {
  it("lets platform staff manage any program", async () => {
    expect(await getProgramAccess("prog-a", { id: "root", role: "super_admin" })).toBe("manage");
    expect(await getProgramAccess("prog-open", { id: "root", role: "super_admin" })).toBe("manage");
  });

  it("lets a client's admin manage their own tenant's program", async () => {
    expect(await getProgramAccess("prog-a", { id: "admin-a", role: "admin" })).toBe("manage");
  });

  it("keeps a client's admin out of another tenant's program", async () => {
    expect(await getProgramAccess("prog-a", { id: "admin-b", role: "admin" })).toBeNull();
  });

  it("keeps a client's admin out of a platform-wide program", async () => {
    expect(await getProgramAccess("prog-open", { id: "admin-a", role: "admin" })).toBeNull();
  });

  it("gives a viewer read-only access to their program only", async () => {
    expect(await getProgramAccess("prog-a", { id: "poc", role: "learner" })).toBe("view");
    expect(await getProgramAccess("prog-open", { id: "poc", role: "learner" })).toBeNull();
  });

  it("gives nothing to someone who is not a viewer, whatever their role", async () => {
    expect(await getProgramAccess("prog-a", { id: "user-a", role: "learner" })).toBeNull();
    expect(await getProgramAccess("prog-a", { id: "user-a", role: "manager" })).toBeNull();
    expect(await getProgramAccess("prog-a", { id: "user-a", role: "instructor" })).toBeNull();
  });
});

describe("withinActorTenant", () => {
  it("is always true for platform-wide staff", async () => {
    expect(await withinActorTenant({ id: "root", role: "super_admin" }, ["user-a", "user-b"])).toBe(true);
  });

  it("is true only when every person is in the actor's tenant", async () => {
    expect(await withinActorTenant({ id: "admin-a", role: "admin" }, ["user-a", null])).toBe(true);
    expect(await withinActorTenant({ id: "admin-a", role: "admin" }, ["user-a", "user-b"])).toBe(false);
  });
});
