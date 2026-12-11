import { describe, it, expect } from "vitest";
import { courseOptions, matchState, needsMatching, suggestCourse, type MatchRow } from "@/components/gems/matching";

// What the Matching screen works out by itself. All data is fictional.

const row = (over: Partial<MatchRow>): MatchRow => ({ gems_id: 1, code: null, name: "Example", events: 4, linked_events: 0, match_id: null, ...over });
const course = (id: string, title: string, status = "published", code: string | null = null) => ({
  id, title, status, slug: `slug-${id}`, gems_course_code: code,
});

describe("matchState", () => {
  it("tells a match made by hand from a link the import made, in full or in part", () => {
    expect(matchState(row({}))).toBe("unmatched");
    expect(matchState(row({ linked_events: 1 }))).toBe("partly_linked");
    expect(matchState(row({ linked_events: 4 }))).toBe("linked");
    // A match by hand is "matched" even before the import has applied it.
    expect(matchState(row({ match_id: "c", linked_events: 0 }))).toBe("matched");
  });

  it("asks for a match only where some events are still unlinked and nobody has matched it", () => {
    expect([row({}), row({ linked_events: 1 }), row({ linked_events: 4 }), row({ match_id: "c" })].map(needsMatching)).toEqual([
      true, true, false, false,
    ]);
  });
});

describe("courseOptions", () => {
  it("lists published courses first and says when a course is not published", () => {
    const options = courseOptions([course("a", "Zebra Course", "archived"), course("b", "Zebra Course"), course("c", "Alpha Course", "draft"), course("d", "Mango Course", "published", "MC-1")]);
    expect(options).toEqual([
      { value: "d", label: "Mango Course (MC-1)" },
      { value: "b", label: "Zebra Course" },
      { value: "c", label: "Alpha Course [draft]" },
      { value: "a", label: "Zebra Course [archived]" },
    ]);
  });

  it("adds the slug when two courses would otherwise read the same", () => {
    const labels = courseOptions([course("a", "Twin Course"), course("b", "Twin Course"), course("c", "Only Course")]).map((o) => o.label);
    expect(labels).toEqual(["Only Course", "Twin Course · slug-a", "Twin Course · slug-b"]);
  });
});

describe("suggestCourse", () => {
  const courses = [
    course("one", "Example Leadership"),
    course("pub", "Paired Course"),
    course("arc", "Paired Course", "archived"),
    course("t1", "Twin Course"),
    course("t2", "Twin Course"),
    course("d1", "Old Course", "archived"),
    course("d2", "Old Course", "draft"),
  ];

  it("suggests the one course whose title is the GEMS name, whatever its case or spacing", () => {
    expect(suggestCourse("  example   LEADERSHIP ", courses)?.id).toBe("one");
  });

  it("prefers the published course of a published and archived pair", () => {
    expect(suggestCourse("Paired Course", courses)?.id).toBe("pub");
  });

  it("suggests nothing when the title is in doubt, only similar, or missing", () => {
    expect(suggestCourse("Twin Course", courses)).toBeNull();
    expect(suggestCourse("Old Course", courses)).toBeNull();
    expect(suggestCourse("Example Leadership II", courses)).toBeNull();
    expect(suggestCourse("Example", courses)).toBeNull();
    expect(suggestCourse(null, courses)).toBeNull();
    expect(suggestCourse("   ", [course("blank", " ")])).toBeNull();
  });
});
