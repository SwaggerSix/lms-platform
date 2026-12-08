import { describe, it, expect } from "vitest";
import { packageStem, findLikelyCourses, type ExistingScormCourse } from "@/lib/scorm/update-match";

/**
 * Upload page: a .zip that's a new version of a course already on the LMS is
 * recognised from its file name (or a matching typed title), so the admin is
 * offered "update that course" instead of silently creating a duplicate.
 */

describe("packageStem", () => {
  it("drops the parts that change between versions", () => {
    expect(packageStem("AOP-100-gC-SCORM12-2026-12-08.zip")).toBe("aop-100-gc-scorm12");
    expect(packageStem("AOP-100-gC-SCORM12.zip")).toBe("aop-100-gc-scorm12");
    expect(packageStem("AOP-100-gC-SCORM12 (1).zip")).toBe("aop-100-gc-scorm12");
    expect(packageStem("Onboarding_v3_final.zip")).toBe("onboarding");
    expect(packageStem("Onboarding 20261208 copy.zip")).toBe("onboarding");
  });
  it("keeps edition and course codes apart", () => {
    expect(packageStem("FAC-100-gC-SCORM12.zip")).not.toBe(packageStem("FAC-100-GGS-SCORM12.zip"));
    expect(packageStem("AOP-100-gC-SCORM12.zip")).not.toBe(packageStem("FAC-100-gC-SCORM12.zip"));
  });
});

const course = (over: Partial<ExistingScormCourse>): ExistingScormCourse => ({
  courseId: "c1",
  title: "The Art of Presentation",
  slug: "aop",
  status: "published",
  inProgress: 2,
  lessons: [{ id: "l1", title: "The Art of Presentation", fileName: "AOP-100-gC-SCORM12.zip" }],
  ...over,
});

describe("findLikelyCourses", () => {
  it("matches a dated re-export to the live course and picks its package", () => {
    const m = findLikelyCourses("AOP-100-gC-SCORM12-2026-12-08.zip", undefined, [course({})]);
    expect(m.map((x) => [x.courseId, x.lessonId])).toEqual([["c1", "l1"]]);
  });
  it("matches by typed title when the file name is different", () => {
    const m = findLikelyCourses("export.zip", "the art of  presentation", [course({})]);
    expect(m).toHaveLength(1);
  });
  it("asks which package when only the title matches a multi-package course", () => {
    const two = course({
      lessons: [
        { id: "l1", title: "Part 1", fileName: "p1.zip" },
        { id: "l2", title: "Part 2", fileName: "p2.zip" },
      ],
    });
    expect(findLikelyCourses("export.zip", "The Art of Presentation", [two])[0].lessonId).toBeNull();
    expect(findLikelyCourses("p2-2026-12-08.zip", undefined, [two])[0].lessonId).toBe("l2");
  });
  it("never suggests archived courses, and ignores unrelated ones", () => {
    expect(findLikelyCourses("AOP-100-gC-SCORM12.zip", undefined, [course({ status: "archived" })])).toEqual([]);
    expect(findLikelyCourses("FAC-100-GGS-SCORM12.zip", undefined, [course({})])).toEqual([]);
  });
  it("puts courses with learners first", () => {
    const m = findLikelyCourses("AOP-100-gC-SCORM12.zip", undefined, [
      course({ courseId: "copy", title: "AOP copy", inProgress: 0, lessons: [{ id: "x", title: "x", fileName: "AOP-100-gC-SCORM12-2026-12-08.zip" }] }),
      course({}),
    ]);
    expect(m.map((x) => x.courseId)).toEqual(["c1", "copy"]);
  });
});
