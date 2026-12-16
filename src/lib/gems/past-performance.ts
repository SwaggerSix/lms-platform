import * as XLSX from "xlsx";
import { createServiceClient } from "@/lib/supabase/service";

/**
 * The Past Performance report: every training event in a period with its
 * customer, course, instructor, student count and scores. It replaces the
 * GEMS report of the same name and keeps its columns.
 *
 * Why this is not a dataset in the LMS report builder (src/lib/reports):
 * the builder is open to every admin and manager of every organization,
 * and its schedules email the results. GEMS records are the company's own
 * and are gated by GEMS permissions, so the report has a route of its own.
 */

const PAGE_SIZE = 1000;

export interface PastPerformanceRow {
  id: string;
  event_code: string;
  status_code: string;
  status_label: string;
  start_date: string;
  end_date: string;
  customer_id: string | null;
  customer: string;
  /** The course: the linked LMS course's title, else what GEMS calls it. */
  description: string;
  /** Identifies the instructor for the filter; see instructorKey. */
  instructor_key: string | null;
  instructor: string;
  students: number | null;
  instructor_score: number | null;
  overall_score: number | null;
  score_base: number | null;
}

export interface ScoreAverage {
  /** Mean of score ÷ base, as a percentage with one decimal; null when nothing was counted. */
  percent: number | null;
  counted: number;
  /** Events with a score that could not be counted: no base, or a score above its base. */
  left_out: number;
}

export interface PastPerformanceSummary {
  events: number;
  instructor: ScoreAverage;
  overall: ScoreAverage;
}

export interface PastPerformanceFilters {
  /** Both dates are YYYY-MM-DD. An event is listed when it starts and ends inside them, as in GEMS. */
  from: string;
  to: string;
  customerId?: string | null;
  instructorKey?: string | null;
  /** Leave out events with neither score. */
  scoredOnly?: boolean;
}

export interface FilterOption {
  value: string;
  label: string;
}

export interface PastPerformanceReport {
  from: string;
  to: string;
  rows: PastPerformanceRow[];
  summary: PastPerformanceSummary;
  /** The customers and instructors of every event in the period, whatever else is filtered. */
  customers: FilterOption[];
  instructors: FilterOption[];
}

/**
 * One value that names an event's instructor. An imported event names a
 * GEMS instructor, who may have no LMS account; an event made in the LMS
 * names a user. The LMS user wins when an event has both, so one person's
 * events stay together once they are matched.
 */
export function instructorKey(event: { instructor_user_id: string | null; gems_instructor_id: number | null }): string | null {
  if (event.instructor_user_id) return `u:${event.instructor_user_id}`;
  return event.gems_instructor_id === null ? null : `g:${event.gems_instructor_id}`;
}

/** Whether a filter value could be an instructor key. Anything else is refused by the route. */
export function isInstructorKey(value: string): boolean {
  return /^(u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|g:\d{1,9})$/i.test(value);
}

function averageOf(rows: readonly PastPerformanceRow[], field: "instructor_score" | "overall_score"): ScoreAverage {
  let sum = 0;
  let counted = 0;
  let leftOut = 0;
  for (const row of rows) {
    const score = row[field];
    if (score === null) continue;
    // Scores are typed by hand in GEMS. One above its base, or with no
    // base, is a typing slip, and counting it would distort the average.
    if (row.score_base === null || score > row.score_base) {
      leftOut++;
      continue;
    }
    sum += score / row.score_base;
    counted++;
  }
  return {
    percent: counted === 0 ? null : Math.round((sum / counted) * 1000) / 10,
    counted,
    left_out: leftOut,
  };
}

/**
 * Averages for the listed events. Scores are out of different bases (4 and
 * 5 are both in use), so each is taken as a share of its own base first.
 */
export function summarize(rows: readonly PastPerformanceRow[]): PastPerformanceSummary {
  return {
    events: rows.length,
    instructor: averageOf(rows, "instructor_score"),
    overall: averageOf(rows, "overall_score"),
  };
}

function optionsOf(rows: readonly PastPerformanceRow[], value: (r: PastPerformanceRow) => string | null, label: (r: PastPerformanceRow) => string): FilterOption[] {
  const seen = new Map<string, string>();
  for (const row of rows) {
    const v = value(row);
    if (v !== null && !seen.has(v)) seen.set(v, label(row));
  }
  return [...seen].map(([v, l]) => ({ value: v, label: l })).sort((a, b) => a.label.localeCompare(b.label));
}

/** Apply the customer, instructor and scored-only filters to a period's events. */
export function buildReport(all: readonly PastPerformanceRow[], filters: PastPerformanceFilters): PastPerformanceReport {
  const rows = all.filter(
    (row) =>
      (!filters.customerId || row.customer_id === filters.customerId) &&
      (!filters.instructorKey || row.instructor_key === filters.instructorKey) &&
      (!filters.scoredOnly || row.instructor_score !== null || row.overall_score !== null)
  );
  return {
    from: filters.from,
    to: filters.to,
    rows,
    summary: summarize(rows),
    customers: optionsOf(all, (r) => r.customer_id, (r) => r.customer),
    instructors: optionsOf(all, (r) => r.instructor_key, (r) => r.instructor),
  };
}

// ── Reading the events ───────────────────────────────────────────

interface EventRecord {
  id: string;
  event_code: string;
  status_code: string;
  start_date: string;
  end_date: string;
  customer_id: string | null;
  course_product_code: string | null;
  gems_course_name: string | null;
  expected_students: number | null;
  instructor_user_id: string | null;
  gems_instructor_id: number | null;
  gems_instructor_name: string | null;
  instructor_score: number | string | null;
  overall_score: number | string | null;
  score_base: number | string | null;
  customer: { name: string } | null;
  course: { title: string } | null;
  status: { label: string } | null;
}

// Each join names its foreign key. The status history table also links an
// event to statuses, and naming the key keeps the join from becoming
// ambiguous, now or when another table links the same two.
const EVENT_SELECT =
  "id, event_code, status_code, start_date, end_date, customer_id, course_product_code, gems_course_name, " +
  "expected_students, instructor_user_id, gems_instructor_id, gems_instructor_name, " +
  "instructor_score, overall_score, score_base, " +
  "customer:gems_customers!gems_training_events_customer_id_fkey(name), " +
  "course:courses!gems_training_events_course_id_fkey(title), " +
  "status:gems_event_statuses!gems_training_events_status_code_fkey(label)";

/** A database number, which can arrive as text ("4.50") depending on the driver. */
const numberOrNull = (v: number | string | null): number | null => (v === null ? null : Number(v));

/**
 * Every event that starts and ends in the period, archived ones left out,
 * in date order. Two queries per thousand events at most: the events
 * (with customer, course and status joined), then one for the names of
 * the LMS users who instructed any of them.
 */
async function loadEvents(from: string, to: string): Promise<PastPerformanceRow[]> {
  const service = createServiceClient();
  const events: EventRecord[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await service
      .from("gems_training_events")
      .select(EVENT_SELECT)
      .gte("start_date", from)
      .lte("end_date", to)
      .eq("archived", false)
      .order("start_date", { ascending: true })
      .order("event_code", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;
    const batch = (data ?? []) as unknown as EventRecord[];
    events.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }

  const userIds = [...new Set(events.map((e) => e.instructor_user_id).filter((id): id is string => id !== null))];
  const userNames = new Map<string, string>();
  if (userIds.length > 0) {
    const { data, error } = await service.from("users").select("id, first_name, last_name").in("id", userIds);
    if (error) throw error;
    for (const u of (data ?? []) as { id: string; first_name: string | null; last_name: string | null }[]) {
      userNames.set(u.id, [u.first_name, u.last_name].filter(Boolean).join(" "));
    }
  }

  return events.map((e) => ({
    id: e.id,
    event_code: e.event_code,
    status_code: e.status_code,
    status_label: e.status?.label ?? e.status_code,
    start_date: e.start_date,
    end_date: e.end_date,
    customer_id: e.customer_id,
    customer: e.customer?.name ?? "",
    description: e.course?.title ?? e.gems_course_name ?? e.course_product_code ?? "",
    instructor_key: instructorKey(e),
    instructor: (e.instructor_user_id && userNames.get(e.instructor_user_id)) || e.gems_instructor_name || "",
    students: e.expected_students,
    instructor_score: numberOrNull(e.instructor_score),
    overall_score: numberOrNull(e.overall_score),
    score_base: numberOrNull(e.score_base),
  }));
}

export async function loadPastPerformance(filters: PastPerformanceFilters): Promise<PastPerformanceReport> {
  return buildReport(await loadEvents(filters.from, filters.to), filters);
}

// ── Excel ────────────────────────────────────────────────────────

type Cell = string | number | null;

// The GEMS workbook's columns, in its order.
const HEADER = [
  "Status", "Event ID", "Start", "End", "Customer", "Description", "Instructor",
  "No. of Students", "Instructor Score", "Overall Score", "Score Base",
];
const WIDTHS = [12, 12, 12, 12, 32, 44, 26, 16, 16, 14, 12];

const averageText = (a: ScoreAverage) => (a.percent === null ? "No scores" : `${a.percent}% of base`);

/** The report as an Excel workbook: the events, then a sheet saying what was asked for. */
export function buildPastPerformanceWorkbook(report: PastPerformanceReport, filters: PastPerformanceFilters): Buffer {
  const events: Cell[][] = [
    HEADER,
    ...report.rows.map((r) => [
      r.status_label, r.event_code, r.start_date, r.end_date, r.customer, r.description, r.instructor,
      r.students, r.instructor_score, r.overall_score, r.score_base,
    ]),
  ];
  const labelOf = (options: FilterOption[], value: string | null | undefined, all: string) =>
    value ? options.find((o) => o.value === value)?.label ?? "" : all;
  const about: Cell[][] = [
    ["Past Performance"],
    ["Events starting and ending between", `${report.from} and ${report.to}`],
    ["Customer", labelOf(report.customers, filters.customerId, "All customers")],
    ["Instructor", labelOf(report.instructors, filters.instructorKey, "All instructors")],
    ["Events", filters.scoredOnly ? "Only events with a score" : "All events"],
    [],
    ["Events listed", report.summary.events],
    ["Average instructor score", averageText(report.summary.instructor)],
    ["Events counted", report.summary.instructor.counted],
    ["Events left out (no base, or a score above its base)", report.summary.instructor.left_out],
    ["Average overall score", averageText(report.summary.overall)],
    ["Events counted", report.summary.overall.counted],
    ["Events left out (no base, or a score above its base)", report.summary.overall.left_out],
  ];

  const wb = XLSX.utils.book_new();
  const eventSheet = XLSX.utils.aoa_to_sheet(events);
  eventSheet["!cols"] = WIDTHS.map((wch) => ({ wch }));
  XLSX.utils.book_append_sheet(wb, eventSheet, "Past Performance");
  const aboutSheet = XLSX.utils.aoa_to_sheet(about);
  aboutSheet["!cols"] = [{ wch: 52 }, { wch: 40 }];
  XLSX.utils.book_append_sheet(wb, aboutSheet, "About");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
