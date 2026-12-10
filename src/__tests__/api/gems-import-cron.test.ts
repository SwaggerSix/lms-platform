import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import path from "node:path";

vi.mock("@/lib/gems/import/run", () => ({ importGems: vi.fn() }));

import { importGems } from "@/lib/gems/import/run";
import { GET, POST } from "@/app/api/cron/gems-import/route";

// The hourly GEMS import: only the scheduler may start it, it always runs
// as a scheduled run, and its answer carries no GEMS data.

const SECRET = "test-cron-secret";
const call = (authorization?: string) =>
  GET(new NextRequest("https://lms.test/api/cron/gems-import", { headers: authorization ? { authorization } : {} }));

describe("/api/cron/gems-import", () => {
  beforeEach(() => {
    vi.mocked(importGems).mockReset();
    vi.stubEnv("CRON_SECRET", SECRET);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("refuses a caller without the scheduler's secret", async () => {
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
    expect((await call(SECRET)).status).toBe(401);
    expect(importGems).not.toHaveBeenCalled();
  });

  it("refuses everyone when no secret is configured", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await call("Bearer ")).status).toBe(401);
    expect(importGems).not.toHaveBeenCalled();
  });

  it("starts a scheduled run that writes, and answers with status and counts only", async () => {
    vi.mocked(importGems).mockResolvedValue({
      run_id: "run-1", dry_run: false, status: "completed", stats: { customer: { created: 4 } },
      issues: ["Event 2031-004 was not updated: it is locked in the LMS"], issues_not_listed: 2,
    } as never);

    const res = await POST(new NextRequest("https://lms.test/api/cron/gems-import", { method: "POST", headers: { authorization: `Bearer ${SECRET}` } }));

    expect(res.status).toBe(200);
    expect(importGems).toHaveBeenCalledWith({ dryRun: false, userId: null, scheduled: true });
    expect(await res.json()).toEqual({ message: "GEMS import processed", status: "completed", reason: null, run_id: "run-1", issues: 3 });
  });

  it("passes on why a run was skipped", async () => {
    vi.mocked(importGems).mockResolvedValue({
      run_id: null, status: "skipped", reason: "The scheduled GEMS import is not turned on", issues: [], issues_not_listed: 0,
    } as never);
    expect(await (await call(`Bearer ${SECRET}`)).json()).toMatchObject({
      status: "skipped", reason: "The scheduled GEMS import is not turned on", run_id: null,
    });
  });

  it("reports a run that could not start without failing the schedule", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(importGems).mockRejectedValue(new Error("There is no active GEMS integration to import from"));
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "failed", error: "There is no active GEMS integration to import from" });
  });

  it("is scheduled each hour, after the mirror", () => {
    const { crons } = JSON.parse(readFileSync(path.resolve(process.cwd(), "vercel.json"), "utf8")) as {
      crons: Array<{ path: string; schedule: string }>;
    };
    const minute = (p: string) => Number(crons.find((c) => c.path === p)!.schedule.split(" ")[0]);
    expect(crons.find((c) => c.path === "/api/cron/gems-import")!.schedule).toMatch(/^\d+ \* \* \* \*$/);
    expect(minute("/api/cron/gems-import")).toBeGreaterThan(minute("/api/cron/gems-mirror"));
  });
});
