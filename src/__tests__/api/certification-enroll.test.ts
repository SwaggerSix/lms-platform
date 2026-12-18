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
let requests: { id: string; certification_id: string; user_id: string; assigned_by: string; due_date: string | null; fulfilled_at: string | null }[];
let courseRows: { id: string; title: string; status: string; enrollment_type?: string; available_from: null; available_until: null }[];
let prerequisiteError: { message: string } | null;
let tenantCourseIds: string[] | null;
let neverSignedIn: boolean;

function resolve(table: string, ops: Op[]) {
  const arg = (op: string) => ops.find((o) => o.op === op)?.args[0];
  const eqv = (c: string) => ops.find((o) => o.op === "eq" && o.args[0] === c)?.args[1];
  const inv = (c: string) => (ops.find((o) => o.op === "in" && o.args[0] === c)?.args[1] ?? []) as string[];
  if (table === "certifications") return { data: cert, error: null };
  if (table === "courses") {
    // Returned out of order: the route must keep the certification's order.
    return { data: courseRows.filter((c) => inv("id").includes(c.id)).reverse(), error: null };
  }
  if (table === "users") {
    const all = [
      { id: A, first_name: "Ann", last_name: "Lee", email: "a@example.com", auth_id: "auth-a", login_id: null, organization_id: "org-1", manager_id: "mgr-1" },
      { id: B, first_name: "Ben", last_name: "Roy", email: null, auth_id: "auth-b", login_id: "ben01", organization_id: "org-2", manager_id: null },
    ];
    if (eqv("id")) return { data: all.find((u) => u.id === eqv("id")) ?? null, error: null };
    return { data: all.filter((u) => inv("id").includes(u.id)), error: null };
  }
  if (table === "certification_enrollment_requests") {
    const up = arg("upsert") as { certification_id: string; user_id: string; assigned_by: string; due_date: string | null; fulfilled_at: string | null } | undefined;
    if (up) {
      requests = requests.filter((r) => !(r.certification_id === up.certification_id && r.user_id === up.user_id));
      requests.push({ id: `req-${requests.length + 1}`, ...up });
      return { data: null, error: null };
    }
    const patch = arg("update") as { fulfilled_at: string } | undefined;
    if (patch) {
      for (const r of requests) if (r.id === eqv("id")) r.fulfilled_at = patch.fulfilled_at;
      return { data: null, error: null };
    }
    return { data: requests.filter((r) => r.user_id === eqv("user_id") && !r.fulfilled_at), error: null };
  }
  if (table === "course_prerequisites") {
    if (prerequisiteError) return { data: null, error: prerequisiteError };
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
  for (const op of ["select", "eq", "in", "is", "order", "limit", "insert", "upsert", "update"]) {
    q[op] = (...args: unknown[]) => {
      ops.push({ op, args });
      return q;
    };
  }
  for (const op of ["single", "maybeSingle"]) q[op] = async () => resolve(table, ops);
  q.then = (res: (v: unknown) => unknown) => Promise.resolve(resolve(table, ops)).then(res);
  return q;
}

const authorize = vi.fn(async (..._roles: string[]) => ({ authorized: true, user: admin }));
vi.mock("@/lib/auth/authorize", () => ({
  authorize: (...roles: string[]) => authorize(...roles),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({ from: (t: string) => query(t) }),
}));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: async () => ({ success: true }) }));
vi.mock("@/lib/tenants/tenant-queries", () => ({
  getTenantScope: async () => (tenantCourseIds ? { tenantId: "t1", courseIds: tenantCourseIds, userIds: [] } : null),
}));
vi.mock("@/lib/users/set-password-link", () => ({
  appBaseUrl: () => "https://lms.test",
  hasNeverSignedIn: async () => neverSignedIn,
  generateSetPasswordLink: async () => "https://auth.test/recover",
}));
const sendEmail = vi.fn(async (_m: { to: string; subject: string; html: string; text?: string }) => ({ success: true as const, id: "m" }));
vi.mock("@/lib/email/sender", () => ({
  sendEmail: (m: { to: string; subject: string; html: string; text?: string }) => sendEmail(m),
}));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/services/course-materials", () => ({ provisionCourseMaterials: vi.fn(async () => {}) }));
vi.mock("@/lib/gamification/point-rules", () => ({ awardForAction: vi.fn(async () => {}) }));
vi.mock("@/lib/ai/track-event", () => ({ trackLearningEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/webhooks/dispatcher", () => ({ dispatchWebhook: vi.fn(async () => {}) }));
vi.mock("@/lib/courses/versioning", () => ({ getCurrentCourseVersionId: vi.fn(async () => "ver-1") }));

import { GET, POST } from "@/app/api/certifications/[id]/enroll/route";
import { unlockCertificationCourses } from "@/lib/certifications/unlock";
import { createServiceClient } from "@/lib/supabase/service";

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
  requests = [];
  courseRows = [
    { id: C1, title: "MOS-100", status: "published", available_from: null, available_until: null },
    { id: C2, title: "MOS-230", status: "published", available_from: null, available_until: null },
  ];
  prerequisiteError = null;
  tenantCourseIds = null;
  neverSignedIn = false;
  sendEmail.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("/api/certifications/[id]/enroll", () => {
  it("lists the courses in the certification's order", async () => {
    const res = await GET(new NextRequest(`http://localhost/api/certifications/${CERT}/enroll`), params);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      courses: [
        { id: C1, title: "MOS-100" },
        { id: C2, title: "MOS-230" },
      ],
      missing: 0,
    });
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

  it("lets a manager enroll their direct reports, and no one else", async () => {
    admin = { id: "mgr-1", role: "manager", organization_id: "org-2" };
    const res = await enroll({ user_ids: [A, B] });
    expect(authorize).toHaveBeenLastCalledWith("admin", "manager");
    expect(await res.json()).toMatchObject({ enrolled: 2, skipped: 1 });
    expect(inserted.every((r) => r.user_id === A && r.assigned_by === "mgr-1")).toBe(true);

    // Ben is in the manager's organization but does not report to them.
    expect((await enroll({ user_ids: [B] })).status).toBe(403);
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

  it("says a failed or expired enrollment is not usable, instead of 'already enrolled'", async () => {
    enrollments = [{ user_id: A, course_id: C1, status: "expired", score: null }];
    const body = await (await enroll({ user_ids: [A] })).json();
    expect(body).toMatchObject({ enrolled: 1, already: 0, blocked: 1 });
    expect(body.results[0].courses[0]).toMatchObject({ result: "blocked", reason: "Their earlier enrollment in this course expired" });
    expect(body.results[0].courses[0].waiting).toBeUndefined();
  });

  it("enrolls no one when prerequisites can't be read", async () => {
    prerequisiteError = { message: "timeout" };
    const body = await (await enroll({ user_ids: [A] })).json();
    expect(body).toMatchObject({ enrolled: 0, failed: 2 });
    expect(inserted).toHaveLength(0);
  });

  it("refuses when a required course no longer exists", async () => {
    courseRows = courseRows.filter((c) => c.id !== C2);
    const got = await (await GET(new NextRequest(`http://localhost/api/certifications/${CERT}/enroll`), params)).json();
    expect(got.missing).toBe(1);
    expect((await enroll({ user_ids: [A] })).status).toBe(400);
    expect(inserted).toHaveLength(0);
  });

  it("refuses while a required course is not published", async () => {
    courseRows[1].status = "draft";
    const got = await (await GET(new NextRequest(`http://localhost/api/certifications/${CERT}/enroll`), params)).json();
    expect(got.unpublished).toEqual(["MOS-230"]);
    const res = await enroll({ user_ids: [A] });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("MOS-230");
    expect(inserted).toHaveLength(0);
  });

  it("keeps a course sold in the store to super admins", async () => {
    courseRows[0].enrollment_type = "assigned";
    // The super admin (the default caller) may still enroll people.
    expect((await enroll({ user_ids: [A] })).status).toBe(200);
    expect(inserted.length).toBeGreaterThan(0);
    inserted.length = 0;

    for (const caller of [
      { id: "admin-1", role: "admin", organization_id: "org-1" },
      { id: "mgr-1", role: "manager", organization_id: "org-1" },
    ]) {
      admin = caller;
      const res = await enroll({ user_ids: [A] });
      expect(res.status).toBe(403);
      expect((await res.json()).error).toContain("MOS-100");
      const got = await GET(new NextRequest(`http://localhost/api/certifications/${CERT}/enroll`), params);
      expect(got.status).toBe(403);
    }
    expect(inserted).toHaveLength(0);
  });

  it("returns each new enrollment's id", async () => {
    const body = await (await enroll({ user_ids: [A] })).json();
    expect(body.results[0].courses.map((c: { enrollmentId?: string }) => c.enrollmentId)).toEqual(["enr-1", "enr-2"]);
  });

  it("keeps a client admin to the courses their tenant is licensed for", async () => {
    admin = { id: "admin-1", role: "admin", organization_id: "org-1" };
    tenantCourseIds = [C1];
    expect((await enroll({ user_ids: [A] })).status).toBe(403);
    expect(inserted).toHaveLength(0);
    tenantCourseIds = [C1, C2];
    expect((await enroll({ user_ids: [A] })).status).toBe(200);
  });

  it("emails each person enrolled, and not a user-ID account", async () => {
    const body = await (await enroll({ user_ids: [A, B] })).json();
    expect(body.results.map((r: { email: string }) => r.email)).toEqual(["emailed", "no_inbox"]);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const mail = sendEmail.mock.calls[0][0];
    expect(mail.to).toBe("a@example.com");
    expect(mail.subject).toBe("You're enrolled: Mosaic Practitioner Certified");
    expect(mail.text).toContain("MOS-100");
    expect(mail.text).toContain("MOS-230");
    expect(mail.html).toContain("https://lms.test/learn/my-courses");
  });

  it("sends a set-password link to someone who has never signed in", async () => {
    neverSignedIn = true;
    const body = await (await enroll({ user_ids: [A] })).json();
    expect(body.results[0].email).toBe("emailed_setup");
    expect(sendEmail.mock.calls[0][0].html).toContain("https://auth.test/recover");
  });

  it("does not email someone who was already on every course", async () => {
    enrollments = [
      { user_id: A, course_id: C1, status: "enrolled", score: null },
      { user_id: A, course_id: C2, status: "enrolled", score: null },
    ];
    const body = await (await enroll({ user_ids: [A] })).json();
    expect(body.results[0].email).toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("opens a held-back course, and emails them, when they finish the prerequisite", async () => {
    prerequisites = [
      {
        course_id: C2,
        prerequisite_course_id: C1,
        requirement_type: "completion",
        min_score: null,
        prerequisite_course: { title: "MOS-100" },
      },
    ];
    const body = await (await enroll({ user_ids: [A], due_date: "2027-03-01" })).json();
    expect(body.results[0].courses[1]).toMatchObject({ result: "blocked", waiting: true });
    expect(sendEmail.mock.calls[0][0].text).toContain("We'll email you when that happens");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ user_id: A, certification_id: CERT, fulfilled_at: null });

    const service = createServiceClient();
    // Finishing something else opens nothing and leaves them waiting.
    expect(await unlockCertificationCourses(service, { userId: A, base: "https://lms.test" })).toBe(0);
    expect(requests[0].fulfilled_at).toBeNull();
    expect(sendEmail).toHaveBeenCalledTimes(1);

    enrollments.find((e) => e.course_id === C1)!.status = "completed";
    expect(await unlockCertificationCourses(service, { userId: A, base: "https://lms.test" })).toBe(1);
    expect(inserted.at(-1)).toMatchObject({ user_id: A, course_id: C2, assigned_by: "admin-1", due_date: "2027-03-01" });
    expect(requests[0].fulfilled_at).not.toBeNull();
    expect(sendEmail).toHaveBeenCalledTimes(2);
    const mail = sendEmail.mock.calls[1][0];
    expect(mail.subject).toBe("Your next course is open: Mosaic Practitioner Certified");
    expect(mail.text).toContain("MOS-230");

    // Nothing left to open: a later completion does nothing.
    expect(await unlockCertificationCourses(service, { userId: A, base: "https://lms.test" })).toBe(0);
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it("rejects a body without people", async () => {
    expect((await enroll({ user_ids: [] })).status).toBe(400);
    expect((await enroll({ user_ids: ["not-an-id"] })).status).toBe(400);
  });
});
