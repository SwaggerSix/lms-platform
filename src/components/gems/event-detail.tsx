"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Lock, Unlock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select, type SelectOption } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import GemsTabs from "@/components/layout/gems-tabs";
import { errorMessage, gemsFetch } from "@/lib/gems/client";
import EventClassSessions, { type ClassSession } from "./event-class-sessions";
import { EVENT_TYPE_OPTIONS, EventStatusBadge } from "./event-status";
import { formChanges, formatDateRange, formatDateTime, personName } from "./format";
import {
  contactLabel, courseLabel, locationLabel, nameMap, optionsFor, useGemsLookups,
} from "./use-gems-lookups";

// ─────────────────────────────────────────────────────────────────
// One training event: its fields on tabs, and the actions that are
// requests of their own (change status, lock or unlock, archive).
//
// The database is the authority on the rules. A locked event refuses
// edits and an unlock must be sent alone, so this screen disables the
// form while locked and sends lock, unlock and archive as single-field
// updates. Whatever the database refuses is shown as it says it.
// ─────────────────────────────────────────────────────────────────

type EventItem = Record<string, unknown> & {
  id: string;
  event_code: string;
  status_code: string;
  start_date: string;
  end_date: string;
  locked: boolean;
  archived: boolean;
};

interface StatusChange {
  id: string;
  from_status: string | null;
  to_status: string;
  changed_by: string | null;
  changed_at: string;
  reason: string | null;
}

type Form = Record<string, string | boolean>;

// The editable fields. Text and pick-list fields are held as strings ("" for
// empty); the two delivery flags as booleans.
const TEXT_FIELDS = [
  "event_type", "course_id", "course_product_code", "customer_id", "division_id",
  "start_date", "end_date", "start_time", "end_time", "time_zone", "length_days", "expected_students",
  "training_location_id", "training_contact_id", "shipping_location_id", "shipping_contact_id",
  "instructor_user_id", "instructor_status", "program_manager_user_id", "logistics_manager_user_id",
  "ordered_by_user_id", "order_date", "material_delivery_date", "scheduled_delivery_date",
  "print_order_no", "course_notes", "management_notes",
] as const;
const FLAG_FIELDS = ["deliver_materials_by_email", "deliver_materials_by_print"] as const;
const NUMBER_FIELDS = new Set(["length_days", "expected_students"]);
const TIME_FIELDS = new Set(["start_time", "end_time"]);

/** The event as form values. Times lose their seconds to match <input type="time">. */
function toForm(item: EventItem): Form {
  const form: Form = {};
  for (const key of TEXT_FIELDS) {
    const value = item[key] === null || item[key] === undefined ? "" : String(item[key]);
    form[key] = TIME_FIELDS.has(key) ? value.slice(0, 5) : value;
  }
  for (const key of FLAG_FIELDS) form[key] = item[key] === true;
  return form;
}

/** Changed fields in the API's types: numbers as numbers, emptied fields as null. */
function eventChanges(form: Form, item: EventItem): Record<string, unknown> {
  const changes = formChanges(form, toForm(item));
  for (const key of Object.keys(changes)) {
    if (NUMBER_FIELDS.has(key) && changes[key] !== null) changes[key] = Number(changes[key]);
  }
  return changes;
}

const NONE: SelectOption = { label: "— None —", value: "" };
const LOOKUPS = ["reference", "customers", "locations", "contacts", "people"] as const;

interface Props {
  eventId: string;
  canEdit: boolean;
  /** An LMS administrator, who can open the class session pages that hold rosters. */
  isAdmin?: boolean;
}

export default function EventDetail({ eventId, canEdit, isAdmin = false }: Props) {
  const toast = useToast();
  const lookups = useGemsLookups(LOOKUPS);

  const [item, setItem] = useState<EventItem | null>(null);
  const [history, setHistory] = useState<StatusChange[]>([]);
  const [sessions, setSessions] = useState<ClassSession[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<Form>({});
  const [tab, setTab] = useState("details");
  const [busy, setBusy] = useState(false);

  const [statusOpen, setStatusOpen] = useState(false);
  const [nextStatus, setNextStatus] = useState("");
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await gemsFetch<{ item: EventItem; status_history: StatusChange[]; class_sessions: ClassSession[] }>(
        `/api/gems/events/${eventId}`
      );
      setItem(r.item);
      setForm(toForm(r.item));
      setHistory(r.status_history);
      setSessions(r.class_sessions);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [eventId]);

  useEffect(() => {
    load();
  }, [load]);

  const statusLabels = useMemo(() => new Map(lookups.statuses.map((s) => [s.code, s.label])), [lookups.statuses]);
  const peopleNames = useMemo(() => nameMap(lookups.people, personName), [lookups.people]);
  const changes = useMemo(() => (item ? eventChanges(form, item) : {}), [form, item]);
  const dirty = Object.keys(changes).length > 0;

  if (loadError) {
    return (
      <div>
        <GemsTabs />
        <EmptyState
          title="Could not open this event"
          description={loadError}
          action={
            <Link href="/gems/events" className="text-sm text-primary-600 hover:underline">
              Back to training events
            </Link>
          }
        />
      </div>
    );
  }
  if (!item) return <p className="p-6 text-sm text-gray-500">Loading…</p>;

  const readOnly = !canEdit || item.locked;
  const set = (key: string, value: string | boolean) => setForm((f) => ({ ...f, [key]: value }));
  const value = (key: string) => String(form[key] ?? "");

  /** Send one request, then reload so the screen shows what the database now holds. */
  async function run(request: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await request();
      toast.success(done);
      await load();
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const patch = (body: Record<string, unknown>, done: string) =>
    run(() => gemsFetch(`/api/gems/events/${eventId}`, { method: "PATCH", body }), done);

  function save() {
    if (value("end_date") < value("start_date")) return toast.error("The end date cannot be before the start date");
    return patch(changes, "Event saved");
  }

  async function changeStatus() {
    const ok = await run(
      () =>
        gemsFetch(`/api/gems/events/${eventId}/status`, {
          method: "POST",
          body: { status_code: nextStatus, ...(reason.trim() ? { reason: reason.trim() } : {}) },
        }),
      "Status changed"
    );
    if (ok) setStatusOpen(false);
  }

  // Choosing a course also fills in its GEMS product code, when it has one.
  function chooseCourse(courseId: string) {
    const code = lookups.courses.find((c) => c.id === courseId)?.gems_course_code;
    setForm((f) => ({ ...f, course_id: courseId, ...(code ? { course_product_code: code } : {}) }));
  }

  // A location or contact picker offers the event's customer's own records
  // and shared ones (no customer), plus whatever the event already points at.
  const customerId = value("customer_id");
  const choices = <T extends { id: string; customer_id: string | null; is_active?: boolean }>(
    rows: T[],
    label: (row: T) => string,
    key: string
  ) =>
    optionsFor(
      rows.filter((r) => !customerId || r.customer_id === customerId || r.customer_id === null || r.id === value(key)),
      label,
      value(key)
    );

  const field = (key: string, label: string, type: "text" | "date" | "time" | "number" = "text") => (
    <Input
      label={label}
      type={type}
      value={value(key)}
      disabled={readOnly}
      min={type === "number" ? 0 : undefined}
      step={key === "length_days" ? "0.5" : undefined}
      onChange={(e) => set(key, e.target.value)}
    />
  );
  const pick = (key: string, label: string, options: SelectOption[], onChange?: (v: string) => void) => {
    // A saved choice that is no longer in the list (say, an instructor who
    // has left) is kept and shown, so the field does not read as empty.
    const current = value(key);
    const missing = current !== "" && !options.some((o) => o.value === current);
    return (
      <Select
        label={label}
        value={current}
        disabled={readOnly}
        options={[NONE, ...options, ...(missing ? [{ label: "(no longer available)", value: current }] : [])]}
        onChange={onChange ?? ((v) => set(key, v))}
      />
    );
  };
  const person = (key: string, label: string) =>
    pick(key, label, lookups.people.map((p) => ({ label: personName(p), value: p.id })));
  const flag = (key: string, label: string) => (
    <label className="flex items-center gap-2 text-sm text-gray-700">
      <input type="checkbox" checked={form[key] === true} disabled={readOnly} onChange={(e) => set(key, e.target.checked)} />
      {label}
    </label>
  );
  const notes = (key: string, label: string) => (
    <Textarea label={label} rows={8} value={value(key)} disabled={readOnly} onChange={(e) => set(key, e.target.value)} />
  );
  const grid = "grid grid-cols-1 gap-4 pt-4 sm:grid-cols-2 lg:grid-cols-3";

  return (
    <div>
      <GemsTabs />
      <Link href="/gems/events" className="mb-3 inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-700">
        <ArrowLeft className="h-4 w-4" /> Training events
      </Link>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-gray-900">Event {item.event_code}</h1>
            <EventStatusBadge code={item.status_code} label={statusLabels.get(item.status_code)} />
            {item.locked && (
              <span className="inline-flex items-center gap-1 text-sm text-gray-500">
                <Lock className="h-4 w-4" /> Locked
              </span>
            )}
            {item.archived && <span className="text-sm text-gray-500">Archived</span>}
          </div>
          <p className="mt-1 text-sm text-gray-500">
            {formatDateRange(item.start_date, item.end_date)}
            {sessions.length > 0 && ` · ${sessions.length} class session${sessions.length === 1 ? "" : "s"} linked`}
          </p>
        </div>

        {canEdit && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              variant="outline"
              disabled={item.locked || dirty || busy}
              onClick={() => {
                setNextStatus(item.status_code);
                setReason("");
                setStatusOpen(true);
              }}
            >
              Change status
            </Button>
            {item.locked ? (
              <Button variant="outline" disabled={busy} onClick={() => patch({ locked: false }, "Event unlocked")}>
                <Unlock className="h-4 w-4" /> Unlock
              </Button>
            ) : (
              <Button variant="outline" disabled={dirty || busy} onClick={() => patch({ locked: true }, "Event locked")}>
                <Lock className="h-4 w-4" /> Lock
              </Button>
            )}
            <Button
              variant="outline"
              disabled={item.locked || dirty || busy}
              onClick={() => patch({ archived: !item.archived }, item.archived ? "Event restored" : "Event archived")}
            >
              {item.archived ? "Restore" : "Archive"}
            </Button>
            <Button disabled={readOnly || !dirty} loading={busy} onClick={save}>
              Save
            </Button>
          </div>
        )}
      </div>

      {item.locked && (
        <p className="mt-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          This event is locked, so it cannot be edited or have its status changed.
          {canEdit && " Unlock it to make changes."}
        </p>
      )}
      {canEdit && !item.locked && dirty && (
        <p className="mt-4 text-sm text-gray-500">You have unsaved changes. Save them before changing status, locking or archiving.</p>
      )}

      <Tabs value={tab} onChange={setTab} className="mt-6">
        <TabsList>
          <TabsTrigger value="details">Details</TabsTrigger>
          <TabsTrigger value="people">People</TabsTrigger>
          <TabsTrigger value="logistics">Logistics</TabsTrigger>
          <TabsTrigger value="notes">Notes</TabsTrigger>
          <TabsTrigger value="sessions">Class sessions</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
        </TabsList>

        <TabsContent value="details">
          <div className={grid}>
            <Select
              label="Event type"
              value={value("event_type")}
              disabled={readOnly}
              options={EVENT_TYPE_OPTIONS}
              onChange={(v) => set("event_type", v)}
            />
            {pick("course_id", "Course", lookups.courses.map((c) => ({ label: courseLabel(c), value: c.id })), chooseCourse)}
            {field("course_product_code", "GEMS product code")}
            {typeof item.gems_course_name === "string" && form.course_id === "" && (
              <p className="text-sm text-gray-600 sm:col-span-2 lg:col-span-3">
                Course in GEMS: {item.gems_course_name}. No LMS course is linked to it, so the Course field is empty.
              </p>
            )}
            {pick("customer_id", "Customer", optionsFor(lookups.customers, (c) => c.name, value("customer_id")))}
            {pick("division_id", "Division", optionsFor(lookups.divisions, (d) => d.name, value("division_id")))}
            {field("expected_students", "Expected students", "number")}
            {field("start_date", "Start date", "date")}
            {field("end_date", "End date", "date")}
            {field("length_days", "Length (days)", "number")}
            {field("start_time", "Start time", "time")}
            {field("end_time", "End time", "time")}
            {field("time_zone", "Time zone")}
            {pick(
              "training_location_id",
              "Training location",
              choices(lookups.locations, locationLabel, "training_location_id")
            )}
            {pick(
              "training_contact_id",
              "Training contact",
              choices(lookups.contacts, contactLabel, "training_contact_id")
            )}
          </div>
        </TabsContent>

        <TabsContent value="people">
          {typeof item.gems_instructor_name === "string" && form.instructor_user_id === "" && (
            <p className="pt-4 text-sm text-gray-600">
              Instructor in GEMS: {item.gems_instructor_name}. No LMS account is linked to them, so the Instructor
              field is empty.
            </p>
          )}
          <div className={grid}>
            {person("instructor_user_id", "Instructor")}
            {pick("instructor_status", "Instructor status", [
              { label: "Available", value: "available" },
              { label: "Not available", value: "not_available" },
            ])}
            {person("program_manager_user_id", "Program manager")}
            {person("logistics_manager_user_id", "Logistics manager")}
            {person("ordered_by_user_id", "Materials ordered by")}
          </div>
        </TabsContent>

        <TabsContent value="logistics">
          <div className={grid}>
            {pick(
              "shipping_location_id",
              "Shipping location",
              choices(lookups.locations, locationLabel, "shipping_location_id")
            )}
            {pick(
              "shipping_contact_id",
              "Shipping contact",
              choices(lookups.contacts, contactLabel, "shipping_contact_id")
            )}
            {field("print_order_no", "Print order number")}
            {field("order_date", "Order date", "date")}
            {field("material_delivery_date", "Materials due", "date")}
            {field("scheduled_delivery_date", "Scheduled delivery", "date")}
            {flag("deliver_materials_by_email", "Deliver materials by email")}
            {flag("deliver_materials_by_print", "Deliver printed materials")}
          </div>
        </TabsContent>

        <TabsContent value="notes">
          <div className="grid grid-cols-1 gap-4 pt-4 lg:grid-cols-2">
            {notes("course_notes", "Course notes")}
            {notes("management_notes", "Management notes")}
          </div>
        </TabsContent>

        <TabsContent value="sessions">
          <EventClassSessions
            sessions={sessions}
            eventCourseId={typeof item.course_id === "string" ? item.course_id : null}
            expectedStudents={typeof item.expected_students === "number" ? item.expected_students : null}
            canOpenRosters={isAdmin}
          />
        </TabsContent>

        <TabsContent value="history">
          <div className="mt-4 rounded-lg border border-gray-200 bg-white">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Change</TableHead>
                  <TableHead>By</TableHead>
                  <TableHead>Reason</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.map((h) => (
                  <TableRow key={h.id}>
                    <TableCell className="whitespace-nowrap">{formatDateTime(h.changed_at)}</TableCell>
                    <TableCell>
                      {h.from_status ? `${statusLabels.get(h.from_status) ?? h.from_status} → ` : ""}
                      {statusLabels.get(h.to_status) ?? h.to_status}
                    </TableCell>
                    <TableCell>{h.changed_by ? peopleNames.get(h.changed_by) ?? "" : ""}</TableCell>
                    <TableCell>{h.reason ?? ""}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <p className="mt-2 text-xs text-gray-500">Status changes are recorded automatically and cannot be edited.</p>
        </TabsContent>
      </Tabs>

      <Modal
        isOpen={statusOpen}
        onClose={() => setStatusOpen(false)}
        title={`Change status of ${item.event_code}`}
        footer={
          <>
            <Button variant="outline" onClick={() => setStatusOpen(false)}>
              Cancel
            </Button>
            <Button onClick={changeStatus} loading={busy} disabled={nextStatus === item.status_code}>
              Change status
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Select
            label="New status"
            value={nextStatus}
            options={lookups.statuses
              .filter((s) => s.is_active || s.code === item.status_code)
              .map((s) => ({ label: s.label, value: s.code }))}
            onChange={setNextStatus}
          />
          <Textarea
            label="Reason (kept in the event's history)"
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
      </Modal>
    </div>
  );
}
