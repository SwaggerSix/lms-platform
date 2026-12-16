import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));

import { createServiceClient } from "@/lib/supabase/service";
import { MAX_LISTED, catchUpStalled, compareGems } from "@/lib/gems/import/compare";
import {
  mapContact,
  mapCustomer,
  mapEvent,
  mapLocation,
  type MapContext,
  type Row,
} from "@/lib/gems/import/mapping";
import { mergeRecord, sameValue } from "@/lib/gems/import/merge";
import { importGems } from "@/lib/gems/import/run";

// The GEMS import: its mapping rules, its merge rule, and whole runs
// against an in-memory stand-in for the database. All data is fictional.

// ─── Mapping ─────────────────────────────────────────────────

function context(overrides: Partial<MapContext> = {}): MapContext {
  return {
    idOf: (target, gemsId) => (gemsId === null ? null : `${target}-${gemsId}`),
    statusByGemsLabel: new Map([["scheduled", "scheduled"], ["canceled", "canceled"]]),
    products: new Map([
      [7, { code: "EX-101", name: "Example Course" }],
      [9, { code: null, name: "Course Without A Code" }],
    ]),
    courseIdByProductId: new Map(),
    courseIdByProductCode: new Map([["ex-101", "course-1"]]),
    instructors: new Map([
      [4, { name: "Example Instructor", userId: null }],
      [5, { name: "Linked Instructor", userId: "user-5" }],
    ]),
    programManagerUserIds: new Map([[2, "user-pm"]]),
    locationCustomerGemsId: new Map([[30, 1]]),
    ...overrides,
  };
}

const fieldsOf = (mapped: ReturnType<typeof mapEvent>) => {
  if ("skip" in mapped) throw new Error(`skipped: ${mapped.skip}`);
  return mapped;
};

describe("GEMS import mapping", () => {
  it("maps a customer, joining address lines and falling back to its code for a name", () => {
    const mapped = fieldsOf(
      mapCustomer({
        customerId: 1, customerName: " ", customerCode: "EXA", address1: "1 Example St", address2: "Suite 2",
        address3: "Floor 3", city: "Exampleton", state: "EX", zipCode: "00001", contactNo: "", phoneNo: "555-0100",
        email: " office@example.test ", country: "", sponsor: "Example Sponsor", isActive: false,
      })
    );
    expect(mapped.create).toEqual({ gems_id: 1 });
    expect(mapped.fields).toEqual({
      name: "EXA", customer_code: "EXA", address_line1: "1 Example St", address_line2: "Suite 2, Floor 3",
      city: "Exampleton", state: "EX", postal_code: "00001", phone: "555-0100", email: "office@example.test",
      country: null, sponsor: "Example Sponsor", notes: null, is_active: false,
    });
    expect(mapped.notes).toEqual([]);
    expect(fieldsOf(mapCustomer({ customerId: 2 })).notes).toEqual(["has no name in GEMS"]);
    expect(mapCustomer({ customerId: 0 })).toEqual({ skip: "no customer id" });
  });

  it("notes a location whose customer the LMS does not have", () => {
    const mapped = fieldsOf(mapLocation({ courseLocationId: 30, name: "Example Hall", customerId: 9 }, context({ idOf: () => null })));
    expect(mapped.create).toEqual({ gems_source: "CourseLocation", gems_id: 30, location_type: "training" });
    expect(mapped.fields).toMatchObject({ name: "Example Hall", customer_id: null, is_virtual: false, is_active: true });
    expect(mapped.notes).toEqual(["its customer is not in the LMS"]);
  });

  it("maps a location's time zone and mailing address", () => {
    const mapped = fieldsOf(
      mapLocation(
        {
          courseLocationId: 31, name: "Example Annex", timeZone: "ET", mailingAddress1: "PO Box 1", mailingAddress2: "Mail Stop 2",
          mailingAddress3: "", mailingCity: "Exampleton", mailingState: "EX", mailingZipCode: "00002",
        },
        context()
      )
    );
    expect(mapped.fields).toMatchObject({
      time_zone: "ET", mailing_address_line1: "PO Box 1", mailing_address_line2: "Mail Stop 2", mailing_city: "Exampleton",
      mailing_state: "EX", mailing_postal_code: "00002", address_line1: null,
    });
  });

  it("splits a contact's one name and takes its customer from its location", () => {
    const mapped = fieldsOf(
      mapContact({ courseLocationPocId: 8, courseLocationId: 30, name: "Pat Example Person", pocType: "both", emailAddress: "pat@example.test" }, context())
    );
    expect(mapped.fields).toMatchObject({
      first_name: "Pat", last_name: "Example Person", contact_type: "training", email: "pat@example.test",
      location_id: "location-30", customer_id: "customer-1",
    });
    expect(fieldsOf(mapContact({ courseLocationPocId: 9, name: "Mononym", pocType: "Shipping" }, context())).fields).toMatchObject({
      first_name: "Mononym", last_name: null, contact_type: "shipping",
    });
    expect(mapContact({ courseLocationPocId: 10, name: "", emailAddress: null }, context())).toEqual({
      skip: "has neither a name nor an email in GEMS",
    });
  });

  const event = {
    eventId: 50, eventCode: "2031-004", courseStatus: "Scheduled", startDate: "2031-03-03T00:00:00",
    endDate: "2031-03-05T00:00:00", startTime: "0001-01-01T08:30:00", endTime: "0001-01-01T16:00:00",
    length: 3, noOfStudents: 0, courseProductId: 7, customerId: 1, custDivisionId: null, divisionId: 2,
    courseLocationId: 30, trainingPocId: 8, instructorId: 4, programManagerId: 2, timeZone: "ET",
    deliveryByEmail: true, locked: false, archive: false, courseFee: 12345,
  };

  it("maps an event's schedule, links and people, and leaves money out", () => {
    const mapped = fieldsOf(mapEvent(event, context()));
    expect(mapped.create).toEqual({ gems_id: 50, event_code: "2031-004" });
    expect(mapped.fields).toMatchObject({
      status_code: "scheduled", course_id: "course-1", course_product_code: "EX-101", customer_id: "customer-1",
      gems_course_product_id: 7, gems_course_name: "Example Course",
      customer_division_id: null, division_id: "division-2", training_location_id: "location-30",
      training_contact_id: "contact-8", start_date: "2031-03-03", end_date: "2031-03-05", start_time: "08:30:00",
      end_time: "16:00:00", time_zone: "ET", length_days: 3, expected_students: null, instructor_user_id: null,
      gems_instructor_id: 4, gems_instructor_name: "Example Instructor", program_manager_user_id: "user-pm",
      deliver_materials_by_email: true, deliver_materials_by_print: false, locked: false, archived: false,
    });
    expect(Object.keys(mapped.fields).some((k) => /fee|invoice|expense/i.test(k))).toBe(false);
    expect(mapped.notes).toEqual([]);
    expect(fieldsOf(mapEvent({ ...event, instructorId: 5 }, context())).fields.instructor_user_id).toBe("user-5");
    expect(mapped.fields.shipping_contact_id).toBeNull();
    expect(fieldsOf(mapEvent({ ...event, shippingPocId: 9 }, context())).fields.shipping_contact_id).toBe("contact-9");
  });

  it("keeps GEMS's own id and name for a course that has no product code", () => {
    // Most GEMS course products have no code, so the code alone would show nothing.
    expect(fieldsOf(mapEvent({ ...event, courseProductId: 9 }, context())).fields).toMatchObject({
      course_id: null, course_product_code: null, gems_course_product_id: 9, gems_course_name: "Course Without A Code",
    });
    expect(fieldsOf(mapEvent({ ...event, courseProductId: 0 }, context())).fields).toMatchObject({
      course_id: null, course_product_code: null, gems_course_product_id: null, gems_course_name: null,
    });
    // A product GEMS's list does not have: its id is kept, so it can still be matched.
    expect(fieldsOf(mapEvent({ ...event, courseProductId: 12 }, context())).fields).toMatchObject({
      course_id: null, gems_course_product_id: 12, gems_course_name: null,
    });
  });

  it("links the course an administrator matched, ahead of the product code", () => {
    const matched = context({ courseIdByProductId: new Map([[7, "course-chosen"], [9, "course-for-9"]]) });
    expect(fieldsOf(mapEvent(event, matched)).fields).toMatchObject({ course_id: "course-chosen", course_product_code: "EX-101" });
    expect(fieldsOf(mapEvent({ ...event, courseProductId: 9 }, matched)).fields.course_id).toBe("course-for-9");
    // No match for this one: the product code still decides.
    expect(fieldsOf(mapEvent(event, context({ courseIdByProductId: new Map([[9, "course-for-9"]]) }))).fields.course_id).toBe("course-1");
  });

  it("notes links the LMS cannot follow and imports them empty", () => {
    const mapped = fieldsOf(mapEvent(event, context({ idOf: (target, gemsId) => (target === "customer" && gemsId ? "customer-1" : null) })));
    expect(mapped.fields).toMatchObject({ customer_id: "customer-1", training_location_id: null, division_id: null });
    expect(mapped.notes).toEqual([
      "its division is not in the LMS", "its training location is not in the LMS", "its training contact is not in the LMS",
    ]);
  });

  it.each([
    [{ eventCode: "TBD" }, "its event code is not in the form YYYY-NNN"],
    [{ startDate: "0001-01-01T00:00:00" }, "it has no start date"],
    [{ endDate: "2031-03-01T00:00:00" }, "its end date is before its start date"],
    [{ courseStatus: "Delivered" }, 'its status "Delivered" is not in the LMS\'s status list'],
    [{ courseStatus: "" }, "it has no status"],
  ])("skips an event the LMS could not hold: %j", (change, reason) => {
    expect(mapEvent({ ...event, ...change }, context())).toEqual({ skip: reason });
  });

  it("tells a blank event, with nothing to tell it by, from one that only lacks a code", () => {
    // As GEMS writes one: dates filled in, links as 0 or null, the rest empty.
    const blank = { eventId: 90, eventCode: "", courseStatus: null, courseProductId: 0, customerId: null, startDate: "2031-03-03T00:00:00" };
    expect(mapEvent(blank, context())).toEqual({ skip: "no event code, status, course or customer", blank: true });

    // Anything that says what the event is makes it one to look at, not a blank.
    for (const known of [{ courseStatus: "Scheduled" }, { courseProductId: 7 }, { customerId: 1 }]) {
      expect(mapEvent({ ...blank, ...known }, context())).toEqual({ skip: "its event code is not in the form YYYY-NNN" });
    }
  });
});

// ─── Merge ───────────────────────────────────────────────────

describe("GEMS import merge", () => {
  it("treats database spellings of the same value as equal", () => {
    expect(sameValue(9, "9.00")).toBe(true);
    expect(sameValue(null, undefined)).toBe(true);
    expect(sameValue("a", "a")).toBe(true);
    expect(sameValue("a", "b")).toBe(false);
    expect(sameValue(false, null)).toBe(false);
    expect(sameValue(0, null)).toBe(false);
  });

  it("follows GEMS where the LMS is untouched and keeps every LMS edit", () => {
    const snapshot = { a: "old", b: "old", c: "old", d: "old" };
    const result = mergeRecord(
      { a: "old", b: "new", c: "new", d: "new" }, // GEMS now: a unchanged, b-d changed
      snapshot,
      { a: "edited", b: "old", c: "new", d: "edited" } // LMS now
    );
    expect(result.changes).toEqual({ b: "new" });
    expect(result.conflicts).toEqual(["d"]);
    // The conflict keeps its old snapshot value, so it is reported again next run.
    expect(result.snapshot).toEqual({ a: "old", b: "new", c: "new", d: "old" });
    expect(result.snapshotChanged).toBe(true);
  });

  it("with no snapshot, adopts what already agrees and reports what differs", () => {
    const result = mergeRecord({ a: "same", b: "gems" }, null, { a: "same", b: "lms" });
    expect(result.changes).toEqual({});
    expect(result.conflicts).toEqual(["b"]);
    expect(result.snapshot).toEqual({ a: "same" });
  });

  it("fills a column added to the import later only where the LMS has nothing in it", () => {
    // The snapshot predates `email` and `country`: the import has never set them.
    const result = mergeRecord(
      { name: "Same", email: "office@example.test", country: "Exampleland" },
      { name: "Same" },
      { name: "Same", email: null, country: "Typed In The LMS" }
    );
    expect(result.changes).toEqual({ email: "office@example.test" });
    expect(result.conflicts).toEqual(["country"]);
    expect(result.snapshot).toEqual({ name: "Same", email: "office@example.test" });
  });

  it("reports no snapshot change when nothing moved", () => {
    const result = mergeRecord({ a: 1, b: null }, { a: 1, b: null }, { a: 1, b: null });
    expect(result).toMatchObject({ changes: {}, conflicts: [], snapshotChanged: false });
  });
});

// ─── Whole runs ──────────────────────────────────────────────

type Table = Record<string, unknown>[];
type Filter = (row: Record<string, unknown>) => boolean;

/**
 * An in-memory stand-in for the Supabase client: real rows, the filters the
 * import uses, and the database rules it relies on (unique codes, locked
 * events, status changes only through gems_set_event_status).
 */
function memoryDb(seed: Record<string, Table>) {
  const tables: Record<string, Table> = seed;
  const writes: Array<{ table: string; op: string }> = [];
  /** Set linkError to make gems_link_event_sessions fail with that message. */
  const rules: { linkError: string | null } = { linkError: null };
  let nextId = 1;
  const read = (row: Record<string, unknown>, column: string) => {
    const [base, key] = column.split("->>");
    return key ? (row[base] as Record<string, unknown> | null)?.[key] ?? null : row[column] ?? null;
  };
  const UNIQUE: Record<string, string[]> = { gems_training_events: ["event_code"], gems_customers: ["customer_code"] };

  const from = (table: string) => {
    const rows = (tables[table] ??= []);
    const filters: Filter[] = [];
    let op: "select" | "insert" | "update" | "upsert" = "select";
    let payload: Record<string, unknown>[] = [];
    let conflictKeys: string[] = [];
    let orderBy: string | null = null;
    let descending = false;
    let window: [number, number] | null = null;
    let columns = "";
    /** select(..., { head: true }): answer with how many rows match, not the rows. */
    let counting = false;

    const run = (): { data: unknown; error: { code?: string; message: string } | null } => {
      if (op === "insert") {
        for (const column of UNIQUE[table] ?? []) {
          const taken = new Set<unknown>(rows.map((r) => r[column]).filter((v) => v !== null && v !== undefined));
          for (const p of payload) {
            if (p[column] !== null && p[column] !== undefined && taken.has(p[column])) {
              return { data: null, error: { code: "23505", message: "duplicate key" } };
            }
            taken.add(p[column]);
          }
        }
        const made = payload.map((p) => ({ id: `${table}-${nextId++}`, ...p }));
        rows.push(...made);
        writes.push({ table, op });
        return { data: made, error: null };
      }
      if (op === "upsert") {
        for (const p of payload) {
          const existing = rows.find((r) => conflictKeys.every((k) => r[k] === p[k]));
          if (existing) Object.assign(existing, p);
          else rows.push({ ...p });
        }
        writes.push({ table, op });
        return { data: null, error: null };
      }
      const matched = rows.filter((r) => filters.every((f) => f(r)));
      if (counting) return { data: null, count: matched.length, error: null } as never;
      if (op === "update") {
        for (const row of matched) {
          if (table === "gems_training_events") {
            const values = payload[0];
            if ("status_code" in values) return { data: null, error: { code: "P0001", message: "Change an event status with gems_set_event_status" } };
            const unlockOnly = Object.keys(values).length === 1 && values.locked === false;
            if (row.locked === true && !unlockOnly) return { data: null, error: { code: "P0001", message: `Event ${row.event_code} is locked` } };
          }
          Object.assign(row, payload[0]);
        }
        writes.push({ table, op });
        return { data: null, error: null };
      }
      let out = [...matched];
      if (orderBy) {
        const column = orderBy;
        out.sort((a, b) => (a[column]! < b[column]! ? -1 : a[column]! > b[column]! ? 1 : 0) * (descending ? -1 : 1));
      }
      if (window) out = out.slice(window[0], window[1] + 1);
      // "config->flag" comes back as a column named after the key.
      const picked = columns.split(",").map((c) => c.trim()).filter((c) => /^\w+->\w+$/.test(c));
      if (picked.length > 0) {
        out = out.map((row) => ({
          ...row,
          ...Object.fromEntries(
            picked.map((c) => {
              const [base, key] = c.split("->");
              return [key, (row[base] as Record<string, unknown> | null)?.[key] ?? null];
            })
          ),
        }));
      }
      return { data: out, error: null };
    };

    const builder = {
      select: (selected = "", opts?: { head?: boolean }) => ((columns = selected), (counting = opts?.head === true), builder),
      insert: (values: Record<string, unknown>[] | Record<string, unknown>) => ((op = "insert"), (payload = [values].flat()), builder),
      update: (values: Record<string, unknown>) => ((op = "update"), (payload = [values]), builder),
      upsert: (values: Record<string, unknown>[], opts: { onConflict: string }) => (
        (op = "upsert"), (payload = values), (conflictKeys = opts.onConflict.split(",")), builder
      ),
      eq: (column: string, value: unknown) => (filters.push((r) => read(r, column) === value), builder),
      in: (column: string, values: unknown[]) => (filters.push((r) => values.includes(read(r, column))), builder),
      gte: (column: string, value: string) => (filters.push((r) => String(read(r, column)) >= value), builder),
      not: (column: string, _is: string, _null: null) => (filters.push((r) => read(r, column) !== null), builder),
      is: (column: string, _null: null) => (filters.push((r) => read(r, column) === null), builder),
      order: (column: string, opts?: { ascending?: boolean }) => ((orderBy = column), (descending = opts?.ascending === false), builder),
      range: (start: number, end: number) => ((window = [start, end]), builder),
      limit: (n: number) => ((window = [0, n - 1]), builder),
      single: async () => {
        const r = run();
        return r.error ? r : { data: (r.data as unknown[])[0] ?? null, error: null };
      },
      maybeSingle: async () => {
        const r = run();
        return r.error ? r : { data: (r.data as unknown[])[0] ?? null, error: null };
      },
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
    };
    return builder;
  };

  // As the database function does: a GEMS-made session with no link yet is
  // linked to the event with the same GEMS id; a dry run only counts them.
  const linkEventSessions = (dryRun: boolean) => {
    if (rules.linkError) return { data: null, error: { message: rules.linkError } };
    const links = (tables.gems_event_sessions ??= []);
    const missing = (tables.ilt_sessions ?? []).flatMap((session) => {
      const event =
        session.external_source === "gems"
          ? (tables.gems_training_events ?? []).find((e) => String(e.gems_id) === session.external_id)
          : undefined;
      const linked = links.some((l) => l.ilt_session_id === session.id);
      return event && !linked ? [{ event_id: event.id, ilt_session_id: session.id }] : [];
    });
    if (!dryRun && missing.length > 0) {
      links.push(...missing);
      writes.push({ table: "gems_event_sessions", op: "link" });
    }
    return { data: missing.length, error: null };
  };

  const rpc = async (fn: string, args: Record<string, unknown>) => {
    if (fn === "gems_link_event_sessions") return linkEventSessions(args.p_dry_run === true);
    if (fn !== "gems_set_event_status") throw new Error(`unexpected rpc ${fn}`);
    const row = (tables.gems_training_events ?? []).find((r) => r.id === args.p_event_id)!;
    if (row.locked === true) return { data: null, error: { code: "P0001", message: `Event ${row.event_code} is locked` } };
    row.status_code = args.p_status_code;
    (tables.gems_event_status_history ??= []).push({ event_id: row.id, to_status: args.p_status_code, reason: args.p_reason });
    writes.push({ table: "gems_training_events", op: "status" });
    return { data: true, error: null };
  };

  return { client: { from, rpc }, tables, writes, rules };
}

const INTEGRATION = "11111111-1111-4111-8111-111111111111";

function mirrored(entity: string, gemsId: number, payload: Record<string, unknown>, missing = false) {
  return { integration_id: INTEGRATION, entity, gems_id: String(gemsId), payload, missing_since: missing ? "2031-01-01T00:00:00Z" : null };
}

/** A small fictional GEMS, already mirrored, and an LMS with nothing imported. */
function seed() {
  return memoryDb({
    external_integrations: [{ id: INTEGRATION, provider: "gems", is_active: true, config: {} }],
    gems_event_statuses: [
      { code: "scheduled", gems_label: "Scheduled" },
      { code: "canceled", gems_label: "Canceled" },
    ],
    courses: [{ id: "course-1", metadata: { gems_course_code: "EX-101" } }, { id: "course-2", metadata: {} }],
    users: [{ id: "user-5", email: "linked@example.test" }],
    gems_mirror_records: [
      mirrored("Division", 2, { divisionId: 2, divisionDescription: "Example Division", divisionAbbreviation: "EXD", isActive: true }),
      mirrored("Customer", 1, { customerId: 1, customerName: "Example Agency A", customerCode: "EXA", city: "Exampleton", contactNo: "555-0100", email: "office@example.test", isActive: true }),
      mirrored("Customer", 3, { customerId: 3, customerName: "Former Agency", customerCode: "FRM", isActive: true }, true),
      mirrored("CustomerDivision", 6, { customerDivisionId: 6, customerId: 1, divisionDescription: "Example Office", divisionAbbreviation: "EO", isActive: true }),
      mirrored("CustomerDivision", 7, { customerDivisionId: 7, customerId: null, divisionDescription: "Orphan Office", isActive: true }),
      mirrored("CourseLocation", 30, { courseLocationId: 30, name: "Example Hall", customerId: 1, city: "Exampleton", timeZone: "ET", mailingAddress1: "PO Box 1", isActive: true }),
      mirrored("CourseLocationPoc", 8, { courseLocationPocId: 8, courseLocationId: 30, name: "Pat Example", pocType: "both", emailAddress: "pat@example.test", isActive: true }),
      mirrored("CourseProduct", 7, { courseProductId: 7, productCode: "EX-101", productDescription: "Example Course" }),
      mirrored("Instructor", 4, { instructorId: 4, fullName: "Example Instructor", email: "nobody@example.test" }),
      mirrored("Instructor", 5, { instructorId: 5, fullName: "Linked Instructor", email: "Linked@Example.test" }),
      mirrored("TrainingEvent", 50, {
        eventId: 50, eventCode: "2031-004", courseStatus: "Scheduled", startDate: "2031-03-03T00:00:00", endDate: "2031-03-05T00:00:00",
        length: 3, courseProductId: 7, customerId: 1, custDivisionId: 6, divisionId: 2, courseLocationId: 30, trainingPocId: 8,
        instructorId: 4, locked: false, archive: false,
      }),
      mirrored("TrainingEvent", 51, {
        eventId: 51, eventCode: "2031-005", courseStatus: "Scheduled", startDate: "2031-04-01T00:00:00", endDate: "2031-04-01T00:00:00",
        customerId: 1, divisionId: 2, instructorId: 5, locked: false, archive: false,
      }),
    ],
  });
}

async function run(db: ReturnType<typeof memoryDb>, dryRun = false) {
  vi.mocked(createServiceClient).mockReturnValue(db.client as never);
  db.writes.length = 0;
  return importGems({ dryRun, userId: "user-admin", now: new Date("2031-01-10T12:00:00Z") });
}

/** Change a mirrored record's fields, as a later mirror run would. */
function gemsChanges(db: ReturnType<typeof memoryDb>, entity: string, gemsId: number, change: Record<string, unknown>) {
  const record = db.tables.gems_mirror_records.find((r) => r.entity === entity && r.gems_id === String(gemsId))!;
  record.payload = { ...(record.payload as object), ...change };
}

const lmsRow = (db: ReturnType<typeof memoryDb>, table: string, gemsId: number) =>
  db.tables[table].find((r) => r.gems_id === gemsId) as Row & { id: string };

describe("importGems", () => {
  beforeEach(() => {
    vi.mocked(createServiceClient).mockReset();
  });

  it("creates every record type, linked to each other, and records the run", async () => {
    const db = seed();
    const result = await run(db);

    expect(result.status).toBe("completed");
    expect(result.stats.division).toMatchObject({ in_gems: 1, created: 1 });
    // The customer GEMS no longer returns is not created.
    expect(result.stats.customer).toMatchObject({ in_gems: 1, created: 1, gone: 0 });
    expect(result.stats.customer_division).toMatchObject({ in_gems: 2, created: 1, skipped: 1 });
    expect(result.stats.event).toMatchObject({ in_gems: 2, created: 2 });
    expect(result.issues).toEqual(["Customer division (GEMS id 7) was not imported: its customer is not in the LMS"]);

    const customer = lmsRow(db, "gems_customers", 1);
    const event = lmsRow(db, "gems_training_events", 50);
    expect(event).toMatchObject({
      event_code: "2031-004", status_code: "scheduled", customer_id: customer.id, course_id: "course-1",
      customer_division_id: lmsRow(db, "gems_customer_divisions", 6).id,
      division_id: lmsRow(db, "gems_divisions", 2).id,
      training_location_id: lmsRow(db, "gems_locations", 30).id,
      training_contact_id: lmsRow(db, "gems_contacts", 8).id,
      instructor_user_id: null, gems_instructor_id: 4, gems_instructor_name: "Example Instructor",
      gems_course_product_id: 7, gems_course_name: "Example Course",
    });
    expect(lmsRow(db, "gems_contacts", 8)).toMatchObject({ customer_id: customer.id, gems_source: "CourseLocationPoc" });
    expect(customer).toMatchObject({ email: "office@example.test", country: null });
    expect(lmsRow(db, "gems_locations", 30)).toMatchObject({ time_zone: "ET", mailing_address_line1: "PO Box 1" });
    // An instructor whose GEMS email matches an LMS user is linked to them.
    expect(lmsRow(db, "gems_training_events", 51).instructor_user_id).toBe("user-5");

    expect(db.tables.gems_import_snapshots).toHaveLength(7);
    expect(db.tables.gems_import_runs[0]).toMatchObject({
      status: "completed", started_by: "user-admin", scheduled: false, issues: result.issues,
    });
  });

  it("changes nothing when run again", async () => {
    const db = seed();
    await run(db);
    const result = await run(db);

    expect(result.stats.event).toMatchObject({ in_gems: 2, created: 0, updated: 0, unchanged: 2 });
    expect(result.stats.customer).toMatchObject({ created: 0, updated: 0, unchanged: 1 });
    expect(db.writes.filter((w) => w.table !== "gems_import_runs")).toEqual([]);
  });

  it("writes nothing on a dry run, and counts what a run would do", async () => {
    const db = seed();
    const result = await run(db, true);

    expect(result).toMatchObject({ dry_run: true, run_id: null, status: "completed" });
    expect(result.stats.event).toMatchObject({ created: 2 });
    expect(result.stats.customer_division).toMatchObject({ created: 1, skipped: 1 });
    expect(db.writes).toEqual([]);
    expect(db.tables.gems_customers ?? []).toEqual([]);
  });

  it("previews updates too without applying them", async () => {
    const db = seed();
    await run(db);
    gemsChanges(db, "Customer", 1, { contactNo: "555-0199" });
    gemsChanges(db, "TrainingEvent", 50, { courseStatus: "Canceled", length: 2 });

    const preview = await run(db, true);
    expect(preview.stats.customer).toMatchObject({ updated: 1 });
    expect(preview.stats.event).toMatchObject({ updated: 1, unchanged: 1 });
    expect(db.writes).toEqual([]);
    expect(lmsRow(db, "gems_customers", 1).phone).toBe("555-0100");
    expect(lmsRow(db, "gems_training_events", 50)).toMatchObject({ status_code: "scheduled", length_days: 3 });

    // The real run that follows still has the changes to make.
    expect((await run(db)).stats.event).toMatchObject({ updated: 1 });
  });

  it("follows a GEMS change, keeps an LMS edit, and reports a field changed in both until they agree", async () => {
    const db = seed();
    await run(db);
    const customer = lmsRow(db, "gems_customers", 1);
    customer.city = "Edited In LMS";
    gemsChanges(db, "Customer", 1, { contactNo: "555-0199" });

    const second = await run(db);
    expect(second.stats.customer).toMatchObject({ updated: 1, kept_lms: 0 });
    expect(customer).toMatchObject({ city: "Edited In LMS", phone: "555-0199" });

    gemsChanges(db, "Customer", 1, { city: "Changed In GEMS" });
    for (const _again of [1, 2]) {
      const next = await run(db);
      expect(next.stats.customer).toMatchObject({ updated: 0, kept_lms: 1, unchanged: 0 });
      expect(next.issues).toContain("Customer (GEMS id 1): changed in both GEMS and the LMS, LMS kept: city");
      expect(customer.city).toBe("Edited In LMS");
    }

    customer.city = "Changed In GEMS";
    expect((await run(db)).stats.customer).toMatchObject({ kept_lms: 0, unchanged: 1 });
  });

  it("applies a match made by hand to events already imported, and undoes it when the match is removed", async () => {
    const db = seed();
    await run(db);
    const event = lmsRow(db, "gems_training_events", 50);
    expect(event).toMatchObject({ course_id: "course-1", instructor_user_id: null });

    // An administrator says GEMS course 7 is course-2 and GEMS instructor 4 is user-9.
    db.tables.gems_course_matches = [{ gems_course_product_id: 7, course_id: "course-2" }];
    db.tables.gems_instructor_matches = [{ gems_instructor_id: 4, user_id: "user-9" }];
    const matched = await run(db);
    expect(matched.stats.event).toMatchObject({ updated: 1, kept_lms: 0 });
    expect(event).toMatchObject({ course_id: "course-2", instructor_user_id: "user-9", gems_instructor_name: "Example Instructor" });
    // The other event's instructor has no match and is still linked by email.
    expect(lmsRow(db, "gems_training_events", 51).instructor_user_id).toBe("user-5");
    expect((await run(db)).stats.event).toMatchObject({ updated: 0, unchanged: 2 });

    db.tables.gems_course_matches = [];
    db.tables.gems_instructor_matches = [];
    expect((await run(db)).stats.event).toMatchObject({ updated: 1 });
    expect(event).toMatchObject({ course_id: "course-1", instructor_user_id: null });
  });

  it("keeps a course chosen on the event itself when a match is made later", async () => {
    const db = seed();
    await run(db);
    const event = lmsRow(db, "gems_training_events", 50);
    event.course_id = "course-picked-on-the-event";

    db.tables.gems_course_matches = [{ gems_course_product_id: 7, course_id: "course-2" }];
    const result = await run(db);
    expect(result.stats.event).toMatchObject({ kept_lms: 1 });
    expect(result.issues).toContain("Event 2031-004: changed in both GEMS and the LMS, LMS kept: course_id");
    expect(event.course_id).toBe("course-picked-on-the-event");
  });

  it("fills GEMS's course id and name on events imported before the import kept them", async () => {
    const db = seed();
    await run(db);
    const event = lmsRow(db, "gems_training_events", 50);
    // As the event stood before this change.
    event.gems_course_product_id = null;
    event.gems_course_name = null;
    const snapshot = db.tables.gems_import_snapshots.find((r) => r.target === "event" && r.record_id === event.id)!;
    delete (snapshot.snapshot as Row).gems_course_product_id;
    delete (snapshot.snapshot as Row).gems_course_name;

    expect((await run(db)).stats.event).toMatchObject({ updated: 1, kept_lms: 0 });
    expect(event).toMatchObject({ gems_course_product_id: 7, gems_course_name: "Example Course" });
  });

  it("fills a field added to the import later on records imported before it", async () => {
    const db = seed();
    await run(db);
    // As the customer stood before the import knew about `email`.
    const customer = lmsRow(db, "gems_customers", 1);
    customer.email = null;
    const snapshot = db.tables.gems_import_snapshots.find((r) => r.target === "customer" && r.record_id === customer.id)!;
    delete (snapshot.snapshot as Row).email;

    const result = await run(db);
    expect(result.stats.customer).toMatchObject({ updated: 1, kept_lms: 0 });
    expect(result.issues.filter((i) => i.startsWith("Customer (GEMS id 1)"))).toEqual([]);
    expect(customer.email).toBe("office@example.test");
    expect((await run(db)).stats.customer).toMatchObject({ updated: 0, unchanged: 1 });
  });

  it("changes an event's status through the status function, so it is recorded", async () => {
    const db = seed();
    await run(db);
    gemsChanges(db, "TrainingEvent", 50, { courseStatus: "Canceled", length: 2 });

    const result = await run(db);
    expect(result.stats.event).toMatchObject({ updated: 1 });
    expect(lmsRow(db, "gems_training_events", 50)).toMatchObject({ status_code: "canceled", length_days: 2 });
    expect(db.tables.gems_event_status_history).toEqual([
      expect.objectContaining({ to_status: "canceled", reason: "Changed in GEMS" }),
    ]);
  });

  it("leaves an event locked in the LMS alone, and unlocks first when GEMS has unlocked it", async () => {
    const db = seed();
    gemsChanges(db, "TrainingEvent", 50, { locked: true });
    await run(db);
    const event = lmsRow(db, "gems_training_events", 50);
    expect(event.locked).toBe(true);

    gemsChanges(db, "TrainingEvent", 50, { length: 5 });
    const refused = await run(db);
    expect(refused.stats.event).toMatchObject({ updated: 0, skipped: 1 });
    expect(refused.issues).toContain("Event 2031-004 was not updated: it is locked in the LMS");
    expect(event.length_days).toBe(3);

    gemsChanges(db, "TrainingEvent", 50, { locked: false });
    const followed = await run(db);
    expect(followed.stats.event).toMatchObject({ updated: 1, skipped: 0 });
    expect(event).toMatchObject({ locked: false, length_days: 5 });
  });

  it("leaves out only the event whose code the LMS already uses", async () => {
    const db = seed();
    db.tables.gems_training_events = [{ id: "lms-own", gems_id: null, event_code: "2031-005", locked: false }];

    const result = await run(db);
    expect(result.stats.event).toMatchObject({ created: 1, skipped: 1 });
    expect(result.issues).toContain("Event 2031-005 was not imported: its code is already used by another record in the LMS");
    expect(lmsRow(db, "gems_training_events", 50)).toBeDefined();
  });

  it("reports blank events in one line with a count, apart from events it refuses", async () => {
    const db = seed();
    const blank = (gemsId: number) => mirrored("TrainingEvent", gemsId, { eventId: gemsId, eventCode: "", startDate: "2031-05-05T00:00:00" });
    db.tables.gems_mirror_records.push(
      blank(912), blank(907), blank(940),
      // No code, but a customer: a real event someone has to finish in GEMS.
      mirrored("TrainingEvent", 60, { eventId: 60, eventCode: "", customerId: 1, startDate: "2031-05-05T00:00:00" })
    );

    const result = await run(db);
    expect(result.stats.event).toMatchObject({ in_gems: 6, created: 2, skipped: 1, blank: 3 });
    expect(result.issues.filter((i) => i.includes("Event") || i.includes("event"))).toEqual([
      "Event (GEMS id 60) was not imported: its event code is not in the form YYYY-NNN",
      "3 of GEMS's training events are blank (no event code, status, course or customer) and were not imported: GEMS ids between 907 and 940",
    ]);
    expect(db.tables.gems_training_events.map((e) => e.gems_id).sort()).toEqual([50, 51]);
    // Record types with no blank records say nothing of them.
    expect(result.stats.customer.blank).toBe(0);
    expect(result.issues.filter((i) => i.includes("blank"))).toHaveLength(1);
  });

  it("names the one blank event by its id, and keeps the list short however many there are", async () => {
    const db = seed();
    const blank = (gemsId: number) => mirrored("TrainingEvent", gemsId, { eventId: gemsId, eventCode: "" });
    db.tables.gems_mirror_records.push(blank(907));
    expect((await run(db, true)).issues).toContain(
      "1 of GEMS's training events is blank (no event code, status, course or customer) and was not imported: GEMS id 907"
    );

    // More blank events than a run lists issues: still one line, and nothing pushed off the list.
    for (let i = 0; i < 300; i++) db.tables.gems_mirror_records.push(blank(1000 + i));
    const many = await run(db, true);
    expect(many.stats.event).toMatchObject({ blank: 301, skipped: 0 });
    expect(many.issues_not_listed).toBe(0);
    expect(many.issues).toHaveLength(2);
    expect(many.issues[1]).toMatch(/^301 of GEMS's training events are blank .* GEMS ids between 907 and 1299$/);
  });

  it("counts a record GEMS no longer returns and leaves it as it is", async () => {
    const db = seed();
    await run(db);
    db.tables.gems_mirror_records.find((r) => r.entity === "Customer" && r.gems_id === "1")!.missing_since = "2031-01-09T00:00:00Z";

    const result = await run(db);
    expect(result.stats.customer).toMatchObject({ in_gems: 0, gone: 1, updated: 0 });
    expect(lmsRow(db, "gems_customers", 1)).toMatchObject({ name: "Example Agency A", is_active: true });
  });

  describe("class sessions", () => {
    // What the ILT sync makes: one session per GEMS event, carrying GEMS's event id.
    const gemsSession = (id: string, gemsEventId: number) => ({ id, external_source: "gems", external_id: String(gemsEventId) });

    it("links each event to the session made from the same GEMS event, once", async () => {
      const db = seed();
      db.tables.ilt_sessions = [
        gemsSession("session-50", 50),
        // No such event, and a session made by hand in the LMS: neither is linked.
        gemsSession("session-99", 99),
        { id: "session-manual", external_source: null, external_id: "51" },
      ];

      const first = await run(db);
      expect(first).toMatchObject({ status: "completed", sessions_linked: 1 });
      expect(db.tables.gems_event_sessions).toEqual([
        { event_id: lmsRow(db, "gems_training_events", 50).id, ilt_session_id: "session-50" },
      ]);

      const again = await run(db);
      expect(again.sessions_linked).toBe(0);
      expect(db.writes.filter((w) => w.table !== "gems_import_runs")).toEqual([]);
    });

    it("on a dry run counts the sessions a run would link and links none", async () => {
      const db = seed();
      await run(db);
      db.tables.ilt_sessions = [gemsSession("session-51", 51)];

      const preview = await run(db, true);
      expect(preview).toMatchObject({ dry_run: true, sessions_linked: 1 });
      expect(db.writes).toEqual([]);
      expect(db.tables.gems_event_sessions).toEqual([]);
    });

    it("reports a failure to link as an issue on a partial run, keeping what was imported", async () => {
      const db = seed();
      db.rules.linkError = "permission denied for table ilt_sessions";

      const result = await run(db);
      expect(result).toMatchObject({ status: "partial", sessions_linked: 0 });
      expect(result.issues).toContain("Linking class sessions: permission denied for table ilt_sessions");
      expect(result.stats.event).toMatchObject({ created: 2 });
      expect(db.tables.gems_import_runs[0]).toMatchObject({ status: "partial" });
    });

    it("still links after a run that ran out of time", async () => {
      const db = seed();
      await run(db);
      db.tables.ilt_sessions = [gemsSession("session-50", 50)];
      // Something new to create, so the run has work it is out of time for.
      db.tables.gems_mirror_records.push(
        mirrored("Division", 9, { divisionId: 9, divisionDescription: "Later Division", divisionAbbreviation: "LTR", isActive: true })
      );
      vi.mocked(createServiceClient).mockReturnValue(db.client as never);

      const result = await importGems({ dryRun: false, userId: null, timeBudgetMs: -1 });
      expect(result).toMatchObject({ status: "partial", sessions_linked: 1 });
    });
  });

  it("does not start while another import is running", async () => {
    const db = seed();
    db.tables.gems_import_runs = [{ id: "other", status: "running", started_at: "2031-01-10T11:55:00Z" }];

    const result = await run(db);
    expect(result).toMatchObject({ status: "skipped", reason: "Another GEMS import is in progress" });
    expect(db.writes).toEqual([]);
  });

  it("stops with a partial run when it is out of time, and carries on next run", async () => {
    const db = seed();
    vi.mocked(createServiceClient).mockReturnValue(db.client as never);
    const first = await importGems({ dryRun: false, userId: null, timeBudgetMs: -1 });
    expect(first.status).toBe("partial");
    expect(first.issues).toEqual(["Out of time creating gems_divisions; run the import again to carry on"]);
    expect(db.tables.gems_customers ?? []).toEqual([]);

    expect((await run(db)).stats.event).toMatchObject({ created: 2 });
  });

  it("runs on the schedule only when the schedule is turned on", async () => {
    const db = seed();
    vi.mocked(createServiceClient).mockReturnValue(db.client as never);
    const scheduled = () => importGems({ dryRun: false, userId: null, scheduled: true, now: new Date("2031-01-10T12:55:00Z") });

    expect(await scheduled()).toMatchObject({ status: "skipped", reason: "The scheduled GEMS import is not turned on" });
    expect(db.writes).toEqual([]);

    db.tables.external_integrations[0].config = { import_schedule_enabled: true };
    const result = await scheduled();
    expect(result.status).toBe("completed");
    expect(result.stats.event).toMatchObject({ created: 2 });
    expect(db.tables.gems_import_runs[0]).toMatchObject({ scheduled: true, started_by: null, status: "completed" });
  });

  it("refuses to guess between two GEMS integrations", async () => {
    const db = seed();
    db.tables.external_integrations.push({ id: "second", provider: "gems", is_active: true, config: {} });
    vi.mocked(createServiceClient).mockReturnValue(db.client as never);
    await expect(importGems({ dryRun: true, userId: null })).rejects.toThrow(/more than one/);
  });
});

// ─── Comparison ──────────────────────────────────────────────

describe("compareGems", () => {
  const NOW = new Date("2031-01-10T13:00:00Z");
  beforeEach(() => {
    vi.mocked(createServiceClient).mockReset();
  });

  /** An LMS that has imported the seed GEMS, with every write so far forgotten. */
  async function imported() {
    const db = seed();
    await run(db);
    db.writes.length = 0;
    return db;
  }
  const compare = (db: ReturnType<typeof memoryDb>, showValues = true) => {
    vi.mocked(createServiceClient).mockReturnValue(db.client as never);
    return compareGems({ showValues, now: NOW });
  };

  it("finds nothing differing straight after an import, and writes nothing", async () => {
    const db = await imported();
    const runsBefore = db.tables.gems_import_runs.length;
    const result = await compare(db);

    expect(result).toMatchObject({ status: "completed", compared_at: NOW.toISOString(), differences: [], differences_not_listed: 0 });
    expect(result.types.customer).toEqual({
      in_gems: 1, in_both: 1, same: 1, differ: 0, to_import: 0, refused: 0, blank: 0, gone: 0, made_in_lms: 0,
    });
    expect(result.types.event).toMatchObject({ in_gems: 2, in_both: 2, same: 2, differ: 0 });
    // The customer division GEMS holds with no customer is still refused.
    expect(result.types.customer_division).toMatchObject({ in_gems: 2, in_both: 1, same: 1, refused: 1 });
    expect(db.writes).toEqual([]);
    expect(db.tables.gems_import_runs).toHaveLength(runsBefore);
  });

  it("lists a field edited in the LMS alone, which the import leaves without reporting", async () => {
    const db = await imported();
    lmsRow(db, "gems_customers", 1).city = "Newtown";

    const result = await compare(db);
    expect(result.types.customer).toMatchObject({ in_both: 1, same: 0, differ: 1 });
    expect(result.differences).toEqual([
      {
        target: "customer", record_id: lmsRow(db, "gems_customers", 1).id, label: "Customer (GEMS id 1)",
        column: "city", kind: "lms", link: false, gems: "Exampleton", lms: "Newtown",
      },
    ]);
    // The import itself says nothing of it.
    expect((await run(db, true)).issues.filter((i) => i.includes("Customer (GEMS id 1)"))).toEqual([]);
  });

  it("says what happens to each differing field: copied by the next import, or kept", async () => {
    const db = await imported();
    const customer = lmsRow(db, "gems_customers", 1);
    // Changed in GEMS only; changed in both; emptied in the LMS only.
    gemsChanges(db, "Customer", 1, { contactNo: "555-0199", city: "Gemsville" });
    customer.city = "Lmsville";
    customer.email = null;

    const result = await compare(db);
    // One record, however many of its fields differ.
    expect(result.types.customer).toMatchObject({ in_both: 1, same: 0, differ: 1 });
    expect(result.differences.map((d) => [d.column, d.kind, d.gems, d.lms])).toEqual([
      ["city", "both", "Gemsville", "Lmsville"],
      ["phone", "waiting", "555-0199", "555-0100"],
      ["email", "lms", "office@example.test", null],
    ]);
  });

  it("names a differing field without its values for a caller who may not open the records", async () => {
    const db = await imported();
    lmsRow(db, "gems_customers", 1).city = "Newtown";

    const result = await compare(db, false);
    expect(result.values_shown).toBe(false);
    expect(result.types.customer).toMatchObject({ same: 0, differ: 1 });
    expect(result.differences).toEqual([
      expect.objectContaining({ label: "Customer (GEMS id 1)", column: "city", kind: "lms", gems: null, lms: null }),
    ]);
    expect(JSON.stringify(result)).not.toMatch(/Newtown|Exampleton/);
    expect((await compare(db)).values_shown).toBe(true);
  });

  it("does not send the ids of a link that differs", async () => {
    const db = await imported();
    lmsRow(db, "gems_training_events", 50).training_location_id = "some-other-location";

    const result = await compare(db);
    expect(result.differences).toEqual([
      expect.objectContaining({ label: "Event 2031-004", column: "training_location_id", kind: "lms", link: true, gems: null, lms: null }),
    ]);
  });

  it("counts what is in one system only: new in GEMS, gone from GEMS, and made in the LMS", async () => {
    const db = await imported();
    db.tables.gems_mirror_records.push(mirrored("Customer", 9, { customerId: 9, customerName: "Later Agency", isActive: true }));
    db.tables.gems_customers.push(
      { id: "made-here", gems_id: null, name: "Made In The LMS" },
      // In the LMS from an earlier import; GEMS no longer returns it.
      { id: "left-gems", gems_id: 3, name: "Former Agency" }
    );

    const { types } = await compare(db);
    expect(types.customer).toMatchObject({ in_gems: 2, in_both: 1, to_import: 1, gone: 1, made_in_lms: 1 });
    expect(types.location).toMatchObject({ to_import: 0, gone: 0, made_in_lms: 0 });
  });

  it("counts blank GEMS events apart from the ones the import refuses", async () => {
    const db = await imported();
    db.tables.gems_mirror_records.push(
      mirrored("TrainingEvent", 907, { eventId: 907, eventCode: "" }),
      mirrored("TrainingEvent", 908, { eventId: 908, eventCode: "" }),
      mirrored("TrainingEvent", 60, { eventId: 60, eventCode: "", customerId: 1 })
    );
    expect((await compare(db)).types.event).toMatchObject({ in_gems: 5, in_both: 2, refused: 1, blank: 2 });
  });

  it("lists at most the first differing fields and counts the rest", async () => {
    const db = seed();
    const extra = MAX_LISTED + 5;
    for (let i = 0; i < extra; i++) {
      db.tables.gems_mirror_records.push(
        mirrored("Customer", 100 + i, { customerId: 100 + i, customerName: `Agency ${i}`, city: "Exampleton", isActive: true })
      );
    }
    await run(db);
    for (const row of db.tables.gems_customers) row.city = "Elsewhere";

    const result = await compare(db);
    expect(result.types.customer.differ).toBe(extra + 1);
    expect(result.differences).toHaveLength(MAX_LISTED);
    expect(result.differences_not_listed).toBe(6);
  });

  it("cuts a long value short", async () => {
    const db = await imported();
    lmsRow(db, "gems_customers", 1).notes = "n".repeat(500);
    const [difference] = (await compare(db)).differences;
    expect(difference).toMatchObject({ column: "notes", gems: null });
    expect(difference.lms).toHaveLength(201);
    expect(difference.lms!.endsWith("…")).toBe(true);
  });

  it("says how fresh the copy of GEMS is", async () => {
    const db = await imported();
    db.tables.gems_mirror_runs = [
      { started_at: "2031-01-10T10:45:00Z", completed_at: "2031-01-10T10:46:00Z", status: "completed", sweep_cursor: 300 },
      { started_at: "2031-01-10T12:45:00Z", completed_at: "2031-01-10T12:46:00Z", status: "partial", sweep_cursor: 400 },
      { started_at: "2031-01-10T11:45:00Z", completed_at: "2031-01-10T11:46:00Z", status: "completed", sweep_cursor: 350 },
    ];
    const events = db.tables.gems_mirror_records.filter((r) => r.entity === "TrainingEvent");
    events[0].last_seen_at = "2031-01-10T12:45:00Z";
    events[1].last_seen_at = "2031-01-03T08:45:00Z";

    const { freshness } = await compare(db);
    expect(freshness).toEqual({
      last_mirror_run: { started_at: "2031-01-10T12:45:00Z", completed_at: "2031-01-10T12:46:00Z", status: "partial" },
      last_import_run: expect.objectContaining({ started_at: "2031-01-10T12:00:00.000Z", status: "completed" }),
      oldest_event_read_at: "2031-01-03T08:45:00Z",
      catch_up_position: 400,
      catch_up_stalled: false,
    });

    for (const r of db.tables.gems_mirror_runs) r.sweep_cursor = 400;
    expect((await compare(db)).freshness).toMatchObject({ catch_up_position: 400, catch_up_stalled: true });
  });

  it("answers with nothing read yet as never, not as an error", async () => {
    const db = seed();
    db.tables.gems_mirror_records = db.tables.gems_mirror_records.filter((r) => r.entity !== "TrainingEvent");
    const { freshness, types } = await compare(db);
    expect(freshness).toEqual({
      last_mirror_run: null, last_import_run: null, oldest_event_read_at: null, catch_up_position: null, catch_up_stalled: false,
    });
    expect(types.customer).toMatchObject({ in_gems: 1, in_both: 0, to_import: 1 });
  });

  it("fails rather than report that nothing differs when the records cannot be read", async () => {
    const db = await imported();
    db.tables.external_integrations.length = 0;
    await expect(compare(db)).rejects.toThrow(/no active GEMS integration/);

    const broken = await imported();
    const from = broken.client.from;
    broken.client.from = ((table: string) => {
      if (table === "gems_import_snapshots") throw new Error("snapshots unavailable");
      return from(table);
    }) as typeof from;
    await expect(compare(broken)).rejects.toThrow("snapshots unavailable");
  });
});

describe("catchUpStalled", () => {
  it("is true only when the last three runs all left the sweep at one event id", () => {
    expect(catchUpStalled([9111, 9111, 9111])).toBe(true);
    expect(catchUpStalled([9161, 9111, 9111])).toBe(false);
    // Older runs do not count once it is moving again.
    expect(catchUpStalled([9211, 9161, 9111, 9111, 9111])).toBe(false);
  });

  it("is not claimed from too few runs, or before the sweep has a position", () => {
    expect(catchUpStalled([9111, 9111])).toBe(false);
    expect(catchUpStalled([])).toBe(false);
    expect(catchUpStalled([null, null, null])).toBe(false);
  });
});
