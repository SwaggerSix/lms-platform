import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/authorize", () => ({ authorize: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/integrations/gems/mirror/sync", () => ({ mirrorGems: vi.fn() }));

import { authorize } from "@/lib/auth/authorize";
import { mirrorGems } from "@/lib/integrations/gems/mirror/sync";
import { GET, POST } from "@/app/api/integrations/gems/mirror/route";

// The GEMS mirror holds customer and billing data and is not tenant-scoped:
// only super admins may read its runs or start one.

const ID = "11111111-1111-4111-8111-111111111111";
const req = (query: string) => new NextRequest(`http://localhost/api/integrations/gems/mirror${query}`);

describe("/api/integrations/gems/mirror", () => {
  beforeEach(() => {
    vi.mocked(authorize).mockReset();
    vi.mocked(mirrorGems).mockReset();
  });

  it("refuses anyone who is not a super admin, for both reading and running", async () => {
    vi.mocked(authorize).mockResolvedValue({ authorized: false, error: "Insufficient permissions", status: 403 } as never);

    for (const handler of [GET, POST]) {
      const res = await handler(req(`?integration_id=${ID}`));
      expect(res.status).toBe(403);
    }
    expect(authorize).toHaveBeenCalledWith("super_admin");
    expect(vi.mocked(authorize).mock.calls.every((c) => c.length === 1 && c[0] === "super_admin")).toBe(true);
    expect(mirrorGems).not.toHaveBeenCalled();
  });

  it("rejects a missing or malformed integration id before running", async () => {
    vi.mocked(authorize).mockResolvedValue({ authorized: true } as never);

    expect((await POST(req(""))).status).toBe(400);
    expect((await POST(req("?integration_id=not-a-uuid"))).status).toBe(400);
    expect(mirrorGems).not.toHaveBeenCalled();
  });

  it("runs the mirror for a super admin and returns its summary", async () => {
    vi.mocked(authorize).mockResolvedValue({ authorized: true } as never);
    vi.mocked(mirrorGems).mockResolvedValue({ run_id: "r", status: "completed", stats: {}, errors: [] });

    const res = await POST(req(`?integration_id=${ID}`));

    expect(res.status).toBe(200);
    expect(mirrorGems).toHaveBeenCalledWith(ID);
    expect(await res.json()).toMatchObject({ status: "completed" });
  });
});
