import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorize } from "@/lib/auth/authorize";
import { createServiceClient } from "@/lib/supabase/service";
import { rateLimit } from "@/lib/rate-limit";
import { reopenExam } from "@/lib/certifications/exam-fail";
import { requiredCourseIds } from "@/lib/certifications/requirements";

const Schema = z.object({
  certification_id: z.string().uuid(),
  user_id: z.string().uuid(),
  course_id: z.string().uuid(),
  note: z.string().max(2000).optional(),
});

/**
 * POST: open one more final exam attempt for a learner who has used them all
 * in a course this certification needs. Admins in scope; the learner is
 * emailed. Nothing is checked beyond that: when they're ready is your call.
 */
export async function POST(request: NextRequest) {
  const auth = await authorize("admin");
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const rl = await rateLimit(`exam-reopen-${auth.user.id}`, 30, 60000);
  if (!rl.success) return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  const parsed = Schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const { certification_id, user_id, course_id, note } = parsed.data;
  const service = createServiceClient();

  const [{ data: cert }, { data: learner }] = await Promise.all([
    service
      .from("certifications")
      .select("id, course_id, award_requires_course_id, award_requires_course_ids")
      .eq("id", certification_id)
      .maybeSingle(),
    service.from("users").select("organization_id").eq("id", user_id).maybeSingle(),
  ]);
  const inScope =
    !!learner &&
    (auth.user.role === "super_admin" || (!!auth.user.organization_id && learner.organization_id === auth.user.organization_id));
  if (!cert || cert.course_id || !requiredCourseIds(cert).includes(course_id) || !inScope) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const r = await reopenExam(service, { learnerId: user_id, courseId: course_id, reopenedBy: auth.user.id, note });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json({ ok: true, attempt: r.attempt });
}
