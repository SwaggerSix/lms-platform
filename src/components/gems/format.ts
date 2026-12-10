// Display helpers shared by the GEMS screens.

/**
 * "2027-03-01" as a local date, e.g. "Mar 1, 2027". Built from the parts:
 * new Date("2027-03-01") reads the string as UTC and can show the day before.
 */
export function formatDate(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  if (!m) return "";
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/** One date, or "start – end" when they differ. */
export function formatDateRange(start: string | null | undefined, end: string | null | undefined): string {
  const a = formatDate(start);
  const b = formatDate(end);
  return !b || a === b ? a : `${a} – ${b}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleString("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function personName(p: { first_name?: string | null; last_name?: string | null; email?: string | null }): string {
  return [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email || "";
}

/** Today as YYYY-MM-DD in the user's own time zone, shifted by `days`. */
export function localIsoDate(days = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * What to send for a form: on create (original null), filled-in fields
 * only; on update, fields that changed, with an emptied field sent as null
 * to clear it. Empty text and null count as the same value on both sides.
 */
export function formChanges(
  form: Record<string, string | boolean>,
  original: Record<string, unknown> | null
): Record<string, unknown> {
  const blankAsNull = (v: unknown) => (v === "" || v === undefined ? null : v);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(form)) {
    const next = blankAsNull(value);
    if (original === null) {
      if (next !== null) out[key] = next;
    } else if (blankAsNull(original[key]) !== next) {
      out[key] = next;
    }
  }
  return out;
}
