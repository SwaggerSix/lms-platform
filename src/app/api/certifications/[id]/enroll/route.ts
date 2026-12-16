import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorize } from "@/lib/auth/authorize";
import { createServiceClient } from "@/lib/supabase/service";
import { rateLimit } from "@/lib/rate-limit";
import { assignScope } from "@/lib/enrollments/assign-scope";
import {
  certificationCourseIds,
  enrollInCertificationCourses,
  type CertCourse,
  type CourseOutcome,
} from "@/lib/certifications/enroll";

/**
 * Admin → Certifications → Enroll: put people on the course(s) a
 * certification needs, in one step.
 *
 * - GET: the courses that would be assigned.
 * - POST { user_ids, due_date? }: enrol each person in each course. People
 *   outside the admin's scope are skipped (super admin: anyone; an org admin:
 *   their organization; an admin without one: their direct reports).
 */

const MAX_PEOPLE = 50;

const EnrollSchema = z.object({
  user_ids: z.array(z.string().uuid()).min(1, "Pick at least one person").max(MAX_PEOPLE, `Enroll at most ${MAX_PEOPLE} people at a time`),
  due_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date (YYYY-MM-DD)")
    .nullable()
    .optional(),
});

type Service = ReturnType<typeof createServiceClient>;

async function loadCertification(service: Service, id: string) {
  if (!z.string().uuid().safeParse(id).success) {
    return { res: NextResponse.json({ error: "Certification not found" }, { status: 404 }) } as const;
  }
  const { data: cert } = await service
    .from("certifications")
    .select("id, name, status, course_id, award_requires_course_id, award_requires_course_ids")
    .eq("id", id)
    .maybeSingle();
  if (!cert) return { res: NextResponse.json({ error: "Certification not found" }, { status: 404 }) } as const;

  const ids = certificationCourseIds(cert);
  let courses: CertCourse[] = [];
  if (ids.length) {
    const { data, error } = await service
      .from("courses")
      .select("id, title, available_from, available_until")
      .in("id", ids);
    if (error) {
      console.error("Certification enroll: course lookup failed:", error.message);
      return { res: NextResponse.json({ error: "Internal server error" }, { status: 500 }) } as const;
    }
    // Keep the certification's own order (e.g. MOS-100 before MOS-230).
    const byId = new Map(((data ?? []) as CertCourse[]).map((c) => [c.id, c]));
    courses = ids.map((cid) => byId.get(cid)).filter((c): c is CertCourse => !!c);
  }
  return { cert, courses } as const;
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authorize("admin");
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const { id } = await params;
  const loaded = await loadCertification(createServiceClient(), id);
  if (loaded.res) return loaded.res;
  return NextResponse.json({
    certification: { id: loaded.cert.id, name: loaded.cert.name },
    courses: loaded.courses.map((c) => ({ id: c.id, title: c.title })),
  });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authorize("admin");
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
  const loaded = await loadCertification(service, id);
  if (loaded.res) return loaded.res;
  const { cert, courses } = loaded;
  if (cert.status !== "active") {
    return NextResponse.json({ error: "This certification is retired" }, { status: 400 });
  }
  if (!courses.length) {
    return NextResponse.json({ error: "This certification has no course to enroll in" }, { status: 400 });
  }

  const ids = [...new Set(parsed.data.user_ids)];
  const { data: found, error: usersError } = await service
    .from("users")
    .select("id, first_name, last_name, email, organization_id, manager_id")
    .in("id", ids);
  if (usersError) {
    console.error("Certification enroll: user lookup failed:", usersError.message);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }

  const scope = assignScope(auth.user);
  const inScope = (u: { organization_id: string | null; manager_id: string | null }) =>
    scope.kind === "everyone" ||
    (scope.kind === "organization" ? u.organization_id === scope.organizationId : u.manager_id === auth.user.id);

  type Found = {
    id: string;
    first_name: string | null;
    last_name: string | null;
    email: string | null;
    organization_id: string | null;
    manager_id: string | null;
  };
  const people = ((found ?? []) as Found[]).filter(inScope);
  if (!people.length) {
    return NextResponse.json({ error: "None of those people are yours to enroll" }, { status: 403 });
  }

  const results: { userId: string; name: string; courses: CourseOutcome[] }[] = [];
  for (const person of people) {
    const outcomes = await enrollInCertificationCourses(service, {
      userId: person.id,
      courses,
      assignedBy: auth.user.id,
      dueDate: parsed.data.due_date ?? null,
    });
    results.push({
      userId: person.id,
      name: `${person.first_name ?? ""} ${person.last_name ?? ""}`.trim() || person.email || "Unknown",
      courses: outcomes,
    });
  }

  const count = (r: CourseOutcome["result"]) =>
    results.reduce((n, p) => n + p.courses.filter((c) => c.result === r).length, 0);
  return NextResponse.json({
    certification: { id: cert.id, name: cert.name },
    results,
    enrolled: count("enrolled"),
    already: count("already"),
    blocked: count("blocked"),
    failed: count("error"),
    // Asked for, but not found or outside the admin's scope.
    skipped: ids.length - people.length,
  });
}
