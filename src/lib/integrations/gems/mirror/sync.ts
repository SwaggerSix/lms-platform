import { createServiceClient } from "@/lib/supabase/service";
import { GemsApiError, GemsClient, GemsNotJsonError } from "../client";
import type { GemsConfig } from "../types";
import {
  GEMS_EVENT_ENTITY,
  GEMS_EVENT_ID_FIELD,
  GEMS_EVENT_SEARCH_READ_TIME_FIELDS,
  GEMS_LIST_ENTITIES,
} from "./entities";
import {
  planChanges,
  planEventReads,
  readId,
  rowsToRecords,
  toRecord,
  withoutFields,
  type ChangePlan,
  type ExistingRecord,
  type MirrorRecord,
} from "./plan";

// ─────────────────────────────────────────────────────────────────
// GEMS mirror: a read-only copy of GEMS in the LMS (Phase 1).
//
// Each run reads GEMS's reference lists in full, asks GEMS's search which
// events are upcoming, and reads those events and a budget of past events
// one by one, then stores what changed in gems_mirror_records (latest
// copy) and gems_mirror_versions (every version). GEMS is only read,
// never written.
//
// Off unless the GEMS integration's config has mirror_enabled: true.
// ─────────────────────────────────────────────────────────────────

type Service = ReturnType<typeof createServiceClient>;

export interface EntityStats {
  fetched: number;
  created: number;
  changed: number;
  unchanged: number;
  missing: number;
  /** Rows GEMS returned without an id; reported, not stored. */
  without_id?: number;
  /**
   * Only for records read from inside another record (PO lines inside a
   * PO): how many of those parent rows carried a list of them, empty or
   * not. 0 means GEMS's list of the parents does not send them at all, so
   * they have to be read some other way.
   */
  parents_with_list?: number;
  /** The endpoint answered 404/405: not in this GEMS version. */
  unavailable?: boolean;
}

export interface GemsMirrorResult {
  run_id: string | null;
  status: "completed" | "partial" | "failed" | "skipped";
  reason?: string;
  stats: Record<string, EntityStats>;
  errors: string[];
}

/** Default budget of past events read one by one per run. */
const DEFAULT_EVENT_READS = 150;
/**
 * Past events this recent are re-read every run (actuals land after
 * delivery), newest first, as far as the budget allows: planEventReads
 * keeps part of it for the sweep through older events.
 */
const RECENT_DAYS = 180;
/** Stop reading GEMS this long after starting, to finish inside the 300 s function limit. */
const DEFAULT_TIME_BUDGET_MS = 230_000;
/** A run still "running" after this long is taken to have died. */
const STALE_RUN_MS = 15 * 60_000;
/** Records per database write; event payloads are large. */
const WRITE_BATCH = 100;
/** Most errors kept on a run, so one broken endpoint cannot bloat the log. */
const MAX_ERRORS = 200;
const PAGE = 1000;

export async function mirrorGems(
  integrationId: string,
  opts: { now?: Date; timeBudgetMs?: number } = {}
): Promise<GemsMirrorResult> {
  const service = createServiceClient();
  const started = Date.now();
  const deadline = started + (opts.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS);
  const now = opts.now ?? new Date();
  const result: GemsMirrorResult = { run_id: null, status: "completed", stats: {}, errors: [] };
  const addError = (msg: string) => {
    if (result.errors.length < MAX_ERRORS) result.errors.push(msg);
  };

  const { data: integration, error: intError } = await service
    .from("external_integrations")
    .select("id, provider, is_active, config")
    .eq("id", integrationId)
    .single();
  if (intError || !integration) throw new Error(`Integration not found: ${integrationId}`);
  if (integration.provider !== "gems") throw new Error(`Integration ${integrationId} is not a GEMS integration`);
  const config = integration.config as GemsConfig;
  if (!integration.is_active || config.mirror_enabled !== true) {
    return { ...result, status: "skipped", reason: "GEMS mirror is not enabled for this integration" };
  }

  // One run at a time: the cron and an admin's "run now" can overlap.
  const { data: running } = await service
    .from("gems_mirror_runs")
    .select("id")
    .eq("integration_id", integrationId)
    .eq("status", "running")
    .gte("started_at", new Date(now.getTime() - STALE_RUN_MS).toISOString())
    .limit(1);
  if (running && running.length > 0) {
    return { ...result, status: "skipped", reason: "Another GEMS mirror run is in progress" };
  }

  const { data: prevRun } = await service
    .from("gems_mirror_runs")
    .select("sweep_cursor")
    .eq("integration_id", integrationId)
    .in("status", ["completed", "partial"])
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data: run, error: runError } = await service
    .from("gems_mirror_runs")
    .insert({ integration_id: integrationId, status: "running", started_at: now.toISOString() })
    .select("id")
    .single();
  if (runError || !run) throw new Error(`Could not start a GEMS mirror run: ${runError?.message ?? "no row"}`);
  result.run_id = run.id;

  const client = new GemsClient(config);
  const ctx: WriteContext = { service, integrationId, runId: run.id, nowIso: now.toISOString() };
  let sweepCursor: number | null = prevRun?.sweep_cursor ?? null;

  try {
    // 1. Reference lists, each in full.
    for (const def of GEMS_LIST_ENTITIES) {
      if (Date.now() > deadline) {
        addError(`Out of time before ${def.entity}; it is read next run`);
        break;
      }
      let rows: unknown[];
      try {
        rows = await client.getList(def.path);
      } catch (err) {
        if (await notInThisGems(err, service, integrationId, def.entity)) {
          result.stats[def.entity] = { ...emptyStats(), unavailable: true };
        } else {
          addError(`${def.entity}: ${message(err)}`);
        }
        continue;
      }
      const { records, withoutId, parentsWithList } = rowsToRecords(def.entity, def.idField, rows, def.children);
      for (const [entity, list] of records) {
        try {
          const existing = await loadExisting(service, integrationId, entity);
          const plan = planChanges(existing, list, { complete: true });
          await applyPlan(ctx, plan);
          const inParents = parentsWithList.get(entity);
          result.stats[entity] = {
            ...statsFor(list.length, plan, withoutId.get(entity)),
            ...(inParents === undefined ? {} : { parents_with_list: inParents }),
          };
        } catch (err) {
          addError(`${entity}: ${message(err)}`);
        }
      }
    }

    // 2. Training events.
    sweepCursor = await mirrorEvents(client, ctx, {
      now,
      deadline,
      prevCursor: sweepCursor,
      budget: positiveInt(config.mirror_event_reads_per_run) ?? DEFAULT_EVENT_READS,
      stats: result.stats,
      addError,
    });

    const anyRead = Object.values(result.stats).some((s) => s.fetched > 0);
    result.status = result.errors.length === 0 ? "completed" : anyRead ? "partial" : "failed";
  } catch (err) {
    addError(message(err));
    result.status = "failed";
  }

  await service
    .from("gems_mirror_runs")
    .update({
      status: result.status,
      completed_at: new Date().toISOString(),
      stats: result.stats,
      errors: result.errors,
      sweep_cursor: sweepCursor,
    })
    .eq("id", run.id);

  return result;
}

/**
 * Every upcoming event GEMS's search lists, and past events (recent ones
 * every run, older ones a slice per run), each read by id. Returns the
 * sweep cursor to store on the run.
 *
 * The search is used only to learn which events are upcoming. It returns
 * an event with its course, instructor, training contact and customer
 * division ids blank (it sends those as nested records), so an event
 * stored from the search had no course or instructor in the LMS until
 * after it was held. The same event read by id carries them.
 */
async function mirrorEvents(
  client: GemsClient,
  ctx: WriteContext,
  args: {
    now: Date;
    deadline: number;
    prevCursor: number | null;
    budget: number;
    stats: Record<string, EntityStats>;
    addError: (msg: string) => void;
  }
): Promise<number | null> {
  const { now, deadline, prevCursor, budget, stats, addError } = args;
  const rows = new Map<string, unknown>();
  /** The search's own copy of each upcoming event: see the fallback below. */
  const searched = new Map<string, unknown>();
  let withoutId = 0;
  const keep = (row: unknown, into = rows) => {
    const id = readId(row, GEMS_EVENT_ID_FIELD);
    if (id === null) withoutId++;
    else into.set(id, row);
  };

  // GEMS's search lists upcoming events only, one year per call as the
  // existing sync does (a wide range can be cut short).
  const year = now.getUTCFullYear();
  for (let y = year - 1; y <= year + 5; y++) {
    try {
      const { events, totalCount } = await client.searchTrainingEventsPage({
        earliestDate: `${y}-01-01T00:00:00`,
        lastDate: `${y}-12-31T23:59:59`,
      });
      if (totalCount !== null && totalCount > events.length) {
        addError(`GEMS search returned ${events.length} of ${totalCount} events for ${y}`);
      }
      // The search stamps some fields with the time of the read; mirroring
      // them would record every upcoming event as changed on every run.
      for (const event of events) keep(withoutFields(event, GEMS_EVENT_SEARCH_READ_TIME_FIELDS), searched);
    } catch (err) {
      addError(`Event search ${y}: ${message(err)}`);
    }
  }
  const upcomingIds = new Set(searched.keys());

  const existing = await loadExisting(ctx.service, ctx.integrationId, GEMS_EVENT_ENTITY);
  const recentSince = new Date(now.getTime() - RECENT_DAYS * 86_400_000).toISOString().slice(0, 10);
  const reads = planEventReads({ existing, upcomingIds, recentSince, prevCursor, budget });

  const gone: string[] = [];
  let cursor = prevCursor;
  const sweepSet = new Set(reads.sweep);
  // Upcoming events first: they are what schedulers look at, and they are
  // not counted against the budget for past events.
  for (const id of [...upcomingIds, ...reads.recent, ...reads.sweep]) {
    if (Date.now() > deadline) {
      addError("Out of time reading events one by one; the rest are read next run");
      break;
    }
    try {
      keep(await client.getTrainingEvent(id));
    } catch (err) {
      // The search has just listed an upcoming event, so a 404 for it is a
      // fault to report, not an event that has gone from GEMS.
      if (err instanceof GemsApiError && err.status === 404 && !upcomingIds.has(id)) {
        if (existing.has(id)) gone.push(id);
      } else {
        addError(`Event ${id}: ${message(err)}`);
      }
    }
    // Advance only past ids actually tried, so a run cut short resumes there.
    if (sweepSet.has(id)) cursor = Number(id);
  }

  // An upcoming event that could not be read by id is stored from the
  // search only when the mirror has never held it, so a new event still
  // appears. One already held is left as it is: overwriting it with the
  // search's copy would blank its course and instructor until the next run.
  for (const [id, row] of searched) {
    if (!rows.has(id) && !existing.has(id)) rows.set(id, row);
  }

  const records: MirrorRecord[] = [...rows.entries()].map(([id, row]) =>
    toRecord(GEMS_EVENT_ENTITY, id, row, true)
  );
  const plan = planChanges(existing, records, { complete: false, goneIds: gone });
  await applyPlan(ctx, plan);
  stats[GEMS_EVENT_ENTITY] = statsFor(records.length, plan, withoutId);
  return cursor;
}

// ─── Database helpers ────────────────────────────────────────────

interface WriteContext {
  service: Service;
  integrationId: string;
  runId: string;
  nowIso: string;
}

/** Every mirrored record of one entity, keyed by GEMS id (paged: tables pass 1,000 rows). */
/**
 * Whether a failed list read means this GEMS version has no such list, which
 * is reported as `unavailable` and not as an error.
 *
 * 404 and 405 say so outright. A web page with status 200 is what GEMS
 * serves for an /api path it does not have, but a sign-in or error page
 * looks the same, so it counts only while the mirror holds nothing for the
 * list: one that has returned records before and now answers with a page
 * has broken, and stays an error.
 */
async function notInThisGems(
  err: unknown,
  service: Service,
  integrationId: string,
  entity: string
): Promise<boolean> {
  if (err instanceof GemsApiError) return err.status === 404 || err.status === 405;
  if (!(err instanceof GemsNotJsonError) || !err.html) return false;
  const { data, error } = await service
    .from("gems_mirror_records")
    .select("id")
    .eq("integration_id", integrationId)
    .eq("entity", entity)
    .limit(1);
  // If the check itself fails, keep the error visible.
  return !error && (data ?? []).length === 0;
}

async function loadExisting(
  service: Service,
  integrationId: string,
  entity: string
): Promise<Map<string, ExistingRecord>> {
  const out = new Map<string, ExistingRecord>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await service
      .from("gems_mirror_records")
      .select("id, gems_id, payload_hash, missing_since, event_date")
      .eq("integration_id", integrationId)
      .eq("entity", entity)
      .order("gems_id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Reading mirrored ${entity}: ${error.message}`);
    for (const r of data ?? []) {
      out.set(r.gems_id as string, {
        id: r.id as string,
        hash: r.payload_hash as string,
        missing: r.missing_since !== null,
        eventDate: (r.event_date as string | null) ?? null,
      });
    }
    if (!data || data.length < PAGE) return out;
  }
}

async function applyPlan(ctx: WriteContext, plan: ChangePlan): Promise<void> {
  const { service, integrationId, runId, nowIso } = ctx;

  for (const batch of chunks(plan.upserts, WRITE_BATCH)) {
    const { error } = await service.rpc("gems_mirror_upsert", {
      p_integration_id: integrationId,
      p_run_id: runId,
      p_records: batch.map((r) => ({
        entity: r.entity,
        gems_id: r.gemsId,
        payload: r.payload,
        payload_hash: r.hash,
        event_date: r.eventDate,
      })),
    });
    if (error) throw new Error(`Writing mirror records: ${error.message}`);
  }

  for (const ids of chunks(plan.seen, 200)) {
    const { error } = await service
      .from("gems_mirror_records")
      .update({ last_seen_at: nowIso, missing_since: null })
      .in("id", ids);
    if (error) throw new Error(`Refreshing mirror records: ${error.message}`);
  }

  for (const ids of chunks(plan.markMissing, 200)) {
    const { error } = await service
      .from("gems_mirror_records")
      .update({ missing_since: nowIso })
      .in("id", ids);
    if (error) throw new Error(`Marking mirror records missing: ${error.message}`);
  }
}

// ─── Small helpers ───────────────────────────────────────────────

function emptyStats(): EntityStats {
  return { fetched: 0, created: 0, changed: 0, unchanged: 0, missing: 0 };
}

function statsFor(fetched: number, plan: ChangePlan, withoutId?: number): EntityStats {
  return { fetched, ...plan.stats, ...(withoutId ? { without_id: withoutId } : {}) };
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function positiveInt(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
