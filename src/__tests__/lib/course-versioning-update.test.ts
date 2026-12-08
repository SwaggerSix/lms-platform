import { describe, it, expect } from "vitest";
import { lessonsChangedSince, moveInProgressEnrollments } from "@/lib/courses/versioning";

/**
 * Course SCORM page: "you have an update that isn't live yet" is worked out from
 * the live lessons vs the current version's snapshot, and "Everyone" moves only
 * learners still taking the course onto the new version.
 */

const snap = { modules: [{ lessons: [{ id: "l1", content_url: "/scorm-content/old/index.html" }] }] } as any;

describe("lessonsChangedSince", () => {
  it("is empty when nothing changed", () => {
    expect(lessonsChangedSince([{ id: "l1", content_url: "/scorm-content/old/index.html" }], snap)).toEqual([]);
  });
  it("flags a replaced package and an added lesson", () => {
    expect(
      lessonsChangedSince(
        [
          { id: "l1", content_url: "/scorm-content/new/index.html" },
          { id: "l2", content_url: "/scorm-content/x/index.html" },
        ],
        snap
      )
    ).toEqual(["l1", "l2"]);
  });
});

function fakeService(rows: Array<{ id: string; course_version_id: string | null }>, failUpdate = false) {
  const calls: { statuses?: string[]; updatedIds?: string[]; value?: unknown } = {};
  const service = {
    from: () => {
      const q: any = {};
      q.select = () => q;
      q.eq = () => q;
      q.in = (col: string, vals: string[]) => {
        if (col === "status") {
          calls.statuses = vals;
          return Promise.resolve({ data: rows, error: null });
        }
        calls.updatedIds = vals;
        return Promise.resolve({ error: failUpdate ? { message: "boom" } : null });
      };
      q.update = (v: unknown) => {
        calls.value = v;
        return q;
      };
      return q;
    },
  };
  return { service: service as any, calls };
}

describe("moveInProgressEnrollments", () => {
  it("moves only in-progress learners not already on the version", async () => {
    const { service, calls } = fakeService([
      { id: "e1", course_version_id: "v1" },
      { id: "e2", course_version_id: "v2" },
      { id: "e3", course_version_id: null },
    ]);
    expect(await moveInProgressEnrollments(service, "c", "v2")).toBe(2);
    expect(calls.statuses).toEqual(["enrolled", "in_progress"]);
    expect(calls.updatedIds).toEqual(["e1", "e3"]);
    expect(calls.value).toEqual({ course_version_id: "v2" });
  });
  it("does nothing when everyone is already on it, and reports failure as null", async () => {
    expect(await moveInProgressEnrollments(fakeService([{ id: "e1", course_version_id: "v2" }]).service, "c", "v2")).toBe(0);
    expect(await moveInProgressEnrollments(fakeService([{ id: "e1", course_version_id: "v1" }], true).service, "c", "v2")).toBeNull();
  });
});
