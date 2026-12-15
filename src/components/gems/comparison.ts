import type { Freshness, ListedDifference } from "@/lib/gems/import/compare";

// Pure helpers for the Compare screen: what about the copy of GEMS needs
// attention, and how a differing field is put into words.

const HOUR = 3_600_000;
/** GEMS is read and imported every hour; a few misses in a row is a fault. */
const LATE_AFTER_HOURS = 3;
/**
 * The mirror's sweep re-reads every past event in under two weeks, so an
 * event not read for three has been missed.
 */
const UNREAD_AFTER_DAYS = 21;

const hoursSince = (iso: string, now: Date) => Math.floor((now.getTime() - new Date(iso).getTime()) / HOUR);

/**
 * What to tell an administrator about the copy of GEMS the comparison
 * rests on. An empty list means it is being kept up to date.
 */
export function freshnessWarnings(f: Freshness, now: Date): string[] {
  const warnings: string[] = [];

  if (f.last_mirror_run === null) {
    warnings.push("GEMS has not been read yet, so there is nothing to compare with.");
  } else {
    const hours = hoursSince(f.last_mirror_run.started_at, now);
    if (hours >= LATE_AFTER_HOURS) warnings.push(`GEMS was last read ${hours} hours ago. It should be read every hour.`);
    if (f.last_mirror_run.status !== "completed" && f.last_mirror_run.status !== "running") {
      warnings.push(`The last read of GEMS did not finish cleanly (${f.last_mirror_run.status}).`);
    }
  }

  if (f.last_import_run === null) {
    warnings.push("The import has not run yet.");
  } else {
    const hours = hoursSince(f.last_import_run.started_at, now);
    if (hours >= LATE_AFTER_HOURS) warnings.push(`The import last ran ${hours} hours ago. Check that the hourly import is turned on.`);
  }

  if (f.catch_up_stalled) {
    warnings.push(
      `The catch-up through past events has stopped at GEMS event id ${f.catch_up_position}. Past events after it are not being read.`
    );
  }

  if (f.oldest_event_read_at !== null) {
    const days = Math.floor(hoursSince(f.oldest_event_read_at, now) / 24);
    if (days >= UNREAD_AFTER_DAYS) warnings.push(`Some GEMS events have not been read again for ${days} days.`);
  }
  return warnings;
}

/** A column name as words: "training_location_id" reads "training location". */
export function fieldLabel(column: string): string {
  return column.replace(/_id$/, "").replace(/_/g, " ");
}

export const KIND_TEXT: Record<ListedDifference["kind"], string> = {
  waiting: "Changed in GEMS. The next import copies it to the LMS, unless the record is a locked event.",
  lms: "Changed in the LMS. It stays as it is.",
  both: "Changed in both. The LMS value is kept.",
};
