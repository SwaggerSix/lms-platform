"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { PageIntro } from "@/components/ui/page-intro";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import GemsTabs from "@/components/layout/gems-tabs";
import { errorMessage, gemsFetch } from "@/lib/gems/client";
import type { PastPerformanceReport, ScoreAverage } from "@/lib/gems/past-performance";
import { EventStatusBadge } from "./event-status";
import { formatDate } from "./format";

// The Past Performance report: the events of a period with their scores,
// filtered by customer and instructor, and the same list as an Excel file.

const API = "/api/gems/reports/past-performance";
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const NO_FILTERS = { from: "", to: "", customer_id: "", instructor: "", scored: false };

function averageText(name: string, a: ScoreAverage): string {
  const leftOut = a.left_out > 0 ? ` ${a.left_out} left out.` : "";
  if (a.percent === null) return `No ${name} scores to average.${leftOut}`;
  return `Average ${name} score: ${a.percent}% of base, over ${a.counted} ${a.counted === 1 ? "event" : "events"}.${leftOut}`;
}

export default function PastPerformanceReportScreen() {
  // Opens on the current calendar year, as the GEMS report does. The dates
  // are filled in once the page is in the browser, because "this year"
  // there can differ from the server's, and the two renders must match.
  const [filters, setFilters] = useState(NO_FILTERS);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const year = new Date().getFullYear();
    setFilters((f) => ({ ...f, from: `${year}-01-01`, to: `${year}-12-31` }));
    setReady(true);
  }, []);
  const [report, setReport] = useState<PastPerformanceReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const periodError = !ready
    ? null
    : !DATE.test(filters.from) || !DATE.test(filters.to)
      ? "Choose a start and an end date."
      : filters.to < filters.from
        ? "The end date cannot be before the start date."
        : null;

  // The address of the report for the filters as they stand. Filters go by
  // id, never by name, so no name ends up in an address.
  const params = new URLSearchParams({ from: filters.from, to: filters.to });
  if (filters.customer_id) params.set("customer_id", filters.customer_id);
  if (filters.instructor) params.set("instructor", filters.instructor);
  if (filters.scored) params.set("scored", "true");
  const query = params.toString();

  useEffect(() => {
    if (!ready || periodError) return;
    let live = true;
    setLoading(true);
    gemsFetch<PastPerformanceReport>(`${API}?${query}`)
      .then((r) => {
        if (!live) return;
        setReport(r);
        setLoadError(null);
      })
      .catch((err) => live && setLoadError(errorMessage(err)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [query, ready, periodError]);

  // A customer or instructor picked for one period may have no events in
  // another, so changing a date clears both.
  const setPeriod = (patch: { from?: string; to?: string }) =>
    setFilters((f) => ({ ...f, ...patch, customer_id: "", instructor: "" }));

  const rows = report?.rows ?? [];
  const summary = report?.summary;
  const anyLeftOut = summary ? summary.instructor.left_out + summary.overall.left_out > 0 : false;

  return (
    <div>
      <GemsTabs />
      <PageIntro
        title="Past Performance"
        description="Training events in a period, with their customer, instructor, students and scores."
        actions={
          rows.length > 0 && !periodError ? (
            <Button asChild variant="outline">
              <a href={`${API}?${query}&format=xlsx`}>
                <Download className="h-4 w-4" aria-hidden="true" />
                Export to Excel
              </a>
            </Button>
          ) : undefined
        }
      />

      <div className="mt-6 flex flex-wrap items-end gap-3">
        <div className="w-40">
          <Input label="From" type="date" value={filters.from} onChange={(e) => setPeriod({ from: e.target.value })} />
        </div>
        <div className="w-40">
          <Input label="To" type="date" value={filters.to} onChange={(e) => setPeriod({ to: e.target.value })} />
        </div>
        <div className="w-56">
          <Select
            label="Customer"
            value={filters.customer_id}
            options={[{ label: "All customers", value: "" }, ...(report?.customers ?? [])]}
            onChange={(v) => setFilters((f) => ({ ...f, customer_id: v }))}
          />
        </div>
        <div className="w-56">
          <Select
            label="Instructor"
            value={filters.instructor}
            options={[{ label: "All instructors", value: "" }, ...(report?.instructors ?? [])]}
            onChange={(v) => setFilters((f) => ({ ...f, instructor: v }))}
          />
        </div>
        <label className="flex h-10 items-center gap-2 text-sm text-gray-700">
          <input
            type="checkbox"
            checked={filters.scored}
            onChange={(e) => setFilters((f) => ({ ...f, scored: e.target.checked }))}
          />
          Only events with a score
        </label>
      </div>
      <p className="mt-2 text-xs text-gray-500">
        An event is listed when it starts and ends inside the two dates. Archived events are not listed.
      </p>

      {summary && !periodError && !loadError && rows.length > 0 && (
        <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700">
          <p className="font-medium text-gray-900">
            {summary.events} {summary.events === 1 ? "event" : "events"}
          </p>
          <p className="mt-1">{averageText("instructor", summary.instructor)}</p>
          <p>{averageText("overall", summary.overall)}</p>
          <p className="mt-1 text-xs text-gray-500">
            Each score is taken as a share of its own base, because not every event is scored out of the same number.
            {anyLeftOut && " A score is left out when it has no base, or is above its base."}
          </p>
        </div>
      )}

      <div className="mt-4 rounded-lg border border-gray-200 bg-white">
        {periodError ?? loadError ? (
          <EmptyState
            title={periodError ? "Choose a period" : "Could not load the report"}
            description={periodError ?? loadError ?? undefined}
          />
        ) : !loading && rows.length === 0 ? (
          <EmptyState title="No training events found" description="Try a wider period, or clear the filters." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Status</TableHead>
                <TableHead>Event ID</TableHead>
                <TableHead>Start</TableHead>
                <TableHead>End</TableHead>
                <TableHead>Customer</TableHead>
                <TableHead>Description</TableHead>
                <TableHead>Instructor</TableHead>
                <TableHead className="text-right">Students</TableHead>
                <TableHead className="text-right">Instructor score</TableHead>
                <TableHead className="text-right">Overall score</TableHead>
                <TableHead className="text-right">Score base</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <EventStatusBadge code={row.status_code} label={row.status_label} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap font-medium">
                    <Link href={`/gems/events/${row.id}`} className="text-primary-600 hover:underline">
                      {row.event_code}
                    </Link>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{formatDate(row.start_date)}</TableCell>
                  <TableCell className="whitespace-nowrap">{formatDate(row.end_date)}</TableCell>
                  <TableCell>{row.customer}</TableCell>
                  <TableCell>{row.description}</TableCell>
                  <TableCell>{row.instructor}</TableCell>
                  <TableCell className="text-right">{row.students ?? ""}</TableCell>
                  <TableCell className="text-right">{row.instructor_score ?? ""}</TableCell>
                  <TableCell className="text-right">{row.overall_score ?? ""}</TableCell>
                  <TableCell className="text-right">{row.score_base ?? ""}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </div>
  );
}
