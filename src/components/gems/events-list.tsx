"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Lock, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { PageIntro } from "@/components/ui/page-intro";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import GemsTabs from "@/components/layout/gems-tabs";
import { errorMessage, gemsFetch } from "@/lib/gems/client";
import { EVENT_TYPE_OPTIONS, EventStatusBadge } from "./event-status";
import { formatDateRange, localIsoDate, personName } from "./format";
import { courseLabel, nameMap, optionsFor, useGemsLookups } from "./use-gems-lookups";

// The training events list: filters, the grid, and "New event".

interface EventRow {
  id: string;
  event_code: string;
  status_code: string;
  event_type: string;
  course_id: string | null;
  course_product_code: string | null;
  /** What GEMS calls the course; shown when no LMS course is linked. */
  gems_course_name: string | null;
  start_date: string;
  end_date: string;
  expected_students: number | null;
  instructor_user_id: string | null;
  /** The instructor's name in GEMS, for an imported event whose instructor has no LMS account. */
  gems_instructor_name: string | null;
  locked: boolean;
  archived: boolean;
  customer: { id: string; name: string } | null;
}

const PAGE_SIZE = 100;
const LOOKUPS = ["reference", "customers", "people"] as const;
const NEW_EVENT = { start_date: "", end_date: "", event_type: "course", course_id: "", customer_id: "", status_code: "tentative" };

export default function EventsList({ canEdit }: { canEdit: boolean }) {
  const toast = useToast();
  const router = useRouter();
  const lookups = useGemsLookups(LOOKUPS);

  // Opens on events from the last 30 days onward: what a scheduler works on.
  // "From" is filled in once the page is in the browser, because "today"
  // there can differ from the server's, and the two renders must match.
  const [filters, setFilters] = useState({
    from: "", to: "", status: "", customer_id: "", q: "", include_archived: false,
  });
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setFilters((f) => ({ ...f, from: localIsoDate(-30) }));
    setReady(true);
  }, []);
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<EventRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState(NEW_EVENT);
  const [saving, setSaving] = useState(false);
  // Dialog fields carry ids of their own: the shared inputs derive theirs from
  // the label, and "Status" and "Customer" are also filters on this page.

  const setFilter = (patch: Partial<typeof filters>) => {
    setOffset(0);
    setFilters((f) => ({ ...f, ...patch }));
  };

  const load = useCallback(async () => {
    if (!ready) return;
    setLoading(true);
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
    for (const key of ["from", "to", "status", "customer_id"] as const) {
      if (filters[key]) params.set(key, filters[key]);
    }
    if (filters.q.trim()) params.set("q", filters.q.trim());
    if (filters.include_archived) params.set("include_archived", "true");
    try {
      const r = await gemsFetch<{ items: EventRow[]; total: number }>(`/api/gems/events?${params}`);
      setRows(r.items);
      setTotal(r.total);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [filters, offset, ready]);

  // Wait briefly after typing so each keystroke is not its own request.
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  const statusLabels = useMemo(() => new Map(lookups.statuses.map((s) => [s.code, s.label])), [lookups.statuses]);
  const courseTitles = useMemo(() => nameMap(lookups.courses, (c) => c.title), [lookups.courses]);
  const peopleNames = useMemo(() => nameMap(lookups.people, personName), [lookups.people]);
  const statusOptions = lookups.statuses.filter((s) => s.is_active).map((s) => ({ label: s.label, value: s.code }));

  async function create() {
    if (!draft.start_date || !draft.end_date) return toast.error("Start and end dates are required");
    if (draft.end_date < draft.start_date) return toast.error("The end date cannot be before the start date");
    const course = lookups.courses.find((c) => c.id === draft.course_id);
    setSaving(true);
    try {
      const r = await gemsFetch<{ item: { id: string; event_code: string } }>("/api/gems/events", {
        method: "POST",
        body: {
          start_date: draft.start_date,
          end_date: draft.end_date,
          event_type: draft.event_type,
          status_code: draft.status_code,
          ...(draft.customer_id ? { customer_id: draft.customer_id } : {}),
          ...(course ? { course_id: course.id } : {}),
          ...(course?.gems_course_code ? { course_product_code: course.gems_course_code } : {}),
        },
      });
      toast.success(`Event ${r.item.event_code} created`);
      router.push(`/gems/events/${r.item.id}`);
    } catch (err) {
      toast.error(errorMessage(err));
      setSaving(false);
    }
  }

  return (
    <div>
      <GemsTabs />
      <PageIntro
        title="Training Events"
        description="Every training event, with its customer, dates, instructor and status."
        actions={
          canEdit ? (
            <Button
              onClick={() => {
                setDraft(NEW_EVENT);
                setCreating(true);
              }}
            >
              <Plus className="h-4 w-4" /> New event
            </Button>
          ) : undefined
        }
      />

      <div className="mt-6 flex flex-wrap items-end gap-3">
        <div className="w-40">
          <Input label="From" type="date" value={filters.from} onChange={(e) => setFilter({ from: e.target.value })} />
        </div>
        <div className="w-40">
          <Input label="To" type="date" value={filters.to} onChange={(e) => setFilter({ to: e.target.value })} />
        </div>
        <div className="w-44">
          <Select
            label="Status"
            value={filters.status}
            options={[{ label: "All statuses", value: "" }, ...statusOptions]}
            onChange={(v) => setFilter({ status: v })}
          />
        </div>
        <div className="w-56">
          <Select
            label="Customer"
            value={filters.customer_id}
            options={[{ label: "All customers", value: "" }, ...optionsFor(lookups.customers, (c) => c.name, filters.customer_id)]}
            onChange={(v) => setFilter({ customer_id: v })}
          />
        </div>
        <div className="w-40">
          <Input label="Event code" placeholder="2027-014" value={filters.q} onChange={(e) => setFilter({ q: e.target.value })} />
        </div>
        <label className="flex h-10 items-center gap-2 text-sm text-gray-700">
          <input
            type="checkbox"
            checked={filters.include_archived}
            onChange={(e) => setFilter({ include_archived: e.target.checked })}
          />
          Show archived
        </label>
      </div>

      <div className="mt-4 rounded-lg border border-gray-200 bg-white">
        {loadError ?? lookups.error ? (
          <EmptyState title="Could not load training events" description={loadError ?? lookups.error ?? undefined} />
        ) : !loading && rows.length === 0 ? (
          <EmptyState
            title="No training events found"
            description="Try a wider date range, or clear the filters."
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Dates</TableHead>
                <TableHead>Course</TableHead>
                <TableHead>Customer</TableHead>
                <TableHead>Instructor</TableHead>
                <TableHead className="text-right">Students</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} className={row.archived ? "opacity-60" : undefined}>
                  <TableCell className="whitespace-nowrap font-medium">
                    <Link href={`/gems/events/${row.id}`} className="text-primary-600 hover:underline">
                      {row.event_code}
                    </Link>
                    {row.locked && <Lock className="ml-1.5 inline h-3.5 w-3.5 text-gray-400" aria-label="Locked" />}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{formatDateRange(row.start_date, row.end_date)}</TableCell>
                  <TableCell>
                    {(row.course_id && courseTitles.get(row.course_id)) ||
                      row.gems_course_name ||
                      row.course_product_code ||
                      EVENT_TYPE_OPTIONS.find((t) => t.value === row.event_type)?.label}
                  </TableCell>
                  <TableCell>{row.customer?.name ?? ""}</TableCell>
                  <TableCell>
                    {row.instructor_user_id
                      ? peopleNames.get(row.instructor_user_id) ?? ""
                      : row.gems_instructor_name ?? ""}
                  </TableCell>
                  <TableCell className="text-right">{row.expected_students ?? ""}</TableCell>
                  <TableCell>
                    <EventStatusBadge code={row.status_code} label={statusLabels.get(row.status_code)} />
                    {row.archived && <span className="ml-2 text-xs text-gray-500">Archived</span>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      {total > 0 && (
        <div className="mt-3 flex items-center justify-between text-sm text-gray-600">
          <span>
            {offset + 1}–{Math.min(offset + PAGE_SIZE, total)} of {total}
          </span>
          {total > PAGE_SIZE && (
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
                Previous
              </Button>
              <Button size="sm" variant="outline" disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>
                Next
              </Button>
            </div>
          )}
        </div>
      )}

      <Modal
        isOpen={creating}
        onClose={() => setCreating(false)}
        title="New training event"
        size="lg"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreating(false)}>
              Cancel
            </Button>
            <Button onClick={create} loading={saving}>
              Create event
            </Button>
          </>
        }
      >
        <p className="mb-4 text-sm text-gray-500">
          The event code is assigned when the event is created. You can fill in the rest on the event&apos;s page.
        </p>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input
            id="new-event-start"
            label="Start date *"
            type="date"
            value={draft.start_date}
            onChange={(e) =>
              // A new event is usually one day: the end date follows the start until it is set.
              setDraft((d) => ({ ...d, start_date: e.target.value, end_date: d.end_date || e.target.value }))
            }
          />
          <Input
            id="new-event-end"
            label="End date *"
            type="date"
            value={draft.end_date}
            onChange={(e) => setDraft((d) => ({ ...d, end_date: e.target.value }))}
          />
          <Select
            id="new-event-type"
            label="Event type"
            value={draft.event_type}
            options={EVENT_TYPE_OPTIONS}
            onChange={(v) => setDraft((d) => ({ ...d, event_type: v }))}
          />
          <Select
            id="new-event-status"
            label="Status"
            value={draft.status_code}
            options={statusOptions}
            onChange={(v) => setDraft((d) => ({ ...d, status_code: v }))}
          />
          <Select
            id="new-event-course"
            label="Course"
            value={draft.course_id}
            options={[{ label: "— None —", value: "" }, ...lookups.courses.map((c) => ({ label: courseLabel(c), value: c.id }))]}
            onChange={(v) => setDraft((d) => ({ ...d, course_id: v }))}
          />
          <Select
            id="new-event-customer"
            label="Customer"
            value={draft.customer_id}
            options={[{ label: "— None —", value: "" }, ...optionsFor(lookups.customers, (c) => c.name)]}
            onChange={(v) => setDraft((d) => ({ ...d, customer_id: v }))}
          />
        </div>
      </Modal>
    </div>
  );
}
