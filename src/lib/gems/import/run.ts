import { createServiceClient } from "@/lib/supabase/service";
import { loadPortalInstructorMap } from "@/lib/integrations/gems/sync";
import { getField } from "@/lib/integrations/gems/mirror/plan";
import {
  IMPORT_TARGETS,
  mapContact,
  mapCustomer,
  mapCustomerDivision,
  mapDivision,
  mapEvent,
  mapLocation,
  type MapContext,
  type Mapped,
  type Row,
  type TargetKey,
  type Value,
} from "./mapping";
import { mergeRecord, sameValue, type MergeResult } from "./merge";
import { importEventFinance, emptyFinanceStats, type FinanceStats } from "./finance-run";

// ─────────────────────────────────────────────────────────────────
// GEMS import: copy the read-only GEMS mirror into the LMS's own GEMS
// tables. Reads only the mirror (never GEMS itself) and can be run again
// and again: it creates what is missing, follows later GEMS changes, and
// never overwrites a change made in the LMS (see merge.ts).
//
// Record types go in the order their links need: divisions, customers,
// customer divisions, locations, contacts, then events. Last, each event
// is linked to the LMS class session made from the same GEMS event.
//
// A dry run does all the reading and deciding and writes nothing.
//
// A GEMS administrator can run it from the Import screen at any time. The
// hourly schedule (/api/cron/gems-import) runs it only when the GEMS
// integration's config has import_schedule_enabled: true.
// ─────────────────────────────────────────────────────────────────

type Service = ReturnType<typeof createServiceClient>;

export interface TargetStats {
  /** Records GEMS has now. */
  in_gems: number;
  created: number;
  updated: number;
  unchanged: number;
  /** Records where GEMS changed a field the LMS had changed too; the LMS value was kept. */
  kept_lms: number;
  /** Records that could not be imported or updated; each has an issue. */
  skipped: number;
  /**
   * Records GEMS holds with nothing to tell them by. Not imported, not
   * counted in `skipped`, and reported in one issue. Runs before this was
   * counted do not have it.
   */
  blank: number;
  /** Records in the LMS that GEMS no longer returns. They are left as they are. */
  gone: number;
}

export interface GemsImportResult {
  run_id: string | null;
  dry_run: boolean;
  status: "completed" | "partial" | "failed" | "skipped";
  reason?: string;
  stats: Record<TargetKey, TargetStats>;
  /**
   * Class sessions newly linked to their event. On a dry run: how many
   * would be, counting only events already in the LMS.
   */
  sessions_linked: number;
  /** What was skipped or kept and why: ids, codes and column names, never names of people or customers. */
  issues: string[];
  /** Issues beyond the first MAX_ISSUES, counted but not listed. */
  issues_not_listed: number;
  /** Phase 3a finance step; enabled is false when it was turned off. */
  finance: FinanceStats;
}

/** One field on which an LMS record and its GEMS record disagree now. */
export interface FieldDifference {
  column: string;
  /**
   * waiting: GEMS changed it, and the next import copies it to the LMS.
   * lms: changed in the LMS; GEMS still has the value the import took.
   * both: changed in GEMS and in the LMS; the LMS value is kept.
   */
  kind: "waiting" | "lms" | "both";
  gems: Value;
  lms: Value;
}

/** A record that is in both GEMS and the LMS, with the fields that differ. */
export interface ComparedRecord {
  target: TargetKey;
  recordId: string;
  /** As an issue names it: a GEMS id or an event code, never a name. */
  label: string;
  differences: FieldDifference[];
}

interface TargetDef {
  key: TargetKey;
  table: string;
  /** Mirror entity the records come from. */
  entity: string;
  /** For tables shared by several GEMS sources (locations, contacts). */
  gemsSource?: string;
  map(payload: unknown, ctx: MapContext): Mapped;
  /** What several of the records are called in an issue. */
  plural: string;
  /** How an issue names a record: its GEMS id, or an event's code. */
  label(gemsId: number, payload: unknown): string;
}

const byGemsId = (what: string) => (gemsId: number) => `${what} (GEMS id ${gemsId})`;

const TARGETS: readonly TargetDef[] = [
  { key: "division", table: "gems_divisions", entity: "Division", map: mapDivision, plural: "divisions", label: byGemsId("Division") },
  { key: "customer", table: "gems_customers", entity: "Customer", map: mapCustomer, plural: "customers", label: byGemsId("Customer") },
  {
    key: "customer_division",
    table: "gems_customer_divisions",
    entity: "CustomerDivision",
    map: mapCustomerDivision,
    plural: "customer divisions",
    label: byGemsId("Customer division"),
  },
  {
    key: "location",
    table: "gems_locations",
    entity: "CourseLocation",
    gemsSource: "CourseLocation",
    map: mapLocation,
    plural: "locations",
    label: byGemsId("Location"),
  },
  {
    key: "contact",
    table: "gems_contacts",
    entity: "CourseLocationPoc",
    gemsSource: "CourseLocationPoc",
    map: mapContact,
    plural: "contacts",
    label: byGemsId("Contact"),
  },
  {
    key: "event",
    table: "gems_training_events",
    entity: "TrainingEvent",
    map: mapEvent,
    plural: "training events",
    label: (gemsId, payload) => {
      const code = getField(payload, "eventCode");
      return typeof code === "string" && code !== "" ? `Event ${code}` : `Event (GEMS id ${gemsId})`;
    },
  },
];

/** The LMS table each record type is kept in. */
export const IMPORT_TABLES = Object.fromEntries(TARGETS.map((t) => [t.key, t.table])) as Record<TargetKey, string>;

/** Rows per read; also PostgREST's usual ceiling for one response. */
const PAGE = 1000;
/** Records created per insert. */
const CREATE_BATCH = 200;
/** Stop writing this long after starting, to finish inside the 300 s function limit. */
const TIME_BUDGET_MS = 230_000;
/** A run still "running" after this long is taken to have died. */
const STALE_RUN_MS = 15 * 60_000;
/** Most issues kept on a run, so one bad list cannot bloat the log. */
const MAX_ISSUES = 200;

interface MirrorRow {
  gemsId: number;
  payload: Record<string, unknown>;
  missing: boolean;
}

function emptyStats(): TargetStats {
  return { in_gems: 0, created: 0, updated: 0, unchanged: 0, kept_lms: 0, skipped: 0, blank: 0, gone: 0 };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Every row a query returns, a page at a time. `page` must apply a stable order. */
async function readAll<T>(
  what: string,
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(`Reading ${what}: ${error.message}`);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

async function loadMirror(service: Service, integrationId: string, entity: string): Promise<MirrorRow[]> {
  const rows = await readAll<{ gems_id: string; payload: Record<string, unknown>; missing_since: string | null }>(
    `mirrored ${entity}`,
    (from, to) =>
      service
        .from("gems_mirror_records")
        .select("gems_id, payload, missing_since")
        .eq("integration_id", integrationId)
        .eq("entity", entity)
        .order("gems_id", { ascending: true })
        .range(from, to)
  );
  return rows
    .map((r) => ({ gemsId: Number(r.gems_id), payload: r.payload, missing: r.missing_since !== null }))
    .filter((r) => Number.isInteger(r.gemsId))
    .sort((a, b) => a.gemsId - b.gemsId);
}

/** LMS users by lower-cased email, for the emails given. */
async function loadUsersByEmail(service: Service, emails: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const wanted = [...new Set(emails.map((e) => e.toLowerCase()))];
  for (let i = 0; i < wanted.length; i += 100) {
    const { data, error } = await service.from("users").select("id, email").in("email", wanted.slice(i, i + 100));
    if (error) throw new Error(`Reading users: ${error.message}`);
    for (const u of data ?? []) out.set(String(u.email).toLowerCase(), u.id as string);
  }
  return out;
}

function emailOf(payload: unknown): string | null {
  const v = getField(payload, "email");
  return typeof v === "string" && v.trim() !== "" ? v.trim().toLowerCase() : null;
}

function nameOf(payload: unknown): string | null {
  const full = getField(payload, "fullName");
  if (typeof full === "string" && full.trim() !== "") return full.trim();
  const parts = [getField(payload, "firstName"), getField(payload, "lastName")]
    .filter((p): p is string => typeof p === "string" && p.trim() !== "")
    .map((p) => p.trim());
  return parts.length > 0 ? parts.join(" ") : null;
}

/** Everything the mappers look up, read once before any record is mapped. */
async function loadLookups(
  service: Service,
  integrationId: string,
  note: (issue: string) => void
): Promise<Omit<MapContext, "idOf">> {
  const [statuses, courses, courseMatches, instructorMatches, products, instructors, managers, locations] = await Promise.all([
    service.from("gems_event_statuses").select("code, gems_label"),
    service.from("courses").select("id, metadata").not("metadata->>gems_course_code", "is", null).limit(PAGE),
    // Matches an administrator made on the Matching screen.
    readAll<{ gems_course_product_id: number; course_id: string }>("course matches", (from, to) =>
      service
        .from("gems_course_matches")
        .select("gems_course_product_id, course_id")
        .order("gems_course_product_id", { ascending: true })
        .range(from, to)
    ),
    readAll<{ gems_instructor_id: number; user_id: string }>("instructor matches", (from, to) =>
      service
        .from("gems_instructor_matches")
        .select("gems_instructor_id, user_id")
        .order("gems_instructor_id", { ascending: true })
        .range(from, to)
    ),
    loadMirror(service, integrationId, "CourseProduct"),
    loadMirror(service, integrationId, "Instructor"),
    loadMirror(service, integrationId, "ProgramManager"),
    loadMirror(service, integrationId, "CourseLocation"),
  ]);
  if (statuses.error) throw new Error(`Reading event statuses: ${statuses.error.message}`);
  if (courses.error) throw new Error(`Reading courses: ${courses.error.message}`);

  const userByEmail = await loadUsersByEmail(
    service,
    [...instructors, ...managers].map((r) => emailOf(r.payload)).filter((e): e is string => e !== null)
  );
  // A match made by hand first; then the partner portal's mapping, and the
  // GEMS email as a fallback: the order the ILT session sync uses.
  const portalUsers = await loadPortalInstructorMap(service, note);

  const matchedUsers = new Map(instructorMatches.map((m) => [m.gems_instructor_id, m.user_id]));
  const positiveInt = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null);
  const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
  const userFor = (payload: unknown) => {
    const email = emailOf(payload);
    return email === null ? null : userByEmail.get(email) ?? null;
  };

  return {
    statusByGemsLabel: new Map(
      (statuses.data ?? [])
        .filter((s) => typeof s.gems_label === "string")
        .map((s) => [String(s.gems_label).toLowerCase(), s.code as string])
    ),
    products: new Map(
      products.map((p) => [
        p.gemsId,
        { code: text(getField(p.payload, "productCode")), name: text(getField(p.payload, "productDescription")) },
      ])
    ),
    courseIdByProductId: new Map(courseMatches.map((m) => [m.gems_course_product_id, m.course_id])),
    courseIdByProductCode: new Map(
      (courses.data ?? []).flatMap((c) => {
        const code = text((c.metadata as Record<string, unknown> | null)?.gems_course_code);
        return code === null ? [] : [[code.toLowerCase(), c.id as string] as const];
      })
    ),
    instructors: new Map([
      // A match for an instructor GEMS's list no longer has still applies.
      ...instructorMatches.map((m) => [m.gems_instructor_id, { name: null, userId: m.user_id }] as const),
      ...instructors.map(
        (i) =>
          [
            i.gemsId,
            { name: nameOf(i.payload), userId: matchedUsers.get(i.gemsId) ?? portalUsers.get(i.gemsId) ?? userFor(i.payload) },
          ] as const
      ),
    ]),
    programManagerUserIds: new Map(
      managers.flatMap((m) => {
        const userId = userFor(m.payload);
        return userId === null ? [] : [[m.gemsId, userId] as const];
      })
    ),
    locationCustomerGemsId: new Map(locations.map((l) => [l.gemsId, positiveInt(getField(l.payload, "customerId"))])),
  };
}

export interface ImportSource {
  integrationId: string;
  /** Whether the hourly scheduled import is turned on. */
  scheduleEnabled: boolean;
  /** Whether the Phase 3a finance step of the import is turned on. */
  financeEnabled: boolean;
}

/**
 * The one active GEMS integration whose mirror the import reads. Only its
 * id and the schedule flag are read, never the stored GEMS credentials.
 */
export async function findImportSource(service: Service): Promise<ImportSource> {
  const { data, error } = await service
    .from("external_integrations")
    .select("id, config->import_schedule_enabled, config->finance_import_enabled")
    .eq("provider", "gems")
    .eq("is_active", true)
    .limit(2);
  if (error) throw new Error(`Reading the GEMS integration: ${error.message}`);
  if (!data || data.length === 0) throw new Error("There is no active GEMS integration to import from");
  // LMS records carry only GEMS's own key, so two GEMS systems cannot be told apart.
  if (data.length > 1) throw new Error("There is more than one active GEMS integration; the import needs exactly one");
  const row = data[0] as unknown as {
    id: string;
    import_schedule_enabled: unknown;
    finance_import_enabled: unknown;
  };
  return {
    integrationId: row.id,
    scheduleEnabled: row.import_schedule_enabled === true,
    financeEnabled: row.finance_import_enabled === true,
  };
}

export interface ImportOptions {
  dryRun: boolean;
  /** Who started the run; recorded on the run and on status changes. */
  userId: string | null;
  /** Started by the hourly schedule: goes ahead only when the schedule is turned on. */
  scheduled?: boolean;
  now?: Date;
  timeBudgetMs?: number;
  /**
   * Called once for each record that is in both GEMS and the LMS, with the
   * fields on which the two differ. The comparison screen's way in: a dry
   * run already reads and maps everything a comparison needs.
   */
  onCompared?: (record: ComparedRecord) => void;
}

export async function importGems(options: ImportOptions): Promise<GemsImportResult> {
  const service = createServiceClient();
  const now = options.now ?? new Date();
  const deadline = Date.now() + (options.timeBudgetMs ?? TIME_BUDGET_MS);
  const result: GemsImportResult = {
    run_id: null,
    dry_run: options.dryRun,
    status: "completed",
    stats: Object.fromEntries(IMPORT_TARGETS.map((t) => [t, emptyStats()])) as Record<TargetKey, TargetStats>,
    sessions_linked: 0,
    issues: [],
    issues_not_listed: 0,
    finance: emptyFinanceStats(false),
  };
  const note = (issue: string) => {
    if (result.issues.length < MAX_ISSUES) result.issues.push(issue);
    else result.issues_not_listed++;
  };

  const { integrationId, scheduleEnabled, financeEnabled } = await findImportSource(service);
  if (options.scheduled && !scheduleEnabled) {
    return { ...result, status: "skipped", reason: "The scheduled GEMS import is not turned on" };
  }

  if (!options.dryRun) {
    // One writing run at a time.
    const { data: running } = await service
      .from("gems_import_runs")
      .select("id")
      .eq("status", "running")
      .gte("started_at", new Date(now.getTime() - STALE_RUN_MS).toISOString())
      .limit(1);
    if (running && running.length > 0) {
      return { ...result, status: "skipped", reason: "Another GEMS import is in progress" };
    }
    const { data: run, error } = await service
      .from("gems_import_runs")
      .insert({
        started_by: options.userId,
        started_at: now.toISOString(),
        status: "running",
        scheduled: options.scheduled === true,
      })
      .select("id")
      .single();
    if (error || !run) throw new Error(`Could not start a GEMS import run: ${error?.message ?? "no row"}`);
    result.run_id = run.id as string;
  }

  try {
    const lookups = await loadLookups(service, integrationId, note);
    const ids = new Map<TargetKey, Map<number, string>>(IMPORT_TARGETS.map((t) => [t, new Map()]));
    const ctx: MapContext = {
      ...lookups,
      idOf: (target, gemsId) => (gemsId === null ? null : ids.get(target)!.get(gemsId) ?? null),
    };
    const state: RunState = { service, integrationId, options, deadline, nowIso: now.toISOString(), ctx, ids, note };

    for (const def of TARGETS) {
      const finished = await importTarget(def, state, result.stats[def.key]);
      if (!finished) {
        result.status = "partial";
        break;
      }
    }

    // The ILT sync makes a class session from each GEMS event; the database
    // joins the two by GEMS's event id (see gems_link_event_sessions). Done
    // even after a partial run: it only links what is already there.
    const linked = await service.rpc("gems_link_event_sessions", { p_dry_run: options.dryRun });
    if (linked.error) {
      note(`Linking class sessions: ${linked.error.message}`);
      result.status = "partial";
    } else {
      result.sessions_linked = Number(linked.data ?? 0);
    }

    // Finance (Phase 3a): promote each imported event's money into its own
    // tables, only when turned on. A failure makes the run partial but does
    // not undo the records already imported.
    if (financeEnabled) {
      try {
        result.finance = await importEventFinance({
          service,
          integrationId,
          eventIds: state.ids.get("event")!,
          dryRun: options.dryRun,
          deadline: state.deadline,
          note,
        });
      } catch (err) {
        note(`GEMS finance import: ${message(err)}`);
        result.status = "partial";
      }
    }
  } catch (err) {
    note(message(err));
    result.status = "failed";
  }

  if (result.run_id !== null) {
    await service
      .from("gems_import_runs")
      .update({
        status: result.status,
        completed_at: new Date().toISOString(),
        stats: result.stats,
        issues: result.issues,
      })
      .eq("id", result.run_id);
  }
  return result;
}

interface RunState {
  service: Service;
  integrationId: string;
  options: ImportOptions;
  deadline: number;
  nowIso: string;
  ctx: MapContext;
  /** GEMS id → LMS id of every record in the LMS, by record type; filled as each type is imported. */
  ids: Map<TargetKey, Map<number, string>>;
  note: (issue: string) => void;
}

interface Snapshot {
  target: TargetKey;
  record_id: string;
  snapshot: Row;
  last_imported_at: string;
}

/**
 * Import one record type. Returns false when it stopped early (out of
 * time, or a write failed), which makes the run partial and stops the
 * record types after it, since they link to this one.
 */
async function importTarget(def: TargetDef, state: RunState, stats: TargetStats): Promise<boolean> {
  const { service, ctx, note, options } = state;
  const idMap = state.ids.get(def.key)!;
  const mirror = await loadMirror(service, state.integrationId, def.entity);

  // Map first: the mapped columns say which columns to read back.
  const mappedRecords = mirror
    .filter((record) => !record.missing)
    .map((record) => ({ record, label: def.label(record.gemsId, record.payload), mapped: def.map(record.payload, ctx) }));
  const firstMapped = mappedRecords.find((m) => !("skip" in m.mapped))?.mapped;
  const mappedColumns = firstMapped && !("skip" in firstMapped) ? Object.keys(firstMapped.fields) : [];
  const columns = ["id", "gems_id", ...(def.key === "event" ? ["event_code"] : []), ...mappedColumns];

  const current = new Map<number, Row & { id: string }>();
  const rows = await readAll<Row & { id: string; gems_id: number | null }>(def.table, (from, to) => {
    let query = service.from(def.table).select(columns.join(", ")).not("gems_id", "is", null);
    if (def.gemsSource) query = query.eq("gems_source", def.gemsSource);
    return query.order("gems_id", { ascending: true }).range(from, to);
  });
  for (const row of rows) {
    if (typeof row.gems_id !== "number") continue;
    current.set(row.gems_id, row);
    idMap.set(row.gems_id, row.id);
  }
  stats.gone = mirror.filter((record) => record.missing && current.has(record.gemsId)).length;

  const snapshots = new Map<string, Row>();
  for (const s of await readAll<{ record_id: string; snapshot: Row }>(`${def.key} import snapshots`, (from, to) =>
    service
      .from("gems_import_snapshots")
      .select("record_id, snapshot")
      .eq("target", def.key)
      .order("record_id", { ascending: true })
      .range(from, to)
  )) {
    snapshots.set(s.record_id, s.snapshot);
  }

  const toCreate: Array<{ gemsId: number; label: string; insert: Row; fields: Row }> = [];
  const toSnapshot: Snapshot[] = [];
  const snapshotOf = (recordId: string, snapshot: Row): Snapshot => ({
    target: def.key,
    record_id: recordId,
    snapshot,
    last_imported_at: state.nowIso,
  });
  let finished = true;
  const blank: { gemsIds: number[]; missing: string } = { gemsIds: [], missing: "" };

  for (const { record, label, mapped } of mappedRecords) {
    const existing = current.get(record.gemsId);
    stats.in_gems++;
    if ("skip" in mapped) {
      if (mapped.blank) {
        stats.blank++;
        blank.gemsIds.push(record.gemsId);
        blank.missing = mapped.skip;
      } else {
        stats.skipped++;
        note(`${label} was not imported: ${mapped.skip}`);
      }
      continue;
    }
    for (const n of mapped.notes) note(`${label}: ${n}`);

    if (!existing) {
      toCreate.push({ gemsId: record.gemsId, label, insert: { ...mapped.create, ...mapped.fields }, fields: mapped.fields });
      continue;
    }

    if (def.key === "event" && existing.event_code !== mapped.create.event_code) {
      note(`${label}: GEMS has changed its event code; the LMS keeps ${String(existing.event_code)}`);
    }
    const merge = mergeRecord(mapped.fields, snapshots.get(existing.id) ?? null, existing);
    if (merge.conflicts.length > 0) {
      stats.kept_lms++;
      note(`${label}: changed in both GEMS and the LMS, LMS kept: ${merge.conflicts.join(", ")}`);
    }
    options.onCompared?.({
      target: def.key,
      recordId: existing.id,
      label,
      differences: differencesOf(mapped.fields, existing, merge),
    });
    if (Object.keys(merge.changes).length === 0) {
      if (merge.conflicts.length === 0) stats.unchanged++;
      if (merge.snapshotChanged) toSnapshot.push(snapshotOf(existing.id, merge.snapshot));
      continue;
    }

    if (Date.now() > state.deadline) {
      note(`Out of time updating ${def.table}; run the import again to carry on`);
      finished = false;
      break;
    }
    const failure = options.dryRun ? null : await applyChanges(def, state, existing, merge.changes);
    if (failure === null) {
      stats.updated++;
      toSnapshot.push(snapshotOf(existing.id, merge.snapshot));
    } else {
      stats.skipped++;
      note(`${label} was not updated: ${failure}`);
    }
  }

  if (blank.gemsIds.length > 0) note(blankIssue(def, blank.gemsIds, blank.missing));

  for (let i = 0; finished && i < toCreate.length; i += CREATE_BATCH) {
    if (Date.now() > state.deadline) {
      note(`Out of time creating ${def.table}; run the import again to carry on`);
      finished = false;
      break;
    }
    const batch = toCreate.slice(i, i + CREATE_BATCH);
    for (const made of await createRecords(def, state, batch, stats)) {
      idMap.set(made.gemsId, made.id);
      toSnapshot.push(snapshotOf(made.id, made.fields));
    }
  }

  if (!options.dryRun) {
    for (let i = 0; i < toSnapshot.length; i += CREATE_BATCH) {
      const { error } = await service
        .from("gems_import_snapshots")
        .upsert(toSnapshot.slice(i, i + CREATE_BATCH), { onConflict: "target,record_id" });
      if (error) {
        // The records themselves are written. Without a snapshot the next
        // run compares each one afresh and keeps any LMS value that differs.
        note(`Saving what was imported for ${def.table} failed: ${error.message}`);
        finished = false;
        break;
      }
    }
  }
  return finished;
}

/**
 * One issue for all of a record type's blank records. Listed one by one,
 * a run of thousands would push every other issue off the list.
 */
function blankIssue(def: TargetDef, gemsIds: number[], missing: string): string {
  const one = gemsIds.length === 1;
  let [lowest, highest] = [gemsIds[0], gemsIds[0]];
  for (const gemsId of gemsIds) {
    if (gemsId < lowest) lowest = gemsId;
    if (gemsId > highest) highest = gemsId;
  }
  return (
    `${gemsIds.length} of GEMS's ${def.plural} ${one ? "is" : "are"} blank (${missing}) and ${one ? "was" : "were"} not imported: ` +
    (one ? `GEMS id ${lowest}` : `GEMS ids between ${lowest} and ${highest}`)
  );
}

/**
 * The fields on which the LMS and GEMS disagree, and what the import does
 * about each. An edit made only in the LMS is in neither `changes` nor
 * `conflicts`: the import leaves it alone without a word, which is why
 * the comparison lists it.
 */
function differencesOf(gems: Row, current: Row, merge: MergeResult): FieldDifference[] {
  return Object.entries(gems)
    .filter(([column, gemsValue]) => !sameValue(current[column], gemsValue))
    .map(([column, gemsValue]) => ({
      column,
      kind: column in merge.changes ? "waiting" : merge.conflicts.includes(column) ? "both" : "lms",
      gems: gemsValue,
      lms: current[column] ?? null,
    }));
}

/**
 * Create a batch of records in one insert. If the database refuses the
 * batch (one duplicate code, say), each record is tried by itself so that
 * only the bad one is left out.
 */
async function createRecords(
  def: TargetDef,
  state: RunState,
  batch: Array<{ gemsId: number; label: string; insert: Row; fields: Row }>,
  stats: TargetStats
): Promise<Array<{ gemsId: number; id: string; fields: Row }>> {
  if (state.options.dryRun) {
    stats.created += batch.length;
    // A stand-in id, so records that link to this one count as linked.
    return batch.map((b) => ({ gemsId: b.gemsId, id: `dry-run:${def.key}:${b.gemsId}`, fields: b.fields }));
  }

  const insert = (rows: Row[]) => state.service.from(def.table).insert(rows).select("id, gems_id");
  const made: Array<{ gemsId: number; id: string; fields: Row }> = [];
  const keep = (data: unknown) => {
    const fieldsByGemsId = new Map(batch.map((b) => [b.gemsId, b.fields]));
    for (const row of (data ?? []) as Array<{ id: string; gems_id: number }>) {
      made.push({ gemsId: row.gems_id, id: row.id, fields: fieldsByGemsId.get(row.gems_id)! });
    }
  };

  const whole = await insert(batch.map((b) => b.insert));
  if (!whole.error) {
    keep(whole.data);
  } else {
    for (const one of batch) {
      const single = await insert([one.insert]);
      if (single.error) {
        stats.skipped++;
        state.note(`${one.label} was not imported: ${refusal(single.error)}`);
      } else {
        keep(single.data);
      }
    }
  }
  stats.created += made.length;
  return made;
}

/** Why the database refused a write, in words an administrator can act on. */
function refusal(error: { code?: string; message: string }): string {
  if (error.code === "23505") return "its code is already used by another record in the LMS";
  if (error.code === "23503") return "it links to a record that is not in the LMS";
  return error.message;
}

/**
 * Apply GEMS's changes to one LMS record. Returns null when done, or why
 * not. Events follow the database's own rules: a status changes only
 * through gems_set_event_status (so it is recorded in the history), and a
 * locked event is not touched unless GEMS has unlocked it, which is done
 * as an update of its own first.
 */
async function applyChanges(
  def: TargetDef,
  state: RunState,
  existing: Row & { id: string },
  changes: Row
): Promise<string | null> {
  const { service } = state;
  const { status_code: status, ...rest } = changes;
  const update = async (values: Row) => {
    const { error } = await service.from(def.table).update(values).eq("id", existing.id);
    return error ? refusal(error) : null;
  };

  if (def.key === "event" && existing.locked === true) {
    if (rest.locked !== false) return "it is locked in the LMS";
    const unlocked = await update({ locked: false });
    if (unlocked !== null) return unlocked;
    delete rest.locked;
  }
  if (def.key === "event" && status !== undefined) {
    const { error } = await service.rpc("gems_set_event_status", {
      p_event_id: existing.id,
      p_status_code: status,
      p_user_id: state.options.userId,
      p_reason: "Changed in GEMS",
    });
    if (error) return refusal(error);
  }
  return Object.keys(rest).length > 0 ? update(rest) : null;
}
