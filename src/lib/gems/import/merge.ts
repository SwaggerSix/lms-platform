import type { Row, Value } from "./mapping";

// ─────────────────────────────────────────────────────────────────
// GEMS import: deciding what to change on a record that is already in
// the LMS. Pure, so the rule can be tested directly.
//
// Both systems are in use during the parallel run, so a field can change
// on either side. The snapshot holds the value last taken from GEMS, which
// tells the two apart:
//
//   GEMS value   LMS value            result
//   ──────────   ──────────────────   ─────────────────────────────────
//   unchanged    anything             left alone (an LMS edit stands)
//   changed      still the snapshot   updated to the GEMS value
//   changed      same as GEMS now     nothing to do
//   changed      changed too          left alone, reported as a conflict
//
// A conflict leaves the snapshot where it was, so it is reported on every
// run until the two values agree again.
//
// A column missing from the snapshot is one the import has never set: it
// was added to the import after the record came in. If the LMS has nothing
// in it, it is filled from GEMS; if the LMS holds a different value, that
// value is kept and reported, as for any other field changed on both sides.
// ─────────────────────────────────────────────────────────────────

export interface MergeResult {
  /** Columns to update in the LMS, with their GEMS values. */
  changes: Row;
  /** Columns where GEMS and the LMS have both changed; the LMS value is kept. */
  conflicts: string[];
  /** The snapshot to store once `changes` has been applied. */
  snapshot: Row;
  /** False when `snapshot` equals the one passed in. */
  snapshotChanged: boolean;
}

/**
 * Whether two column values are the same. The database returns dates,
 * times and numbers in its own spelling ("9" for 9.00), so values that
 * print alike are equal; booleans and nulls only equal themselves.
 */
export function sameValue(a: Value | undefined, b: Value | undefined): boolean {
  const x = a ?? null;
  const y = b ?? null;
  if (x === y) return true;
  if (x === null || y === null || typeof x === "boolean" || typeof y === "boolean") return false;
  if (typeof x === "number" || typeof y === "number") return Number(x) === Number(y);
  return false;
}

/**
 * @param gems     the record's columns as GEMS has them now
 * @param snapshot the columns as last taken from GEMS, or null if never
 * @param current  the record's columns in the LMS now
 */
export function mergeRecord(gems: Row, snapshot: Row | null, current: Row): MergeResult {
  const changes: Row = {};
  const conflicts: string[] = [];
  const next: Row = {};

  for (const [column, gemsValue] of Object.entries(gems)) {
    const known = snapshot !== null && column in snapshot;
    const taken = known ? snapshot[column] : undefined;
    const lmsValue = current[column];

    if (sameValue(lmsValue, gemsValue)) {
      next[column] = gemsValue;
    } else if (known && sameValue(gemsValue, taken)) {
      next[column] = taken as Value;
    } else if (known ? sameValue(lmsValue, taken) : (lmsValue ?? null) === null) {
      changes[column] = gemsValue;
      next[column] = gemsValue;
    } else {
      conflicts.push(column);
      if (known) next[column] = taken as Value;
    }
  }

  const before = snapshot ?? {};
  const snapshotChanged =
    snapshot === null ||
    Object.keys(next).length !== Object.keys(before).length ||
    Object.entries(next).some(([column, value]) => !(column in before) || !sameValue(before[column], value));
  return { changes, conflicts, snapshot: next, snapshotChanged };
}
