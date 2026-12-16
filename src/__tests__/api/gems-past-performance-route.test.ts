import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/authorize", () => ({ authorize: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn() }));
vi.mock("@/lib/gems/past-performance", async (original) => ({
  ...(await original<typeof import("@/lib/gems/past-performance")>()),
  loadPastPerformance: vi.fn(),
}));

import { authorize } from "@/lib/auth/authorize";
import { createServiceClient } from "@/lib/supabase/service";
import { logAudit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { buildReport, loadPastPerformance } from "@/lib/gems/past-performance";
import { GET } from "@/app/api/gems/reports/past-performance/route";

// The Past Performance route: who may read the report, what it refuses,
// and what an Excel download leaves behind. All data is fictional.

const USER = "aaaaaaaa-0000-4000-8000-000000000001";
const CUSTOMER = "cccccccc-0000-4000-8000-000000000001";
const PERIOD = "from=2031-01-01&to=2031-12-31";
const REPORT = buildReport(
  [{
    id: "e-1", event_code: "2031-001", status_code: "scheduled", status_label: "Scheduled",
    start_date: "2031-03-01", end_date: "2031-03-02", customer_id: CUSTOMER, customer: "Example Agency",
    description: "Sample Course", instructor_key: "g:7", instructor: "Ada Example", students: 12,
    instructor_score: 4.5, overall_score: 4, score_base: 5,
  }],
  { from: "2031-01-01", to: "2031-12-31" }
);

/** Sign a user in with the given GEMS grants. */
function signIn(role: string, grants: string[]) {
  vi.mocked(authorize).mockResolvedValue({
    authorized: true,
    user: { id: USER, role, organization_id: null },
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

const get = (query: string) => GET(new NextRequest(`http://localhost/api/gems/reports/past-performance?${query}`));

describe("GEMS past performance route", () => {
  beforeEach(() => {
    vi.mocked(loadPastPerformance).mockReset().mockResolvedValue(REPORT);
    vi.mocked(logAudit).mockReset();
    vi.mocked(rateLimit).mockReset().mockResolvedValue({ success: true, remaining: 9 });
  });
  afterEach(() => vi.restoreAllMocks());

  it("refuses anyone who may not read GEMS records, signed in or not, and reads nothing", async () => {
    // Administering GEMS alone does not include reading its records.
    signIn("admin", ["gems.admin"]);
    expect((await get(PERIOD)).status).toBe(403);
    expect((await get(`${PERIOD}&format=xlsx`)).status).toBe(403);
    signIn("admin", []);
    expect((await get(PERIOD)).status).toBe(403);

    vi.mocked(authorize).mockResolvedValue({ authorized: false, error: "Not authenticated", status: 401 } as never);
    expect((await get(PERIOD)).status).toBe(401);
    expect(loadPastPerformance).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
  });

  it("answers a scheduler or a finance viewer with the report", async () => {
    for (const grant of ["gems.schedule", "gems.finance.view"]) {
      signIn("instructor", [grant]);
      const res = await get(PERIOD);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(REPORT);
    }
    expect(loadPastPerformance).toHaveBeenLastCalledWith({
      from: "2031-01-01", to: "2031-12-31", customerId: null, instructorKey: null, scoredOnly: false,
    });
    // Looking at the report on screen is not a download.
    expect(logAudit).not.toHaveBeenCalled();
    expect(rateLimit).not.toHaveBeenCalled();
  });

  it("passes the filters on as it was given them", async () => {
    signIn("manager", ["gems.schedule"]);
    await get(`${PERIOD}&customer_id=${CUSTOMER}&instructor=g:7&scored=true`);
    expect(loadPastPerformance).toHaveBeenCalledWith({
      from: "2031-01-01", to: "2031-12-31", customerId: CUSTOMER, instructorKey: "g:7", scoredOnly: true,
    });
  });

  it("refuses a missing or malformed period or filter before reading anything", async () => {
    signIn("manager", ["gems.schedule"]);
    for (const query of [
      "",
      "from=2031-01-01",
      "from=2031-01-01&to=31/12/2031",
      "from=2031-12-31&to=2031-01-01",
      `${PERIOD}&customer_id=Example%20Agency`,
      `${PERIOD}&instructor=Ada%20Example`,
      `${PERIOD}&instructor=g:7%20or%201=1`,
      `${PERIOD}&format=csv`,
    ]) {
      expect((await get(query)).status, query).toBe(400);
    }
    expect(loadPastPerformance).not.toHaveBeenCalled();
  });

  it("sends the Excel file and writes the download to the audit log", async () => {
    signIn("manager", ["gems.schedule"]);
    const res = await get(`${PERIOD}&customer_id=${CUSTOMER}&format=xlsx`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="past-performance_2031-01-01_to_2031-12-31.xlsx"');
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    // An .xlsx file is a zip archive.
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 2).toString()).toBe("PK");
    expect(logAudit).toHaveBeenCalledWith({
      userId: USER,
      action: "gems_past_performance.export",
      entityType: "gems_report",
      newValues: { from: "2031-01-01", to: "2031-12-31", customerId: CUSTOMER, instructorKey: null, scoredOnly: false, events: 1 },
    });
  });

  it("limits how often one person may download", async () => {
    signIn("manager", ["gems.schedule"]);
    vi.mocked(rateLimit).mockResolvedValue({ success: false, remaining: 0 });
    expect((await get(`${PERIOD}&format=xlsx`)).status).toBe(429);
    expect(rateLimit).toHaveBeenCalledWith(`gems-past-performance-export-${USER}`, 10, 60000);
    expect(loadPastPerformance).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
  });

  it("answers a failed read with a plain error and no detail", async () => {
    signIn("manager", ["gems.schedule"]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(loadPastPerformance).mockRejectedValue(new Error('relation "gems_training_events" does not exist'));
    const res = await get(`${PERIOD}&format=xlsx`);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Internal server error" });
    expect(logAudit).not.toHaveBeenCalled();
  });
});
