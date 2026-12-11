"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageIntro } from "@/components/ui/page-intro";
import { Select } from "@/components/ui/select";
import GemsTabs from "@/components/layout/gems-tabs";
import { errorMessage, gemsFetch } from "@/lib/gems/client";
import { cn } from "@/utils/cn";
import { eventsByDay, monthTitle, monthWeeks, shiftMonth } from "./calendar-grid";
import { EVENT_TYPE_OPTIONS, eventCalendarTone } from "./event-status";
import { formatDate, formatDateRange, localIsoDate, personName } from "./format";
import { nameMap, optionsFor, useGemsLookups } from "./use-gems-lookups";

// Training events on a month calendar. An event shows on every day from its
// start date to its end date; each entry opens the event. Read-only: events
// are created and changed on the Training Events tab and the event's page.

interface CalendarEvent {
  id: string;
  event_code: string;
  status_code: string;
  event_type: string;
  course_id: string | null;
  course_product_code: string | null;
  gems_course_name: string | null;
  start_date: string;
  end_date: string;
  instructor_user_id: string | null;
  gems_instructor_name: string | null;
  customer: { id: string; name: string } | null;
}

// One request per month. A month with more events than this says so rather
// than showing a calendar that looks complete and is not.
const MOST_EVENTS = 1000;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const LOOKUPS = ["reference", "customers", "people"] as const;

export default function EventsCalendar({ initialMonth }: { initialMonth: string | null }) {
  const lookups = useGemsLookups(LOOKUPS);

  // With no month in the address the calendar opens on this month. "Today"
  // is read once the page is in the browser, because it can differ from the
  // server's, and the two renders must match.
  const [month, setMonth] = useState<string | null>(initialMonth);
  const [today, setToday] = useState("");
  useEffect(() => {
    const now = localIsoDate();
    setToday(now);
    setMonth((m) => m ?? now.slice(0, 7));
  }, []);

  const [filters, setFilters] = useState({ status: "", customer_id: "" });
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const weeks = useMemo(() => (month ? monthWeeks(month) : []), [month]);
  const days = useMemo(() => weeks.flat(), [weeks]);
  const byDay = useMemo(() => eventsByDay(events, days), [events, days]);

  function show(next: string) {
    setMonth(next);
    // Keeps the month in the address without loading the page again.
    window.history.replaceState(null, "", `/gems/calendar?month=${next}`);
  }

  useEffect(() => {
    if (days.length === 0) return;
    // Moving on before an answer arrives must not let the earlier month's
    // events land on the later month's calendar.
    let current = true;
    setLoading(true);
    const params = new URLSearchParams({
      ends_from: days[0],
      to: days[days.length - 1],
      limit: String(MOST_EVENTS),
    });
    if (filters.status) params.set("status", filters.status);
    if (filters.customer_id) params.set("customer_id", filters.customer_id);
    gemsFetch<{ items: CalendarEvent[]; total: number }>(`/api/gems/events?${params}`)
      .then((r) => {
        if (!current) return;
        setEvents(r.items);
        setTotal(r.total);
        setLoadError(null);
      })
      .catch((err) => {
        if (current) setLoadError(errorMessage(err));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [days, filters]);

  const statusLabels = useMemo(() => new Map(lookups.statuses.map((s) => [s.code, s.label])), [lookups.statuses]);
  const courseTitles = useMemo(() => nameMap(lookups.courses, (c) => c.title), [lookups.courses]);
  const peopleNames = useMemo(() => nameMap(lookups.people, personName), [lookups.people]);
  const statusOptions = lookups.statuses.filter((s) => s.is_active).map((s) => ({ label: s.label, value: s.code }));

  const what = (e: CalendarEvent) =>
    (e.course_id && courseTitles.get(e.course_id)) ||
    e.gems_course_name ||
    e.course_product_code ||
    EVENT_TYPE_OPTIONS.find((t) => t.value === e.event_type)?.label ||
    "";
  // Everything about the event in words, for a screen reader and the hover
  // text: on the calendar itself the status is only a colour.
  const describe = (e: CalendarEvent) =>
    [
      e.event_code,
      what(e),
      e.customer?.name,
      e.instructor_user_id ? peopleNames.get(e.instructor_user_id) : e.gems_instructor_name,
      formatDateRange(e.start_date, e.end_date),
      statusLabels.get(e.status_code) ?? e.status_code,
    ]
      .filter(Boolean)
      .join(", ");

  const error = loadError ?? lookups.error;

  return (
    <div>
      <GemsTabs />
      <PageIntro title="Calendar" description="Training events by month. Select an event to open it." />

      <div className="mt-6 flex flex-wrap items-end gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {/* GEMS's history goes back years: a year at a time gets there without dozens of clicks. */}
          <Button variant="outline" size="sm" aria-label="Previous year" disabled={!month} onClick={() => month && show(shiftMonth(month, -12))}>
            <ChevronsLeft className="h-4 w-4" />
          </Button>
          <Button variant="outline" size="sm" aria-label="Previous month" disabled={!month} onClick={() => month && show(shiftMonth(month, -1))}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button variant="outline" size="sm" disabled={!today} onClick={() => show(today.slice(0, 7))}>
            Today
          </Button>
          <Button variant="outline" size="sm" aria-label="Next month" disabled={!month} onClick={() => month && show(shiftMonth(month, 1))}>
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button variant="outline" size="sm" aria-label="Next year" disabled={!month} onClick={() => month && show(shiftMonth(month, 12))}>
            <ChevronsRight className="h-4 w-4" />
          </Button>
          <h2 className="ml-2 whitespace-nowrap text-lg font-semibold text-gray-900" aria-live="polite">
            {month ? monthTitle(month) : ""}
          </h2>
        </div>
        <div className="ml-auto flex flex-wrap items-end gap-3">
          <div className="w-44">
            <Select
              label="Status"
              value={filters.status}
              options={[{ label: "All statuses", value: "" }, ...statusOptions]}
              onChange={(v) => setFilters((f) => ({ ...f, status: v }))}
            />
          </div>
          <div className="w-56">
            <Select
              label="Customer"
              value={filters.customer_id}
              options={[{ label: "All customers", value: "" }, ...optionsFor(lookups.customers, (c) => c.name, filters.customer_id)]}
              onChange={(v) => setFilters((f) => ({ ...f, customer_id: v }))}
            />
          </div>
        </div>
      </div>

      {total > events.length && (
        <p role="status" className="mt-3 text-sm text-amber-700">
          Showing the first {events.length} of {total} events in this period. Filter by status or customer to see the rest.
        </p>
      )}

      {error ? (
        <div className="mt-4 rounded-lg border border-gray-200 bg-white">
          <EmptyState title="Could not load the calendar" description={error} />
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <div
            role="table"
            aria-label={month ? `Training events, ${monthTitle(month)}` : "Training events"}
            aria-busy={loading}
            className={cn("min-w-[56rem] overflow-hidden rounded-lg border border-gray-200 bg-white", loading && "opacity-60")}
          >
            <div role="row" className="grid grid-cols-7 border-b border-gray-200 bg-gray-50">
              {WEEKDAYS.map((name) => (
                <div key={name} role="columnheader" className="px-2 py-2 text-xs font-medium uppercase tracking-wide text-gray-500">
                  <span aria-hidden="true">{name.slice(0, 3)}</span>
                  <span className="sr-only">{name}</span>
                </div>
              ))}
            </div>
            {weeks.map((week) => (
              <div key={week[0]} role="row" className="grid grid-cols-7 border-b border-gray-200 last:border-b-0">
                {week.map((day) => {
                  const inMonth = day.slice(0, 7) === month;
                  const dayEvents = byDay.get(day) ?? [];
                  return (
                    <div
                      key={day}
                      role="cell"
                      className={cn("min-h-28 border-r border-gray-200 p-1.5 last:border-r-0", !inMonth && "bg-gray-50")}
                    >
                      <div className="mb-1 flex justify-end">
                        <span
                          className={cn(
                            "flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs",
                            day === today ? "bg-primary-600 font-semibold text-white" : inMonth ? "text-gray-700" : "text-gray-400"
                          )}
                        >
                          <span aria-hidden="true">{Number(day.slice(8))}</span>
                          <span className="sr-only">
                            {formatDate(day)}
                            {day === today ? ", today" : ""}
                          </span>
                        </span>
                      </div>
                      {dayEvents.length > 0 && (
                        <ul className="space-y-1">
                          {dayEvents.map((e) => (
                            <li key={e.id}>
                              <Link
                                href={`/gems/events/${e.id}`}
                                title={describe(e)}
                                aria-label={describe(e)}
                                className={cn(
                                  "block truncate rounded border px-1.5 py-0.5 text-xs hover:brightness-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500",
                                  eventCalendarTone(e.status_code)
                                )}
                              >
                                <span className="font-medium">{e.event_code}</span> {what(e) || e.customer?.name}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}

      <ul className="mt-3 flex flex-wrap gap-2 text-xs" aria-label="Status colours">
        {lookups.statuses
          .filter((s) => s.is_active)
          .map((s) => (
            <li key={s.code} className={cn("rounded border px-1.5 py-0.5", eventCalendarTone(s.code))}>
              {s.label}
            </li>
          ))}
      </ul>
    </div>
  );
}
