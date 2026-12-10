// Date arithmetic for the GEMS calendar. Months are "YYYY-MM" and days are
// "YYYY-MM-DD" text throughout, the form the API uses for an event's dates,
// so days compare correctly as plain strings. The arithmetic is done in UTC
// only to step through days without daylight-saving gaps; nothing here
// depends on the reader's time zone.

const MONTH = /^(\d{4})-(\d{2})$/;
const pad = (n: number) => String(n).padStart(2, "0");
const isoDay = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/** True for a real month written "YYYY-MM", e.g. "2027-03". */
export function isMonth(value: unknown): value is string {
  const m = typeof value === "string" ? MONTH.exec(value) : null;
  return m !== null && Number(m[1]) >= 1900 && Number(m[2]) >= 1 && Number(m[2]) <= 12;
}

/** The month `by` months after (or, when negative, before) the given one. */
export function shiftMonth(month: string, by: number): string {
  const [year, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(year, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}

/** "March 2027". */
export function monthTitle(month: string): string {
  const [year, m] = month.split("-").map(Number);
  return new Date(Date.UTC(year, m - 1, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

/**
 * The weeks a month's calendar shows, Sunday first, each a row of seven
 * days. The first and last rows are filled out with the neighbouring
 * months' days, so every row is complete.
 */
export function monthWeeks(month: string): string[][] {
  const [year, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(year, m - 1, 1));
  const lastDay = new Date(Date.UTC(year, m, 0)).getUTCDate();
  const start = 1 - first.getUTCDay(); // day of the month the first Sunday falls on; 0 or less when it is in the month before
  const weekCount = Math.ceil((lastDay - start + 1) / 7);
  return Array.from({ length: weekCount }, (_, week) =>
    Array.from({ length: 7 }, (_, weekday) => isoDay(new Date(Date.UTC(year, m - 1, start + week * 7 + weekday))))
  );
}

/**
 * Events under each day they cover, from their start date to their end
 * date inclusive. Only the given days are filled in; within a day, events
 * keep the order they were given in.
 */
export function eventsByDay<T extends { start_date: string; end_date: string }>(
  events: readonly T[],
  days: readonly string[]
): Map<string, T[]> {
  const byDay = new Map<string, T[]>(days.map((day) => [day, []]));
  for (const event of events) {
    for (const day of days) {
      if (event.start_date <= day && day <= event.end_date) byDay.get(day)!.push(event);
    }
  }
  return byDay;
}
