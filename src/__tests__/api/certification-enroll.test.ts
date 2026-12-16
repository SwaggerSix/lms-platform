import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * Admin → Certifications → Enroll puts people on the course(s) a
 * certification needs. It keeps the rules of assigning one course: no
 * duplicate enrollment, prerequisites honoured, and an org admin acts only on
 * their own organization.
 */

const CERT = "11111111-1111-4111-8111-111111111111";
const C1 = "c1111111-1111-4111-8111-111111111111";
const C2 = "c2222222-2222-4222-8222-222222222222";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

type Op = { op: string; args: unknown[] };

let admin: { id: string; role: string; organization_id: string | null };
let cert: Record<string, unknown> | null;
let prerequisites: Record<string, unknown>[];
let enrollments: { user_id: string; course_id: string; status: string; score: number | null }[];
let inserted: Record<string, unknown>[];

function resolve(table: string, ops: Op[]) {
  const arg = (op: string) => ops.find((o) => o.op === op)?.args[0];
  const eqv = (c: string) => ops.find((o) => o.op === "eq" && o.args[0] === c)?.args[1];
  const inv = (c: string) => (ops.find((o) => o.op === "in" && o.args[0] === c)?.args[1] ?? []) as string[];
  if (table === "certifications") return { data: cert, error: null };
  if (table === "courses") {
    const all = [
      { id: C1, title: "MOS-100", available_from: null, available_until: null },
      { id: C2, title: "MOS-230", available_from: null, available_until: null },
    ];
    // Returned out of order: the route must keep the certification's order.
    return { data: all.filter((c) => inv("id").includes(c.id)).reverse(), error: null };
  }
  if (table === "users") {
    const all = [
      { id: A, first_name: "Ann", last_name: "Lee", email: "a@example.com", organization_id: "org-1", manager_id: null },
      { id: B, first_name: "Ben", last_name: "Roy", email: "b@example.com", organization_id: "org-2", manager_id: null },
    ];
    return { data: all.filter((u) => inv("id").includes(u.id)), error: null };
  }
  if (table === "course_prerequisites") {
    return { data: prerequisites.filter((p) => inv("course_id").includes(String(p.course_id))), error: null };
  }
  if (table === "enrollments") {
    const row = arg("insert") as { user_id: string; course_id: string } | undefined;
    if (row) {
      inserted.push(row);
      enrollments.push({ user_id: row.user_id, course_id: row.course_id, status: "enrolled", score: null });
      return { data: { id: `enr-${inserted.length}` }, error: null };
    }
    return {
      data: enrollments.filter((e) => e.user_id === eqv("user_id") && inv("course_id").includes(e.course_id)),
      error: null,
    };
  }
  return { data: null, error: null };
}

function query(table: string) {
  const ops: Op[] = [];
  const q: Record<string, unknown> = {};
  for (const op of ["select", "eq", "in", "order", "limit", "insert"]) {
    q[op] = (...args: unknown[]) => {
      ops.push({ op, args });
      return q;
    };
  }
  for (const op of ["single", "maybeSingle"]) q[op] = async () => resolve(table, ops);
  q.then = (res: (v: unknown) => unknown) => Promise.resolve(resolve(table, ops)).then(res);
  return q;
}

vi.mock("@/lib/auth/authorize", () => ({
  authorize: async () => ({ authorized: true, user: admin }),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({ from: (t: string) => query(t) }),
}));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: async () => ({ success: true }) }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/services/course-materials", () => ({ provisionCourseMaterials: vi.fn(async () => {}) }));
vi.mock("@/lib/gamification/point-rules", () => ({ awardForAction: vi.fn(async () => {}) }));
vi.mock("@/lib/ai/track-event", () => ({ trackLearningEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/webhooks/dispatcher", () => ({ dispatchWebhook: vi.fn(async () => {}) }));
vi.mock("@/lib/courses/versioning", () => ({ getCurrentCourseVersionId: vi.fn(async () => "ver-1") }));

import { GET, POST } from "@/app/api/certifications/[id]/enroll/route";

const params = { params: Promise.resolve({ id: CERT }) };
const enroll = (body: unknown) =>
  POST(
    new NextRequest(`http://localhost/api/certifications/${CERT}/enroll`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params
  );

beforeEach(() => {
  admin = { id: "admin-1", role: "super_admin", organization_id: null };
  cert = {
    id: CERT,
    name: "Mosaic Practitioner Certified",
    status: "active",
    course_id: null,
    award_requires_course_id: null,
    award_requires_course_ids: [C1, C2],
  };
  prerequisites = [];
  enrollments = [];
  inserted = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("/api/certifications/[id]/enroll", () => {
  it("lists the courses in the certification's order", async () => {
    const res = await GET(new NextRequest(`http://localhost/api/certifications/${CERT}/enroll`), params);
    expect(res.status).toBe(200);
    expect((await res.json()).courses).toEqual([
      { id: C1, title: "MOS-100" },
      { id: C2, title: "MOS-230" },
    ]);
  });

  it("enrolls each person in every required course, assigned by the admin", async () => {
    const res = await enroll({ user_ids: [A, B], due_date: "2027-03-01" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ enrolled: 4, already: 0, blocked: 0, failed: 0, skipped: 0 });
    expect(inserted).toHaveLength(4);
    expect(inserted[0]).toMatchObject({
      user_id: A,
      course_id: C1,
      assigned_by: "admin-1",
      due_date: "2027-03-01",
      course_version_id: "ver-1",
    });
  });

  it("uses the course of a completion certificate", async () => {
    cert = { ...cert, course_id: C2, award_requires_course_ids: [] };
    const body = await (await enroll({ user_ids: [A] })).json();
    expect(body.enrolled).toBe(1);
    expect(inserted[0]).toMatchObject({ user_id: A, course_id: C2 });
  });

  it("leaves a course the person already has alone", async () => {
    enrollments = [{ user_id: A, course_id: C1, status: "completed", score: 90 }];
    const body = await (await enroll({ user_ids: [A] })).json();
    expect(body).toMatchObject({ enrolled: 1, already: 1 });
    expect(inserted.map((r) => r.course_id)).toEqual([C2]);
  });

  it("does not enroll past an unmet prerequisite, and says why", async () => {
    prerequisites = [
      {
        course_id: C2,
        prerequisite_course_id: C1,
        requirement_type: "completion",
        min_score: null,
        prerequisite_course: { title: "MOS-100" },
      },
    ];
    const body = await (await enroll({ user_ids: [A] })).json();
    expect(body).toMatchObject({ enrolled: 1, blocked: 1 });
    expect(body.results[0].courses[1]).toMatchObject({ result: "blocked", reason: "Needs to finish MOS-100 first" });
    expect(inserted.map((r) => r.course_id)).toEqual([C1]);
  });

  it("lets a prerequisite of enrollment be met by an earlier course in the same list", async () => {
    prerequisites = [
      {
        course_id: C2,
        prerequisite_course_id: C1,
        requirement_type: "enrollment",
        min_score: null,
        prerequisite_course: { title: "MOS-100" },
      },
    ];
    const body = await (await enroll({ user_ids: [A] })).json();
    expect(body).toMatchObject({ enrolled: 2, blocked: 0 });
  });

  it("skips people outside an org admin's organization", async () => {
    admin = { id: "admin-1", role: "admin", organization_id: "org-1" };
    const body = await (await enroll({ user_ids: [A, B] })).json();
    expect(body).toMatchObject({ enrolled: 2, skipped: 1 });
    expect(inserted.every((r) => r.user_id === A)).toBe(true);
  });

  it("refuses when nobody picked is in scope", async () => {
    admin = { id: "admin-1", role: "admin", organization_id: "org-1" };
    const res = await enroll({ user_ids: [B] });
    expect(res.status).toBe(403);
    expect(inserted).toHaveLength(0);
  });

  it("refuses a retired certification, or one without a course", async () => {
    cert = { ...cert, status: "inactive" };
    expect((await enroll({ user_ids: [A] })).status).toBe(400);
    cert = { ...cert, status: "active", award_requires_course_ids: [] };
    expect((await enroll({ user_ids: [A] })).status).toBe(400);
    expect(inserted).toHaveLength(0);
  });

  it("rejects a body without people", async () => {
    expect((await enroll({ user_ids: [] })).status).toBe(400);
    expect((await enroll({ user_ids: ["not-an-id"] })).status).toBe(400);
  });
});
