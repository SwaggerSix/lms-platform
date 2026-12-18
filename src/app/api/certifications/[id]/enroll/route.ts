import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorize } from "@/lib/auth/authorize";
import { createServiceClient } from "@/lib/supabase/service";
import { rateLimit } from "@/lib/rate-limit";
import { assignScope } from "@/lib/enrollments/assign-scope";
import { getTenantScope } from "@/lib/tenants/tenant-queries";
import { appBaseUrl } from "@/lib/users/set-password-link";
import {
  enrollInCertificationCourses,
  loadCertificationCourses,
  type CertCourse,
  type CourseOutcome,
} from "@/lib/certifications/enroll";
import { emailCertificationCourses, type EnrollEmailOutcome } from "@/lib/certifications/enroll-notify";
import { newlyEnrolled, recordWaiting, stillWaiting } from "@/lib/certifications/unlock";

/**
 * Put people on the course(s) a certification needs, in one step. Used by
 * Admin → Certifications → Enroll, and by managers from Assignments → Assign →
 * Certification.
 *
 * - GET: the courses that would be assigned.
 * - POST { user_ids, due_date? }: enrol each person in each course and email
 *   them. People outside the caller's scope are skipped (super admin:
 *   anyone; an org admin: their organization; a manager, or an admin without
 *   an organization: their direct reports). A course held back by a prerequisite is enrolled, and emailed
 *   about, when the learner finishes the earlier course (unlock.ts).
 *
 * Anyone but a super admin may only use courses licensed to their tenant,
 * and may not use a course that is sold in the store (enrollment_type
 * "assigned"): enrolling someone in it for free is a super admin's call.
 */

// Up to 50 people, each on several courses.
export const maxDuration = 300;

const MAX_PEOPLE = 50;
const AT_ONCE = 5;

const EnrollSchema = z.object({
  user_ids: z.array(z.string().uuid()).min(1, "Pick at least one person").max(MAX_PEOPLE, `Enroll at most ${MAX_PEOPLE} people at a time`),
  due_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date (YYYY-MM-DD)")
    .nullable()
    .optional(),
});

type Service = ReturnType<typeof createServiceClient>;
type Admin = { id: string; role: string; organization_id: string | null };

const fail = (error: string, status: number) => ({ res: NextResponse.json({ error }, { status }) }) as const;

async function loadCertification(service: Service, admin: Admin, request: NextRequest, id: string) {
  if (!z.string().uuid().safeParse(id).success) return fail("Certification not found", 404);
  const { data: cert } = await service
    .from("certifications")
    .select("id, name, status, course_id, award_requires_course_id, award_requires_course_ids")
    .eq("id", id)
    .maybeSingle();
  if (!cert) return fail("Certification not found", 404);

  const loaded = await loadCertificationCourses(service, cert);
  if (!loaded) return fail("Internal server error", 500);

  if (admin.role !== "super_admin") {
    // A course sold in the store is bought, or given by a super admin.
    if (loaded.sold.length) {
      return fail(
        `${loaded.sold.join(", ")} ${loaded.sold.length === 1 ? "is" : "are"} sold in the store. Only a platform administrator can enroll people without a purchase.`,
        403
      );
    }
    // A client admin acts only on courses their tenant is licensed for.
    const tenant = await getTenantScope(admin.id, admin.role, request);
    if (tenant && loaded.courses.some((c) => !tenant.courseIds.includes(c.id))) {
      return fail("This certification's courses are not available to your organization", 403);
    }
  }
  return { cert, courses: loaded.courses, missing: loaded.missing, unpublished: loaded.unpublished } as const;
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authorize("admin", "manager");
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const { id } = await params;
  const loaded = await loadCertification(createServiceClient(), auth.user, request, id);
  if ("res" in loaded) return loaded.res;
  return NextResponse.json({
    certification: { id: loaded.cert.id, name: loaded.cert.name },
    courses: loaded.courses.map((c) => ({ id: c.id, title: c.title })),
    // Required courses that no longer exist; Enroll is refused while any are.
    missing: loaded.missing,
    // Required courses that are a draft or archived; Enroll is refused while any are.
    unpublished: loaded.unpublished,
  });
}

type Person = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  auth_id: string | null;
  login_id: string | null;
  organization_id: string | null;
  manager_id: string | null;
};

type PersonResult = { userId: string; name: string; courses: CourseOutcome[]; email?: EnrollEmailOutcome };

async function enrollPerson(
  service: Service,
  person: Person,
  ctx: { cert: { id: string; name: string }; courses: CertCourse[]; adminId: string; dueDate: string | null; base: string }
): Promise<PersonResult> {
  const courses = await enrollInCertificationCourses(service, {
    userId: person.id,
    courses: ctx.courses,
    assignedBy: ctx.adminId,
    dueDate: ctx.dueDate,
  });
  const result: PersonResult = {
    userId: person.id,
    name: `${person.first_name ?? ""} ${person.last_name ?? ""}`.trim() || person.email || person.login_id || "Unknown",
    courses,
  };
  const enrolled = newlyEnrolled(courses);
  const waiting = stillWaiting(courses);
  if (waiting.length) {
    await recordWaiting(service, {
      certificationId: ctx.cert.id,
      userId: person.id,
      assignedBy: ctx.adminId,
      dueDate: ctx.dueDate,
      waiting: true,
    });
  }
  if (enrolled.length) {
    result.email = await emailCertificationCourses(service, {
      kind: "enrolled",
      user: person,
      certificationName: ctx.cert.name,
      enrolled,
      waiting,
      base: ctx.base,
    });
  }
  return result;
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authorize("admin", "manager");
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const rl = await rateLimit(`certification-enroll:${auth.user.id}`, 10, 60000);
  if (!rl.success) return NextResponse.json({ error: "Too many requests" }, { status: 429 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = EnrollSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });
  }

  const service = createServiceClient();
  const { id } = await params;
  const loaded = await loadCertification(service, auth.user, request, id);
  if ("res" in loaded) return loaded.res;
  const { cert, courses } = loaded;
  if (cert.status !== "active") {
    return NextResponse.json({ error: "This certification is retired" }, { status: 400 });
  }
  if (loaded.missing > 0) {
    // Enrolling in the rest would leave people unable to ever qualify.
    return NextResponse.json(
      { error: "A course this certification needs no longer exists. Fix the certification's courses first." },
      { status: 400 }
    );
  }
  if (loaded.unpublished.length > 0) {
    // Learners can't open a course that isn't published.
    return NextResponse.json(
      { error: `Not published yet: ${loaded.unpublished.join(", ")}. Publish ${loaded.unpublished.length === 1 ? "it" : "them"} first.` },
      { status: 400 }
    );
  }
  if (!courses.length) {
    return NextResponse.json({ error: "This certification has no course to enroll in" }, { status: 400 });
  }

  const ids = [...new Set(parsed.data.user_ids)];
  const { data: found, error: usersError } = await service
    .from("users")
    .select("id, first_name, last_name, email, auth_id, login_id, organization_id, manager_id")
    .in("id", ids);
  if (usersError) {
    console.error("Certification enroll: user lookup failed:", usersError.message);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }

  const scope = assignScope(auth.user);
  const inScope = (u: Person) =>
    scope.kind === "everyone" ||
    (scope.kind === "organization" ? u.organization_id === scope.organizationId : u.manager_id === auth.user.id);
  const people = ((found ?? []) as Person[]).filter(inScope);
  if (!people.length) {
    return NextResponse.json({ error: "None of those people are yours to enroll" }, { status: 403 });
  }

  const ctx = {
    cert: { id: cert.id as string, name: cert.name as string },
    courses,
    adminId: auth.user.id,
    dueDate: parsed.data.due_date ?? null,
    base: appBaseUrl(request.url),
  };
  // A few people at a time: one by one, 50 people on 3 courses can outlast the request.
  const results: PersonResult[] = [];
  for (let i = 0; i < people.length; i += AT_ONCE) {
    results.push(...(await Promise.all(people.slice(i, i + AT_ONCE).map((p) => enrollPerson(service, p, ctx)))));
  }

  const count = (r: CourseOutcome["result"]) =>
    results.reduce((n, p) => n + p.courses.filter((c) => c.result === r).length, 0);
  return NextResponse.json({
    certification: ctx.cert,
    results,
    enrolled: count("enrolled"),
    already: count("already"),
    blocked: count("blocked"),
    failed: count("error"),
    // Asked for, but not found or outside the admin's scope.
    skipped: ids.length - people.length,
  });
}
