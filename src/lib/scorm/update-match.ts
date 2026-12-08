/**
 * Spotting "this upload is a new version of a course you already have", so the
 * import page can offer to update that course instead of creating a duplicate.
 * Pure functions: shared by the import page and its tests.
 */

export interface ExistingScormCourse {
  courseId: string;
  title: string;
  slug: string;
  status: string;
  /** Learners still taking the course. */
  inProgress: number;
  lessons: Array<{ id: string; title: string; fileName: string | null }>;
}

/**
 * A package file name with the parts that change between versions removed:
 * the extension, dates (2026-12-08, 20261208), version tags (v2, _v3),
 * browser download suffixes ("(1)", " copy") and words like "final" or
 * "update". "AOP-100-gC-SCORM12-2026-12-08.zip" → "aop-100-gc-scorm12".
 */
export function packageStem(fileName: string): string {
  let s = fileName.toLowerCase().trim();
  s = s.replace(/\.zip$/, "");
  s = s.replace(/\s*\(\d+\)$/, "");
  s = s.replace(/[\s_-]+copy$/, "");
  s = s.replace(/(^|[\s_-])\d{4}[-_.]?\d{2}[-_.]?\d{2}(?=$|[\s_-])/g, "$1");
  s = s.replace(/(^|[\s_-])v\d+(\.\d+)*(?=$|[\s_-])/g, "$1");
  s = s.replace(/(^|[\s_-])(final|update|updated|new|latest|fixed)(?=$|[\s_-])/g, "$1");
  s = s.replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return s;
}

function sameTitle(a: string, b: string) {
  const n = (x: string) => x.toLowerCase().replace(/\s+/g, " ").trim();
  return n(a) !== "" && n(a) === n(b);
}

/**
 * Existing courses this upload probably updates: a package in the course has
 * the same file-name stem, or the course has the title typed for the new
 * course. Archived courses are never suggested. Courses with learners come
 * first.
 */
export function findLikelyCourses(
  fileName: string,
  typedTitle: string | undefined,
  courses: ExistingScormCourse[]
): Array<ExistingScormCourse & { lessonId: string | null }> {
  const stem = packageStem(fileName);
  const out: Array<ExistingScormCourse & { lessonId: string | null }> = [];
  for (const c of courses) {
    if (c.status === "archived" || c.lessons.length === 0) continue;
    const byFile = c.lessons.find((l) => l.fileName && stem !== "" && packageStem(l.fileName) === stem);
    if (byFile) {
      out.push({ ...c, lessonId: byFile.id });
    } else if (typedTitle && sameTitle(typedTitle, c.title)) {
      // A title alone can't say which package to replace in a multi-package
      // course: null means "ask which one".
      out.push({ ...c, lessonId: c.lessons.length === 1 ? c.lessons[0].id : null });
    }
  }
  return out.sort((a, b) => b.inProgress - a.inProgress || a.title.localeCompare(b.title));
}
