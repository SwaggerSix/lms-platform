/**
 * Opening the next course of a certification.
 *
 * Admin → Certifications → Enroll holds back a course whose prerequisite the
 * learner hasn't met, and records that they are waiting
 * (certification_enrollment_requests). When they finish a course, this
 * enrolls them in whatever they now qualify for and emails them.
 */
import type { createServiceClient } from "@/lib/supabase/service";
import { enrollInCertificationCourses, loadCertificationCourses, type CourseOutcome } from "./enroll";
import { emailCertificationCourses } from "./enroll-notify";

type Service = ReturnType<typeof createServiceClient>;

const titlesOf = (outcomes: CourseOutcome[], pick: (c: CourseOutcome) => boolean) =>
  outcomes.filter(pick).map((c) => c.title);

export const newlyEnrolled = (outcomes: CourseOutcome[]) => titlesOf(outcomes, (c) => c.result === "enrolled");
export const stillWaiting = (outcomes: CourseOutcome[]) =>
  titlesOf(outcomes, (c) => c.result === "blocked" && !!c.waiting);

/** Records (or clears) that a learner is waiting on a prerequisite for this certification. */
export async function recordWaiting(
  service: Service,
  opts: { certificationId: string; userId: string; assignedBy: string; dueDate: string | null; waiting: boolean }
) {
  const { error } = await service.from("certification_enrollment_requests").upsert(
    {
      certification_id: opts.certificationId,
      user_id: opts.userId,
      assigned_by: opts.assignedBy,
      due_date: opts.dueDate,
      fulfilled_at: opts.waiting ? null : new Date().toISOString(),
    },
    { onConflict: "certification_id,user_id" }
  );
  if (error) console.error("Certification enroll: could not record waiting:", error.message);
}

/**
 * Call when a learner finishes a course. Returns how many courses were
 * opened. Never throws: completing a course must not fail on this.
 */
export async function unlockCertificationCourses(
  service: Service,
  opts: { userId: string; base: string }
): Promise<number> {
  try {
    const { data: requests, error } = await service
      .from("certification_enrollment_requests")
      .select("id, certification_id, assigned_by, due_date")
      .eq("user_id", opts.userId)
      .is("fulfilled_at", null)
      .limit(20);
    if (error || !requests || requests.length === 0) return 0;

    let opened = 0;
    for (const req of requests as { id: string; certification_id: string; assigned_by: string | null; due_date: string | null }[]) {
      const { data: cert } = await service
        .from("certifications")
        .select("id, name, status, course_id, award_requires_course_id, award_requires_course_ids")
        .eq("id", req.certification_id)
        .maybeSingle();
      if (!cert || cert.status !== "active") continue;
      const loaded = await loadCertificationCourses(service, cert);
      if (!loaded || !loaded.courses.length) continue;
      // A course was unpublished since they were enrolled. Leave the request
      // open: a later completion tries again once it is published.
      if (loaded.unpublished.length) continue;

      const outcomes = await enrollInCertificationCourses(service, {
        userId: opts.userId,
        courses: loaded.courses,
        // The admin who enrolled them; if that account is gone, the learner.
        assignedBy: req.assigned_by ?? opts.userId,
        dueDate: req.due_date,
      });
      const enrolled = newlyEnrolled(outcomes);
      const waiting = stillWaiting(outcomes);
      // Leave the request open if a lookup failed, so the next completion retries.
      if (!waiting.length && !outcomes.some((c) => c.result === "error")) {
        await service
          .from("certification_enrollment_requests")
          .update({ fulfilled_at: new Date().toISOString() })
          .eq("id", req.id);
      }
      if (!enrolled.length) continue;
      opened += enrolled.length;

      const { data: user } = await service
        .from("users")
        .select("email, first_name, auth_id, login_id")
        .eq("id", opts.userId)
        .maybeSingle();
      if (user) {
        await emailCertificationCourses(service, {
          kind: "unlocked",
          user,
          certificationName: cert.name,
          enrolled,
          waiting,
          base: opts.base,
        });
      }
    }
    return opened;
  } catch (e) {
    console.error("Certification unlock failed:", (e as Error).message);
    return 0;
  }
}
