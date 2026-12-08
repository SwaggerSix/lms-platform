import { describe, it, expect } from "vitest";
import { lessonsChangedSince, moveInProgressEnrollments, countInProgressLearners } from "@/lib/courses/versioning";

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
  it("flags a removed lesson, and everything when there's no snapshot", () => {
    expect(lessonsChangedSince([], snap)).toEqual(["l1"]);
    expect(lessonsChangedSince([{ id: "l1", content_url: "x" }], null)).toEqual(["l1"]);
  });
});

/** Records the filters of each query; resolves with the given result. */
function fakeService(result: { count?: number | null; error?: { message: string } | null }) {
  const queries: Array<{ ops: Array<[string, ...unknown[]]> }> = [];
  const service = {
    from: (table: string) => {
      const rec = { ops: [["from", table]] as Array<[string, ...unknown[]]> };
      queries.push(rec);
      const q: any = {};
      for (const op of ["select", "update", "eq", "in", "not", "neq", "is"]) {
        q[op] = (...args: unknown[]) => {
          rec.ops.push([op, ...args]);
          return q;
        };
      }
      q.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve({ count: result.count ?? null, error: result.error ?? null }).then(res, rej);
      return q;
    },
  };
  return { service: service as any, queries };
}

describe("moveInProgressEnrollments", () => {
  it("pins unpinned learners and moves those pinned elsewhere, in two server-side updates", async () => {
    const { service, queries } = fakeService({ count: 2 });
    expect(await moveInProgressEnrollments(service, "c", "v2")).toBe(4);
    const common = [
      ["from", "enrollments"],
      ["update", { course_version_id: "v2" }, { count: "exact" }],
      ["eq", "course_id", "c"],
      ["in", "status", ["enrolled", "in_progress"]],
    ];
    expect(queries.map((q) => q.ops)).toEqual([
      [...common, ["is", "course_version_id", null]],
      [...common, ["neq", "course_version_id", "v2"]],
    ]);
  });
  it("reports failure as null", async () => {
    expect(await moveInProgressEnrollments(fakeService({ error: { message: "boom" } }).service, "c", "v2")).toBeNull();
  });
});

describe("countInProgressLearners", () => {
  it("counts unpinned learners as on the live version", async () => {
    let call = 0;
    const service = {
      from: () => {
        const q: any = {};
        for (const op of ["select", "eq", "in", "not", "neq"]) q[op] = () => q;
        const n = call++ === 0 ? 5 : 2; // 5 in progress, 2 pinned to an older version
        q.then = (res: (v: unknown) => unknown) => Promise.resolve({ count: n }).then(res);
        return q;
      },
    } as any;
    expect(await countInProgressLearners(service, "c", "v9")).toEqual({ onLive: 3, onOlder: 2 });
  });
});
