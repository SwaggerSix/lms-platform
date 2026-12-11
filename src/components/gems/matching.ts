import type { SelectOption } from "@/components/ui/select";
import type { Course } from "./use-gems-lookups";

// Pure helpers for the Matching screen: what a GEMS course or instructor
// needs, how an LMS course is offered in the pick list, and which course
// to suggest.

/** A GEMS course or instructor the imported events use. */
export interface MatchRow {
  gems_id: number;
  /** GEMS product code; courses only, and most have none. */
  code: string | null;
  name: string | null;
  events: number;
  /** How many of those events are linked to an LMS course or user now. */
  linked_events: number;
  /** The LMS course or user an administrator matched it to. */
  match_id: string | null;
}

export type MatchState = "matched" | "linked" | "partly_linked" | "unmatched";

/**
 * matched: an administrator chose the LMS record. linked: nobody did, but
 * the import linked every event by itself. partly_linked: it linked some.
 */
export function matchState(row: MatchRow): MatchState {
  if (row.match_id !== null) return "matched";
  if (row.linked_events === 0) return "unmatched";
  return row.linked_events >= row.events ? "linked" : "partly_linked";
}

/** Nothing to do for a row that is matched by hand or fully linked by the import. */
export function needsMatching(row: MatchRow): boolean {
  const state = matchState(row);
  return state === "unmatched" || state === "partly_linked";
}

const STATUS_ORDER: Record<string, number> = { published: 0, draft: 1, archived: 2 };

/**
 * LMS courses as pick-list options: published first, then by title. The
 * label says when a course is not published, and adds the course's slug
 * when two would otherwise read the same, because the LMS holds many
 * pairs of courses with one title (a published one and an archived one).
 */
export function courseOptions(courses: readonly Course[]): SelectOption[] {
  const base = (c: Course) =>
    [c.title, c.gems_course_code ? ` (${c.gems_course_code})` : "", c.status === "published" ? "" : ` [${c.status}]`].join("");
  const seen = new Map<string, number>();
  for (const c of courses) seen.set(base(c), (seen.get(base(c)) ?? 0) + 1);
  return [...courses]
    .sort(
      (a, b) =>
        (STATUS_ORDER[a.status] ?? 3) - (STATUS_ORDER[b.status] ?? 3) || a.title.localeCompare(b.title) || a.slug.localeCompare(b.slug)
    )
    .map((c) => ({ value: c.id, label: seen.get(base(c))! > 1 ? `${base(c)} · ${c.slug}` : base(c) }));
}

const normal = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * The LMS course to suggest for a GEMS course: the one whose title is the
 * GEMS name, when that is not in doubt. One course with that title is
 * suggested; of several, the single published one; otherwise none. A
 * suggestion is only ever offered, never applied by itself.
 */
export function suggestCourse(gemsName: string | null, courses: readonly Course[]): Course | null {
  if (gemsName === null || normal(gemsName) === "") return null;
  const sameTitle = courses.filter((c) => normal(c.title) === normal(gemsName));
  if (sameTitle.length === 1) return sameTitle[0];
  const published = sameTitle.filter((c) => c.status === "published");
  return published.length === 1 ? published[0] : null;
}
