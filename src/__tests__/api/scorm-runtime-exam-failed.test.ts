import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * Saving SCORM progress: the first save that reports "failed" (the Mosaic
 * player's "no exam attempts left") tells staff; later saves of the same fail
 * don't, and a fail after the exam was reopened does again.
 */

const ENROLLMENT = "11111111-1111-4111-8111-111111111111";
const LESSON = "22222222-2222-4222-8222-222222222222";

let progress: { id: string; bookmark_data: Record<string, any> } | null;
const notify = vi.hoisted(() => ({ calls: [] as any[], fail: false }));

vi.mock("@/lib/certifications/exam-fail", async (orig) => ({
  ...(await orig<typeof import("@/lib/certifications/exam-fail")>()),
  notifyExamFailed: async (_s: unknown, args: unknown) => {
    notify.calls.push(args);
    if (notify.fail) throw new Error("email down");
    return { notified: 1 };
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "auth-1" } } }) } }),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const q: any = {
        select: () => q,
        eq: () => q,
        single: async () =>
          table === "users"
            ? { data: { id: "lo" } }
            : table === "enrollments"
              ? { data: { id: ENROLLMENT, user_id: "lo", course_id: "mos100" } }
              : { data: { id: LESSON, module: { course_id: "mos100" } } },
        maybeSingle: async () => ({ data: progress }),
        update: (patch: any) => ({
          eq: async () => {
            progress = { id: progress!.id, bookmark_data: patch.bookmark_data };
            return { error: null };
          },
        }),
        insert: async (row: any) => {
          progress = { id: "lp1", bookmark_data: row.bookmark_data };
          return { error: null };
        },
      };
      return q;
    },
  }),
}));

import { PUT } from "@/app/api/scorm/runtime/route";

const save = (lessonStatus: string, scoreRaw: number | null = null, suspendData = '{"e":{"n":2,"sc":74}}') =>
  PUT(
    new NextRequest("http://localhost/api/scorm/runtime", {
      method: "PUT",
      body: JSON.stringify({
        enrollment_id: ENROLLMENT,
        lesson_id: LESSON,
        state: { lessonStatus, suspendData, scoreRaw, scoreMin: 0, scoreMax: 100 },
      }),
    })
  );

beforeEach(() => {
  progress = null;
  notify.calls = [];
  notify.fail = false;
});

describe("PUT /api/scorm/runtime — exam failed", () => {
  it("tells staff once, when the fail is first saved", async () => {
    expect((await save("incomplete")).status).toBe(200);
    expect(notify.calls).toHaveLength(0);

    expect((await save("failed", 74)).status).toBe(200);
    expect(notify.calls).toEqual([{ learnerId: "lo", courseId: "mos100", suspendData: '{"e":{"n":2,"sc":74}}', score: 74 }]);
    expect(typeof progress!.bookmark_data.examFailedAt).toBe("string");

    const first = progress!.bookmark_data.examFailedAt;
    await save("failed", 74);
    expect(notify.calls).toHaveLength(1);
    expect(progress!.bookmark_data.examFailedAt).toBe(first);
  });

  it("tells them again if a reopened exam is failed again", async () => {
    await save("failed", 74);
    await save("incomplete");
    expect(progress!.bookmark_data.examFailedAt).toBeUndefined();
    await save("failed", 70);
    expect(notify.calls).toHaveLength(2);
  });

  it("still saves the learner's progress when the notice can't be sent", async () => {
    notify.fail = true;
    expect((await save("failed", 74)).status).toBe(200);
    expect(progress!.bookmark_data.scorm.lessonStatus).toBe("failed");
  });

  it("refuses a save from a tab left open across a reopen, so it can't undo it", async () => {
    await save("failed", 74);
    // Staff open another attempt: 1 off the count, 1 extra attempt.
    progress!.bookmark_data.scorm.suspendData = '{"e":{"n":1,"a":1,"sc":74}}';
    progress!.bookmark_data.scorm.lessonStatus = "incomplete";

    const stale = await save("failed", 74);
    expect(stale.status).toBe(409);
    expect(progress!.bookmark_data.scorm.lessonStatus).toBe("incomplete");
    expect(notify.calls).toHaveLength(1);

    // The reopened course saves normally, and a third fail tells staff again.
    expect((await save("incomplete", null, '{"e":{"n":2,"a":1,"sc":74},"x":{"t":1}}')).status).toBe(200);
    expect((await save("failed", 78, '{"e":{"n":2,"a":1,"sc":78}}')).status).toBe(200);
    expect(notify.calls).toHaveLength(2);
  });
});
