import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/authorize", () => ({ authorize: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/gems/import/run", () => ({ importGems: vi.fn(), findImportSource: vi.fn() }));

import { authorize } from "@/lib/auth/authorize";
import { createServiceClient } from "@/lib/supabase/service";
import { findImportSource, importGems } from "@/lib/gems/import/run";
import { GET, POST } from "@/app/api/gems/import/route";

// The GEMS import route: who may preview or run it, and what it passes on.

const USER = "aaaaaaaa-0000-4000-8000-000000000001";

/** Sign a user in with the given GEMS grants; other reads answer `rows`. */
function signIn(role: string, grants: string[], rows: unknown = []) {
  vi.mocked(authorize).mockResolvedValue({ authorized: true, user: { id: USER, role, organization_id: null } } as never);
  const from = (table: string) => {
    const answer = { data: table === "gems_access_grants" ? grants.map((permission) => ({ permission })) : rows, error: null };
    const b: Record<string, unknown> = {};
    for (const f of ["select", "eq", "is", "order", "limit"]) b[f] = () => b;
    b.maybeSingle = async () => ({ data: null, error: null });
    b.then = (ok: (v: unknown) => unknown) => Promise.resolve(answer).then(ok);
    return b;
  };
  vi.mocked(createServiceClient).mockReturnValue({ from } as never);
}

const post = (body: unknown) =>
  POST(new NextRequest("https://lms.test/api/gems/import", { method: "POST", body: JSON.stringify(body) }));

describe("GEMS import route", () => {
  // A block body: a function returned from beforeEach is run as clean-up,
  // and mockReset() returns the stand-in itself.
  beforeEach(() => {
    vi.mocked(importGems).mockReset();
  });
  afterEach(() => vi.restoreAllMocks());

  it("refuses anyone without gems.admin, signed in or not", async () => {
    signIn("admin", ["gems.schedule", "gems.finance.edit"]);
    expect((await post({ dry_run: true })).status).toBe(403);
    expect((await GET()).status).toBe(403);

    vi.mocked(authorize).mockResolvedValue({ authorized: false, error: "Not authenticated", status: 401 } as never);
    expect((await post({ dry_run: false })).status).toBe(401);
    expect(importGems).not.toHaveBeenCalled();
  });

  it("needs dry_run spelled out, so a run is never started by a malformed request", async () => {
    signIn("manager", ["gems.admin"]);
    for (const body of [{}, { dry_run: "false" }, { dry_run: true, extra: 1 }]) {
      expect((await post(body)).status).toBe(400);
    }
    expect(importGems).not.toHaveBeenCalled();
  });

  it("passes the choice and the caller on, and returns the result", async () => {
    signIn("manager", ["gems.admin"]);
    vi.mocked(importGems).mockResolvedValue({ status: "completed", dry_run: true } as never);
    const res = await post({ dry_run: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "completed", dry_run: true });
    expect(importGems).toHaveBeenCalledWith({ dryRun: true, userId: USER });
  });

  it("answers 500 with the reason when the import cannot start", async () => {
    signIn("super_admin", []);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(importGems).mockRejectedValue(new Error("There is no active GEMS integration to import from"));
    const res = await post({ dry_run: false });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "There is no active GEMS integration to import from" });
  });

  it("lists earlier runs for a GEMS administrator, and says whether the hourly import is on", async () => {
    signIn("manager", ["gems.admin"], [{ id: "run-1", status: "completed" }]);
    vi.mocked(findImportSource).mockResolvedValue({ integrationId: "int-1", scheduleEnabled: true, financeEnabled: false });
    const body = await (await GET()).json();
    expect(body).toEqual({ runs: [{ id: "run-1", status: "completed" }], last_mirror_run: null, schedule_enabled: true });
  });

  it("still lists runs when there is no single GEMS integration to read the schedule from", async () => {
    signIn("manager", ["gems.admin"], []);
    vi.mocked(findImportSource).mockRejectedValue(new Error("There is no active GEMS integration to import from"));
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ runs: [], last_mirror_run: null, schedule_enabled: null });
  });
});
