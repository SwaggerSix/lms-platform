import { createServiceClient } from "@/lib/supabase/service";
import { IMPORT_TARGETS, type TargetKey, type Value } from "./mapping";
import { IMPORT_TABLES, importGems, type ComparedRecord, type FieldDifference } from "./run";

// ─────────────────────────────────────────────────────────────────
// GEMS comparison: how far the LMS's GEMS records agree with GEMS now.
//
// Both systems are in use until GEMS is retired, and the import reports
// only part of how they drift apart. A field edited in the LMS alone is
// left as it is without a word, and nothing says how recently GEMS was
// last read. This puts the whole picture in one answer:
//
//   - per record type: how many records GEMS has, how many are in both
//     and agree or differ, and which are in one system only;
//   - each differing field, with both values;
//   - how fresh the copy of GEMS is that all of this is compared with.
//
// It is a dry run of the import (which already reads and maps everything
// a comparison needs) plus a few counts. Nothing is written, and nothing
// is read from GEMS itself: only its mirror.
// ─────────────────────────────────────────────────────────────────

type Service = ReturnType<typeof createServiceClient>;

export interface TypeComparison {
  /** Records GEMS has now. */
  in_gems: number;
  /** Records in both GEMS and the LMS. */
  in_both: number;
  /** Of those, the ones every imported field agrees on. */
  same: number;
  /** Of those, the ones with at least one differing field. */
  differ: number;
  /** In GEMS only, and the next import brings them in. */
  to_import: number;
  /** In GEMS only, and the import refuses them; the Import screen says why. */
  refused: number;
  /** In GEMS only, with nothing to tell them by; never brought in. */
  blank: number;
  /** In the LMS, and GEMS no longer returns them. */
  gone: number;
  /** Made in the LMS: no GEMS record. */
  made_in_lms: number;
}

export interface ListedDifference {
  target: TargetKey;
  record_id: string;
  label: string;
  column: string;
  kind: FieldDifference["kind"];
  /** A link to another record: the two ids say nothing to a reader, so neither is sent. */
  link: boolean;
  /** Null for an empty field, for a link, and whenever values are not shown. */
  gems: string | null;
  lms: string | null;
}

export interface Freshness {
  /** The latest mirror run: the last time GEMS was read. */
  last_mirror_run: { started_at: string; completed_at: string | null; status: string } | null;
  last_import_run: { started_at: string; completed_at: string | null; status: string } | null;
  /** When the GEMS event read longest ago was last read; null with no events mirrored. */
  oldest_event_read_at: string | null;
  /** The event id the mirror's sweep through past events has reached. */
  catch_up_position: number | null;
  /** The sweep has not moved over the last few mirror runs. */
  catch_up_stalled: boolean;
}

export interface GemsComparison {
  compared_at: string;
  /** partial: the comparison ran out of time, and its counts are short. */
  status: "completed" | "partial";
  types: Record<TargetKey, TypeComparison>;
  /**
   * False when the caller may not open GEMS records: each differing field
   * is then named without its two values.
   */
  values_shown: boolean;
  /** Differing fields, in record-type order; at most MAX_LISTED. */
  differences: ListedDifference[];
  differences_not_listed: number;
  freshness: Freshness;
}

/** Most differing fields sent to the screen. */
export const MAX_LISTED = 200;
/** Longest value shown; a notes field can run to pages. */
const MAX_VALUE_LENGTH = 200;
/** Mirror runs looked at to tell whether the sweep is moving. */
const STALL_RUNS = 3;

/**
 * Whether the mirror's sweep through past events has stopped: the last
 * few runs all left it at the same event id. Fewer runs than that, or a
 * run with no position yet, is not enough to say so.
 */
export function catchUpStalled(positions: ReadonlyArray<number | null>): boolean {
  if (positions.length < STALL_RUNS) return false;
  const recent = positions.slice(0, STALL_RUNS);
  return recent[0] !== null && recent.every((p) => p === recent[0]);
}

function shown(value: Value): string | null {
  if (value === null) return null;
  const text = String(value);
  return text.length > MAX_VALUE_LENGTH ? `${text.slice(0, MAX_VALUE_LENGTH)}…` : text;
}

function listed(record: ComparedRecord, difference: FieldDifference, showValues: boolean): ListedDifference {
  const link = difference.column.endsWith("_id");
  const hide = link || !showValues;
  return {
    target: record.target,
    record_id: record.recordId,
    label: record.label,
    column: difference.column,
    kind: difference.kind,
    link,
    gems: hide ? null : shown(difference.gems),
    lms: hide ? null : shown(difference.lms),
  };
}

async function loadFreshness(service: Service): Promise<Freshness> {
  const [mirrorRuns, importRun, oldestEvent] = await Promise.all([
    service
      .from("gems_mirror_runs")
      .select("started_at, completed_at, status, sweep_cursor")
      .order("started_at", { ascending: false })
      .limit(STALL_RUNS),
    service
      .from("gems_import_runs")
      .select("started_at, completed_at, status")
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    service
      .from("gems_mirror_records")
      .select("last_seen_at")
      .eq("entity", "TrainingEvent")
      .is("missing_since", null)
      .order("last_seen_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
  ]);
  const error = mirrorRuns.error ?? importRun.error ?? oldestEvent.error;
  if (error) throw new Error(`Reading how fresh the GEMS mirror is: ${error.message}`);

  const runs = (mirrorRuns.data ?? []) as Array<{
    started_at: string;
    completed_at: string | null;
    status: string;
    sweep_cursor: number | null;
  }>;
  const positions = runs.map((r) => r.sweep_cursor);
  return {
    last_mirror_run: runs[0] ? { started_at: runs[0].started_at, completed_at: runs[0].completed_at, status: runs[0].status } : null,
    last_import_run: (importRun.data as Freshness["last_import_run"]) ?? null,
    oldest_event_read_at: (oldestEvent.data?.last_seen_at as string | undefined) ?? null,
    catch_up_position: positions.find((p) => p !== null) ?? null,
    catch_up_stalled: catchUpStalled(positions),
  };
}

/** How many records of each type were made in the LMS, with no GEMS record. */
async function countMadeInLms(service: Service): Promise<Record<TargetKey, number>> {
  const counts = await Promise.all(
    IMPORT_TARGETS.map(async (target) => {
      const { count, error } = await service
        .from(IMPORT_TABLES[target])
        .select("id", { count: "exact", head: true })
        .is("gems_id", null);
      if (error) throw new Error(`Counting ${IMPORT_TABLES[target]}: ${error.message}`);
      return [target, count ?? 0] as const;
    })
  );
  return Object.fromEntries(counts) as Record<TargetKey, number>;
}

export interface CompareOptions {
  /**
   * Send each differing field's two values. They may be a name, an address
   * or a note, so they are for callers who may open the records themselves.
   */
  showValues: boolean;
  now?: Date;
}

export async function compareGems(options: CompareOptions): Promise<GemsComparison> {
  const now = options.now ?? new Date();
  const service = createServiceClient();
  const compared = new Map<TargetKey, { inBoth: number; differ: number }>(
    IMPORT_TARGETS.map((t) => [t, { inBoth: 0, differ: 0 }])
  );
  const differences: ListedDifference[] = [];
  let notListed = 0;

  const [dryRun, madeInLms, freshness] = await Promise.all([
    importGems({
      dryRun: true,
      userId: null,
      now,
      onCompared: (record) => {
        const tally = compared.get(record.target)!;
        tally.inBoth++;
        if (record.differences.length > 0) tally.differ++;
        for (const difference of record.differences) {
          if (differences.length < MAX_LISTED) differences.push(listed(record, difference, options.showValues));
          else notListed++;
        }
      },
    }),
    countMadeInLms(service),
    loadFreshness(service),
  ]);
  // A dry run that failed has read little or nothing; its counts would
  // pass for "nothing differs".
  if (dryRun.status === "failed" || dryRun.status === "skipped") {
    throw new Error(dryRun.issues[0] ?? dryRun.reason ?? "The comparison could not read the GEMS records");
  }

  return {
    compared_at: now.toISOString(),
    status: dryRun.status,
    types: Object.fromEntries(
      IMPORT_TARGETS.map((target) => {
        const stats = dryRun.stats[target];
        const { inBoth, differ } = compared.get(target)!;
        return [
          target,
          {
            in_gems: stats.in_gems,
            in_both: inBoth,
            same: inBoth - differ,
            differ,
            to_import: stats.created,
            refused: stats.skipped,
            blank: stats.blank,
            gone: stats.gone,
            made_in_lms: madeInLms[target],
          },
        ];
      })
    ) as Record<TargetKey, TypeComparison>,
    values_shown: options.showValues,
    differences,
    differences_not_listed: notListed,
    freshness,
  };
}
