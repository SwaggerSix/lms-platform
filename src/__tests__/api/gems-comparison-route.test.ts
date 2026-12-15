import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/auth/authorize", () => ({ authorize: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/gems/import/compare", () => ({ compareGems: vi.fn() }));

import { authorize } from "@/lib/auth/authorize";
import { createServiceClient } from "@/lib/supabase/service";
import { compareGems } from "@/lib/gems/import/compare";
import { GET } from "@/app/api/gems/comparison/route";

// The GEMS comparison route: who may ask for it, and what it answers.

/** Sign a user in with the given GEMS grants. */
function signIn(role: string, grants: string[]) {
  vi.mocked(authorize).mockResolvedValue({
    authorized: true,
    user: { id: "aaaaaaaa-0000-4000-8000-000000000001", role, organization_id: null },
  } as never);
  const from = () => {
    const b: Record<string, unknown> = {};
    for (const f of ["select", "eq", "is", "order", "limit"]) b[f] = () => b;
    b.then = (ok: (v: unknown) => unknown) =>
      Promise.resolve({ data: grants.map((permission) => ({ permission })), error: null }).then(ok);
    return b;
  };
  vi.mocked(createServiceClient).mockReturnValue({ from } as never);
}

describe("GEMS comparison route", () => {
  beforeEach(() => {
    vi.mocked(compareGems).mockReset();
  });
  afterEach(() => vi.restoreAllMocks());

  it("refuses anyone without gems.admin, signed in or not, and compares nothing", async () => {
    // The answer carries field values, so seeing records is not enough.
    signIn("admin", ["gems.schedule", "gems.finance.view", "gems.finance.edit"]);
    expect((await GET()).status).toBe(403);

    vi.mocked(authorize).mockResolvedValue({ authorized: false, error: "Not authenticated", status: 401 } as never);
    expect((await GET()).status).toBe(401);
    expect(compareGems).not.toHaveBeenCalled();
  });

  it("answers a GEMS administrator with the comparison", async () => {
    signIn("manager", ["gems.admin", "gems.schedule"]);
    vi.mocked(compareGems).mockResolvedValue({ status: "completed", differences: [] } as never);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "completed", differences: [] });
    expect(compareGems).toHaveBeenCalledWith({ showValues: true });
  });

  it("asks for field values only for someone who may also open GEMS records", async () => {
    vi.mocked(compareGems).mockResolvedValue({} as never);
    const asked = async (role: string, grants: string[]) => {
      vi.mocked(compareGems).mockClear();
      signIn(role, grants);
      await GET();
      return vi.mocked(compareGems).mock.calls[0][0].showValues;
    };
    // Administering GEMS alone does not include reading its records.
    expect(await asked("manager", ["gems.admin"])).toBe(false);
    expect(await asked("manager", ["gems.admin", "gems.finance.view"])).toBe(true);
    // Editing finance includes viewing it.
    expect(await asked("manager", ["gems.admin", "gems.finance.edit"])).toBe(true);
    expect(await asked("super_admin", [])).toBe(true);
  });

  it("answers 500 with the reason when the records cannot be compared", async () => {
    signIn("super_admin", []);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(compareGems).mockRejectedValue(new Error("There is no active GEMS integration to import from"));
    const res = await GET();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "There is no active GEMS integration to import from" });
  });
});
