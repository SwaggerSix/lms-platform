import { describe, it, expect, vi, beforeEach } from "vitest";
import * as XLSX from "xlsx";

vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));

import { createServiceClient } from "@/lib/supabase/service";
import {
  buildPastPerformanceWorkbook,
  buildReport,
  instructorKey,
  isInstructorKey,
  loadPastPerformance,
  summarize,
  type PastPerformanceRow,
} from "@/lib/gems/past-performance";

// The Past Performance report: which events it lists, how it averages
// their scores, and what goes into the Excel file. All data is fictional.

const USER = "aaaaaaaa-0000-4000-8000-000000000001";
const PERIOD = { from: "2031-01-01", to: "2031-12-31" };

function row(over: Partial<PastPerformanceRow> = {}): PastPerformanceRow {
  return {
    id: "e-1", event_code: "2031-001", status_code: "scheduled", status_label: "Scheduled",
    start_date: "2031-03-01", end_date: "2031-03-02", customer_id: "c-1", customer: "Example Agency",
    description: "Sample Course", instructor_key: "g:7", instructor: "Ada Example", students: 12,
    instructor_score: 4.5, overall_score: 4, score_base: 5, ...over,
  };
}

describe("instructor keys", () => {
  it("names an instructor by LMS user when there is one, else by GEMS id", () => {
    expect(instructorKey({ instructor_user_id: USER, gems_instructor_id: 7 })).toBe(`u:${USER}`);
    expect(instructorKey({ instructor_user_id: null, gems_instructor_id: 7 })).toBe("g:7");
    expect(instructorKey({ instructor_user_id: null, gems_instructor_id: null })).toBeNull();
  });

  it("accepts only the two forms it makes", () => {
    expect(isInstructorKey(`u:${USER}`)).toBe(true);
    expect(isInstructorKey("g:7")).toBe(true);
    for (const bad of ["", "7", "g:", "g:-1", "g:1 or 1=1", "u:not-a-uuid", `x:${USER}`, "Ada Example"]) {
      expect(isInstructorKey(bad)).toBe(false);
    }
  });
});

describe("summarize", () => {
  it("averages each score as a share of its own base", () => {
    const summary = summarize([
      row({ instructor_score: 5, overall_score: 4, score_base: 5 }), // 100% and 80%
      row({ instructor_score: 2, overall_score: 3, score_base: 4 }), // 50% and 75%
    ]);
    expect(summary.events).toBe(2);
    expect(summary.instructor).toEqual({ percent: 75, counted: 2, left_out: 0 });
    expect(summary.overall).toEqual({ percent: 77.5, counted: 2, left_out: 0 });
  });

  it("skips events with no score, and leaves out a score with no base or above its base", () => {
    const summary = summarize([
      row({ instructor_score: 4, overall_score: null, score_base: 5 }),
      row({ instructor_score: null, overall_score: null }),
      row({ instructor_score: 4.5, overall_score: 4, score_base: null }),
      row({ instructor_score: 27, overall_score: 5, score_base: 5 }),
    ]);
    expect(summary.events).toBe(4);
    expect(summary.instructor).toEqual({ percent: 80, counted: 1, left_out: 2 });
    // The last event's overall score is within its base, so it counts.
    expect(summary.overall).toEqual({ percent: 100, counted: 1, left_out: 1 });
  });

  it("gives no average when there is nothing to count", () => {
    expect(summarize([]).instructor).toEqual({ percent: null, counted: 0, left_out: 0 });
    expect(summarize([row({ instructor_score: null })]).instructor.percent).toBeNull();
  });
});

describe("buildReport", () => {
  const all = [
    row({ id: "e-1", customer_id: "c-1", customer: "Example Agency", instructor_key: "g:7", instructor: "Ada Example" }),
    row({ id: "e-2", customer_id: "c-2", customer: "Another Office", instructor_key: `u:${USER}`, instructor: "Ben Sample", instructor_score: null, overall_score: null }),
    row({ id: "e-3", customer_id: null, customer: "", instructor_key: null, instructor: "", instructor_score: null, overall_score: 3 }),
  ];
  const ids = (report: { rows: PastPerformanceRow[] }) => report.rows.map((r) => r.id);

  it("lists every event of the period when nothing else is asked", () => {
    const report = buildReport(all, PERIOD);
    expect(ids(report)).toEqual(["e-1", "e-2", "e-3"]);
    expect(report).toMatchObject({ from: "2031-01-01", to: "2031-12-31" });
    expect(report.summary.events).toBe(3);
  });

  it("filters by customer, by instructor, and to scored events", () => {
    expect(ids(buildReport(all, { ...PERIOD, customerId: "c-2" }))).toEqual(["e-2"]);
    expect(ids(buildReport(all, { ...PERIOD, instructorKey: "g:7" }))).toEqual(["e-1"]);
    expect(ids(buildReport(all, { ...PERIOD, instructorKey: `u:${USER}` }))).toEqual(["e-2"]);
    // One score of the two is enough.
    expect(ids(buildReport(all, { ...PERIOD, scoredOnly: true }))).toEqual(["e-1", "e-3"]);
    expect(ids(buildReport(all, { ...PERIOD, customerId: "c-2", scoredOnly: true }))).toEqual([]);
  });

  it("offers the customers and instructors of the whole period, by name, whatever is filtered", () => {
    const report = buildReport(all, { ...PERIOD, customerId: "c-2" });
    expect(report.customers).toEqual([
      { value: "c-2", label: "Another Office" },
      { value: "c-1", label: "Example Agency" },
    ]);
    expect(report.instructors).toEqual([
      { value: "g:7", label: "Ada Example" },
      { value: `u:${USER}`, label: "Ben Sample" },
    ]);
    expect(report.summary.events).toBe(1);
  });
});

// ── Reading the events ───────────────────────────────────────────

interface Call { table: string; method: string; args: unknown[] }

/** Stand-in database: answers each table from a list of pages, and records every call. */
function database(pages: Record<string, unknown[][]>) {
  const calls: Call[] = [];
  const served: Record<string, number> = {};
  const from = (table: string) => {
    const b: Record<string, unknown> = {};
    for (const method of ["select", "gte", "lte", "eq", "order", "range", "in"]) {
      b[method] = (...args: unknown[]) => {
        calls.push({ table, method, args });
        return b;
      };
    }
    b.then = (ok: (v: unknown) => unknown) => {
      const page = pages[table]?.[served[table] ?? 0] ?? [];
      served[table] = (served[table] ?? 0) + 1;
      return Promise.resolve({ data: page, error: null }).then(ok);
    };
    return b;
  };
  vi.mocked(createServiceClient).mockReturnValue({ from } as never);
  return calls;
}

function record(over: Record<string, unknown> = {}) {
  return {
    id: "e-1", event_code: "2031-001", status_code: "scheduled", start_date: "2031-03-01", end_date: "2031-03-02",
    customer_id: "c-1", course_product_code: "SC-101", gems_course_name: "Sample Course (GEMS)",
    expected_students: 12, instructor_user_id: null, gems_instructor_id: 7, gems_instructor_name: "Ada Example",
    instructor_score: "4.50", overall_score: 4, score_base: "5.00",
    customer: { name: "Example Agency" }, course: null, status: { label: "Scheduled" }, ...over,
  };
}

describe("loadPastPerformance", () => {
  beforeEach(() => vi.mocked(createServiceClient).mockReset());

  it("asks for events that start and end in the period, archived ones left out, in date order", async () => {
    const calls = database({ gems_training_events: [[record()]] });
    await loadPastPerformance(PERIOD);
    const asked = calls.filter((c) => c.table === "gems_training_events").map((c) => [c.method, ...c.args]);
    expect(asked).toContainEqual(["gte", "start_date", "2031-01-01"]);
    expect(asked).toContainEqual(["lte", "end_date", "2031-12-31"]);
    expect(asked).toContainEqual(["eq", "archived", false]);
    expect(asked).toContainEqual(["order", "start_date", { ascending: true }]);
    // No event had an LMS instructor, so no user was looked up.
    expect(calls.some((c) => c.table === "users")).toBe(false);
  });

  it("turns an event into a report row, with scores as numbers", async () => {
    database({ gems_training_events: [[record()]] });
    const report = await loadPastPerformance(PERIOD);
    expect(report.rows).toEqual([
      {
        id: "e-1", event_code: "2031-001", status_code: "scheduled", status_label: "Scheduled",
        start_date: "2031-03-01", end_date: "2031-03-02", customer_id: "c-1", customer: "Example Agency",
        description: "Sample Course (GEMS)", instructor_key: "g:7", instructor: "Ada Example", students: 12,
        instructor_score: 4.5, overall_score: 4, score_base: 5,
      },
    ]);
    expect(report.summary.instructor).toEqual({ percent: 90, counted: 1, left_out: 0 });
  });

  it("prefers the linked LMS course and LMS instructor, and looks all instructors up in one query", async () => {
    const OTHER = "aaaaaaaa-0000-4000-8000-000000000002";
    const calls = database({
      gems_training_events: [[
        record({ id: "e-1", instructor_user_id: USER, course: { title: "Sample Course" } }),
        record({ id: "e-2", instructor_user_id: OTHER, gems_instructor_name: "Old Name" }),
        record({ id: "e-3", instructor_user_id: USER, gems_course_name: null, customer: null, status: null }),
      ]],
      users: [[
        { id: USER, first_name: "Ben", last_name: "Sample" },
        { id: OTHER, first_name: null, last_name: null },
      ]],
    });
    const { rows } = await loadPastPerformance(PERIOD);
    expect(rows.map((r) => [r.description, r.instructor, r.instructor_key])).toEqual([
      ["Sample Course", "Ben Sample", `u:${USER}`],
      // A user with no name on file falls back to the name GEMS has.
      ["Sample Course (GEMS)", "Old Name", `u:${OTHER}`],
      ["SC-101", "Ben Sample", `u:${USER}`],
    ]);
    expect(rows[2]).toMatchObject({ customer: "", status_label: "scheduled" });
    const userQueries = calls.filter((c) => c.table === "users" && c.method === "in");
    expect(userQueries).toEqual([{ table: "users", method: "in", args: ["id", [USER, OTHER]] }]);
  });

  it("reads on past a full page of events", async () => {
    const page = Array.from({ length: 1000 }, (_, i) => record({ id: `e-${i}` }));
    const calls = database({ gems_training_events: [page, [record({ id: "last" })]] });
    const { rows } = await loadPastPerformance(PERIOD);
    expect(rows).toHaveLength(1001);
    expect(calls.filter((c) => c.method === "range").map((c) => c.args)).toEqual([[0, 999], [1000, 1999]]);
  });

  it("fails when the events cannot be read", async () => {
    const from = () => {
      const b: Record<string, unknown> = {};
      for (const method of ["select", "gte", "lte", "eq", "order", "range"]) b[method] = () => b;
      b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: "boom" } }).then(ok);
      return b;
    };
    vi.mocked(createServiceClient).mockReturnValue({ from } as never);
    await expect(loadPastPerformance(PERIOD)).rejects.toEqual({ message: "boom" });
  });
});

// ── Excel ────────────────────────────────────────────────────────

describe("buildPastPerformanceWorkbook", () => {
  const all = [
    row({ event_code: "2031-001" }),
    row({ event_code: "2031-002", customer_id: "c-2", customer: "=Another Office", students: null, instructor_score: null, overall_score: null, score_base: null }),
  ];
  const sheetRows = (wb: XLSX.WorkBook, name: string) =>
    XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: null });

  it("writes the GEMS columns in the GEMS order, one row per event", () => {
    const filters = { ...PERIOD };
    const wb = XLSX.read(buildPastPerformanceWorkbook(buildReport(all, filters), filters), { type: "buffer" });
    expect(wb.SheetNames).toEqual(["Past Performance", "About"]);
    expect(sheetRows(wb, "Past Performance")).toEqual([
      ["Status", "Event ID", "Start", "End", "Customer", "Description", "Instructor", "No. of Students", "Instructor Score", "Overall Score", "Score Base"],
      ["Scheduled", "2031-001", "2031-03-01", "2031-03-02", "Example Agency", "Sample Course", "Ada Example", 12, 4.5, 4, 5],
      ["Scheduled", "2031-002", "2031-03-01", "2031-03-02", "=Another Office", "Sample Course", "Ada Example", null, null, null, null],
    ]);
  });

  it("keeps a name that starts with = as text, not a formula", () => {
    const filters = { ...PERIOD };
    const wb = XLSX.read(buildPastPerformanceWorkbook(buildReport(all, filters), filters), { type: "buffer" });
    const cell = wb.Sheets["Past Performance"]["E3"];
    expect(cell.t).toBe("s");
    expect(cell.f).toBeUndefined();
  });

  it("says on a second sheet what was asked for and what the averages are", () => {
    const filters = { ...PERIOD, customerId: "c-1", instructorKey: "g:7", scoredOnly: true };
    const wb = XLSX.read(buildPastPerformanceWorkbook(buildReport(all, filters), filters), { type: "buffer" });
    const about = new Map(sheetRows(wb, "About").filter((r) => r.length === 2).map((r) => [r[0], r[1]] as const));
    expect(about.get("Events starting and ending between")).toBe("2031-01-01 and 2031-12-31");
    expect(about.get("Customer")).toBe("Example Agency");
    expect(about.get("Instructor")).toBe("Ada Example");
    expect(about.get("Events")).toBe("Only events with a score");
    expect(about.get("Events listed")).toBe(1);
    expect(about.get("Average instructor score")).toBe("90% of base");
    expect(about.get("Average overall score")).toBe("80% of base");

    const open = XLSX.read(buildPastPerformanceWorkbook(buildReport([], PERIOD), PERIOD), { type: "buffer" });
    const openAbout = new Map(sheetRows(open, "About").filter((r) => r.length === 2).map((r) => [r[0], r[1]] as const));
    expect(openAbout.get("Customer")).toBe("All customers");
    expect(openAbout.get("Instructor")).toBe("All instructors");
    expect(openAbout.get("Events")).toBe("All events");
    expect(openAbout.get("Average instructor score")).toBe("No scores");
  });
});
