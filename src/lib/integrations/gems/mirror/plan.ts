import { createHash } from "node:crypto";
import { gemsDatePart } from "../client";
import type { GemsMirrorChild } from "./entities";

// ─────────────────────────────────────────────────────────────────
// Pure planning for the GEMS mirror: turning GEMS rows into records,
// deciding what changed, and choosing which events to read by id.
// No I/O here, so every rule can be tested directly.
// ─────────────────────────────────────────────────────────────────

export type ScalarValue = string | number | boolean | null;
export type MirrorPayload = Record<string, ScalarValue>;

export interface MirrorRecord {
  entity: string;
  gemsId: string;
  payload: MirrorPayload;
  hash: string;
  /** Training events only: the start date, YYYY-MM-DD. */
  eventDate: string | null;
}

export interface ExistingRecord {
  id: string;
  hash: string;
  missing: boolean;
  eventDate: string | null;
}

/**
 * A row's own fields only: strings, numbers, booleans and nulls. Nested
 * objects and arrays are dropped because each related record is mirrored
 * as its own entity, and a nested copy would change this record's hash
 * whenever the related record changed.
 */
export function scalarize(row: unknown): MirrorPayload {
  const out: MirrorPayload = {};
  if (!row || typeof row !== "object" || Array.isArray(row)) return out;
  for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
    if (k === "$id" || k === "$ref") continue;
    if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      out[k] = v;
    }
  }
  return out;
}

/** SHA-256 of the payload with keys sorted, so field order never matters. */
export function hashPayload(payload: MirrorPayload): string {
  const sorted = Object.keys(payload)
    .sort()
    .map((k) => [k, payload[k]]);
  return createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
}

/** A property of a GEMS row, matched case-insensitively. */
export function getField(row: unknown, field: string): unknown {
  if (!row || typeof row !== "object") return undefined;
  const o = row as Record<string, unknown>;
  if (field in o) return o[field];
  const lower = field.toLowerCase();
  const key = Object.keys(o).find((k) => k.toLowerCase() === lower);
  return key === undefined ? undefined : o[key];
}

/** A copy of a GEMS row without the named properties, matched case-insensitively. */
export function withoutFields(row: unknown, fields: readonly string[]): unknown {
  if (!row || typeof row !== "object" || Array.isArray(row)) return row;
  const drop = new Set(fields.map((f) => f.toLowerCase()));
  return Object.fromEntries(Object.entries(row).filter(([k]) => !drop.has(k.toLowerCase())));
}

/** A GEMS id as text; null when absent, empty or not a scalar. */
export function readId(row: unknown, idField: string): string | null {
  const v = getField(row, idField);
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v === "string" && v.trim() !== "") return v.trim();
  return null;
}

export function toRecord(entity: string, gemsId: string, row: unknown, withEventDate = false): MirrorRecord {
  const payload = scalarize(row);
  return {
    entity,
    gemsId,
    payload,
    hash: hashPayload(payload),
    eventDate: withEventDate ? gemsDatePart(getField(row, "startDate")) : null,
  };
}

/**
 * A list nested inside a GEMS row, or null when the row carries none.
 * GEMS writes a nested list as `{ "$values": [...] }` rather than as a
 * bare array (.NET reference preservation), and that wrapper is still
 * there after the client has resolved the response's references. Reading
 * only bare arrays is why the first live runs mirrored 253 purchase
 * orders and none of their lines.
 */
function nestedList(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object") return null;
  const wrapped = (value as Record<string, unknown>).$values;
  return Array.isArray(wrapped) ? wrapped : null;
}

/**
 * GEMS rows to mirror records. Rows without an id are counted, not
 * guessed at: the run reports them so nothing is silently skipped.
 * Children (e.g. PO lines inside a PO) come back under their own entity,
 * with a count of the parent rows that carried a list of them at all, so
 * a run can tell "GEMS sent no lines" from "this list never has them".
 */
export function rowsToRecords(
  entity: string,
  idField: string,
  rows: readonly unknown[],
  children: readonly GemsMirrorChild[] = []
): { records: Map<string, MirrorRecord[]>; withoutId: Map<string, number>; parentsWithList: Map<string, number> } {
  const records = new Map<string, MirrorRecord[]>([[entity, []]]);
  const withoutId = new Map<string, number>();
  const parentsWithList = new Map<string, number>();
  for (const c of children) {
    records.set(c.entity, []);
    parentsWithList.set(c.entity, 0);
  }

  const add = (name: string, field: string, row: unknown) => {
    const id = readId(row, field);
    if (id === null) {
      withoutId.set(name, (withoutId.get(name) ?? 0) + 1);
      return;
    }
    records.get(name)!.push(toRecord(name, id, row));
  };

  for (const row of rows) {
    add(entity, idField, row);
    for (const c of children) {
      const list = nestedList(getField(row, c.key));
      if (list === null) continue;
      parentsWithList.set(c.entity, parentsWithList.get(c.entity)! + 1);
      for (const child of list) add(c.entity, c.idField, child);
    }
  }
  return { records, withoutId, parentsWithList };
}

export interface ChangePlan {
  /** New records and records whose payload changed: write them and a version. */
  upserts: MirrorRecord[];
  /** Existing record ids seen again unchanged: refresh last_seen. */
  seen: string[];
  /** Existing record ids GEMS no longer returns: set missing_since. */
  markMissing: string[];
  stats: { created: number; changed: number; unchanged: number; missing: number };
}

/**
 * What to write for one entity.
 *
 * `complete` means `records` is GEMS's whole list for the entity, so an
 * existing record not in it has gone from GEMS. Training events are read
 * a slice at a time, so for them only `goneIds` (a 404 by id) marks a
 * record missing. Duplicate ids in one fetch keep the last row.
 */
export function planChanges(
  existing: ReadonlyMap<string, ExistingRecord>,
  records: readonly MirrorRecord[],
  opts: { complete: boolean; goneIds?: Iterable<string> }
): ChangePlan {
  const plan: ChangePlan = {
    upserts: [],
    seen: [],
    markMissing: [],
    stats: { created: 0, changed: 0, unchanged: 0, missing: 0 },
  };
  const latest = new Map(records.map((r) => [r.gemsId, r]));

  for (const [gemsId, record] of latest) {
    const prior = existing.get(gemsId);
    if (!prior) {
      plan.upserts.push(record);
      plan.stats.created++;
    } else if (prior.hash !== record.hash) {
      plan.upserts.push(record);
      plan.stats.changed++;
    } else {
      // Unchanged, but seen: refresh it (and clear "missing" if it came back).
      plan.seen.push(prior.id);
      plan.stats.unchanged++;
    }
  }

  const gone = new Set<string>(opts.goneIds ?? []);
  for (const [gemsId, prior] of existing) {
    if (latest.has(gemsId) || prior.missing) continue;
    if (opts.complete || gone.has(gemsId)) {
      plan.markMissing.push(prior.id);
      plan.stats.missing++;
    }
  }
  return plan;
}

/**
 * The part of each run's budget kept for the history sweep, however many
 * recent events there are. Without it the sweep stops for good once recent
 * events alone fill the budget, and ids the LMS has never read stay
 * unread. That happened in December 2026, when the sweep reached 86 blank
 * events GEMS dates inside the recent window.
 */
const SWEEP_SHARE = 1 / 3;

export interface EventReadPlan {
  /** Recently held events to re-read, newest first. */
  recent: string[];
  /** History sweep ids, ascending. */
  sweep: string[];
  /** Highest id the sweep will reach; the next run starts after it. */
  sweepCursor: number | null;
}

/**
 * Which training events to read one by one this run.
 *
 * GEMS's search lists upcoming events only, yet past events keep changing
 * (actual expenses and invoices are entered after delivery). So each run:
 *  1. re-reads the mirrored events that started on or after `recentSince`
 *     and are not in the upcoming search, newest first, up to the part of
 *     `budget` not kept for the sweep (see SWEEP_SHARE);
 *  2. spends the rest of `budget` sweeping event ids upward from after
 *     `prevCursor`, wrapping back to 1 past the highest known id, so
 *     every event, including ones the LMS has never seen and recent ones
 *     step 1 had no room for, is read again every few runs.
 */
export function planEventReads(input: {
  existing: ReadonlyMap<string, ExistingRecord>;
  upcomingIds: ReadonlySet<string>;
  recentSince: string;
  prevCursor: number | null;
  budget: number;
}): EventReadPlan {
  const { existing, upcomingIds, recentSince, prevCursor } = input;
  const budget = Math.max(0, Math.floor(input.budget));

  const recent = [...existing.entries()]
    .filter(([id, r]) => !r.missing && r.eventDate !== null && r.eventDate >= recentSince && !upcomingIds.has(id))
    .sort((a, b) => (b[1].eventDate! < a[1].eventDate! ? -1 : b[1].eventDate! > a[1].eventDate! ? 1 : 0))
    .map(([id]) => id)
    .slice(0, budget - Math.ceil(budget * SWEEP_SHARE));

  const numericIds = [...existing.keys(), ...upcomingIds]
    .map((id) => Number(id))
    .filter((n) => Number.isInteger(n) && n > 0);
  const maxKnown = numericIds.length > 0 ? Math.max(...numericIds) : 0;

  const room = budget - recent.length;
  const skip = new Set<string>([...recent, ...upcomingIds]);
  const sweep: string[] = [];
  let cursor = prevCursor !== null && prevCursor < maxKnown ? prevCursor : 0;
  let steps = 0;
  // Walk at most one full cycle, so an all-skipped range cannot loop forever.
  while (sweep.length < room && maxKnown > 0 && steps < maxKnown) {
    cursor = cursor >= maxKnown ? 1 : cursor + 1;
    steps++;
    const id = String(cursor);
    if (!skip.has(id)) sweep.push(id);
  }

  return { recent, sweep, sweepCursor: maxKnown > 0 && steps > 0 ? cursor : prevCursor };
}
