import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * Award screen → "Open another attempt": admins only, only for a course the
 * certification needs, and an org admin only for their own learners.
 */

const CERT = "11111111-1111-4111-8111-111111111111";
const LEARNER = "22222222-2222-4222-8222-222222222222";
const COURSE = "33333333-3333-4333-8333-333333333333";
const OTHER_COURSE = "44444444-4444-4444-8444-444444444444";

let actor: { id: string; role: string; organization_id: string | null } | null;
let learnerOrg: string | null;
const reopen = vi.hoisted(() => ({ calls: [] as any[] }));

vi.mock("@/lib/auth/authorize", () => ({
  authorize: async () =>
    actor && actor.role !== "learner"
      ? { authorized: true, user: actor }
      : { authorized: false, error: actor ? "Insufficient permissions" : "Not authenticated", status: actor ? 403 : 401 },
}));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: async () => ({ success: true }) }));
vi.mock("@/lib/certifications/exam-fail", () => ({
  reopenExam: async (_s: unknown, args: unknown) => {
    reopen.calls.push(args);
    return { ok: true, attempt: 3 };
  },
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const q: any = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () =>
          table === "certifications"
            ? { data: { id: CERT, course_id: null, award_requires_course_id: null, award_requires_course_ids: [COURSE] } }
            : { data: { organization_id: learnerOrg } },
      };
      return q;
    },
  }),
}));

import { POST } from "@/app/api/certifications/award/reopen-exam/route";

const call = (body: Record<string, unknown>) =>
  POST(new NextRequest("http://localhost/api/certifications/award/reopen-exam", { method: "POST", body: JSON.stringify(body) }));
const body = { certification_id: CERT, user_id: LEARNER, course_id: COURSE };

beforeEach(() => {
  actor = { id: "chris", role: "super_admin", organization_id: null };
  learnerOrg = "o1";
  reopen.calls = [];
});

describe("POST /api/certifications/award/reopen-exam", () => {
  it("opens the attempt and passes the note on", async () => {
    const res = await call({ ...body, note: "Review Ecosystem." });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, attempt: 3 });
    expect(reopen.calls).toEqual([{ learnerId: LEARNER, courseId: COURSE, reopenedBy: "chris", note: "Review Ecosystem." }]);
  });

  it("is for admins", async () => {
    actor = { id: "l", role: "learner", organization_id: null };
    expect((await call(body)).status).toBe(403);
    actor = null;
    expect((await call(body)).status).toBe(401);
    expect(reopen.calls).toHaveLength(0);
  });

  it("won't touch a course the certification doesn't need", async () => {
    expect((await call({ ...body, course_id: OTHER_COURSE })).status).toBe(404);
    expect(reopen.calls).toHaveLength(0);
  });

  it("keeps an org admin to their own learners", async () => {
    actor = { id: "a", role: "admin", organization_id: "o2" };
    expect((await call(body)).status).toBe(404);
    actor = { id: "a", role: "admin", organization_id: "o1" };
    expect((await call(body)).status).toBe(200);
  });

  it("rejects a malformed request", async () => {
    expect((await call({ certification_id: CERT })).status).toBe(400);
  });
});
