import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { NextRequest, NextResponse } from "next/server";
import { checkAndAwardBadges } from "@/lib/gamification/awards";
import { awardForAction } from "@/lib/gamification/point-rules";
import { dispatchWebhook } from "@/lib/webhooks/dispatcher";
import { trackLearningEvent } from "@/lib/ai/track-event";
import { createEvaluationAssignments } from "@/lib/evaluations/create-assignments";
import { getVersionSnapshotStructure } from "@/lib/courses/versioning";
import { issueCourseCompletionCertificates } from "@/lib/certifications/issue";
import { unlockCertificationCourses } from "@/lib/certifications/unlock";
import { appBaseUrl } from "@/lib/users/set-password-link";

export async function PATCH(request: NextRequest) {
  const supabase = await createClient();

  const { data: authUser } = await supabase.auth.getUser();
  if (!authUser.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const service = createServiceClient();
  const { data: profile } = await service
    .from("users")
    .select("id")
    .eq("auth_id", authUser.user.id)
    .single();

  if (!profile) {
    return NextResponse.json({ error: "User profile not found" }, { status: 404 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const { enrollment_id, lesson_id, status, add_time_spent } = body;

  if (!enrollment_id) {
    return NextResponse.json({ error: "enrollment_id is required" }, { status: 400 });
  }

  // Verify the enrollment belongs to this user
  const { data: enrollment } = await service
    .from("enrollments")
    .select("id, user_id, course_id, status, time_spent, course_version_id")
    .eq("id", enrollment_id)
    .single();

  if (!enrollment || enrollment.user_id !== profile.id) {
    return NextResponse.json({ error: "Enrollment not found" }, { status: 404 });
  }

  // Update time_spent on enrollment if requested
  if (add_time_spent && add_time_spent > 0) {
    const newTimeSpent = (enrollment.time_spent ?? 0) + add_time_spent;
    await service
      .from("enrollments")
      .update({ time_spent: newTimeSpent })
      .eq("id", enrollment_id);
  }

  // Update lesson progress if lesson_id and status are provided
  if (lesson_id && status) {
    const progressData: Record<string, unknown> = {
      user_id: profile.id,
      enrollment_id,
      lesson_id,
      status,
    };

    if (status === "completed") {
      progressData.completed_at = new Date().toISOString();
    }

    // Upsert: insert or update lesson_progress
    const { error } = await service
      .from("lesson_progress")
      .upsert(progressData, {
        onConflict: "enrollment_id,lesson_id",
      });

    if (error) {
      // If upsert with onConflict fails, try a select-then-update approach
      const { data: existing } = await service
        .from("lesson_progress")
        .select("id, status")
        .eq("enrollment_id", enrollment_id)
        .eq("lesson_id", lesson_id)
        .single();

      if (existing) {
        // Don't downgrade completed -> in_progress
        if (existing.status === "completed" && status !== "completed") {
          return NextResponse.json({ ok: true, skipped: true });
        }
        const updateData: Record<string, unknown> = { status };
        if (status === "completed") {
          updateData.completed_at = new Date().toISOString();
        }
        const { error: updateError } = await service
          .from("lesson_progress")
          .update(updateData)
          .eq("id", existing.id);

        if (updateError) {
          console.error("Progress update error:", updateError.message);
          return NextResponse.json({ error: "An internal error occurred" }, { status: 500 });
        }
      } else {
        // Insert fresh
        const { error: insertError } = await service
          .from("lesson_progress")
          .insert(progressData);

        if (insertError) {
          console.error("Progress insert error:", insertError.message);
          return NextResponse.json({ error: "An internal error occurred" }, { status: 500 });
        }
      }
    }
  }

  // ---- Track learning events (fire-and-forget) ----
  if (lesson_id && status === "completed") {
    trackLearningEvent({
      userId: profile.id,
      eventType: "complete_lesson",
      courseId: enrollment.course_id,
      metadata: { lesson_id, enrollment_id },
    }).catch(() => {});
  }

  // ---- Gamification: award points and check badges ----
  let newBadges: unknown[] = [];
  let courseCompleted = false;

  if (lesson_id && status === "completed") {
    try {
      // Award points for completing a lesson, per the configured point rule.
      // Must use the service client: points_ledger / user_badges have RLS
      // enabled with SELECT-only policies (no INSERT policy), so awarding via
      // the request-scoped client is silently denied and the learner never
      // receives lesson/course completion points or badges.
      await awardForAction(service, profile.id, "lesson_completion", {
        referenceType: "lesson",
        referenceId: lesson_id,
      });

      // Check if the user has earned any new badges
      newBadges = await checkAndAwardBadges(service, profile.id);
    } catch {
      // Gamification errors should not block the progress update
    }

    // ---- Check if all lessons are now completed (course completion flow) ----
    if (enrollment && enrollment.status !== "completed") {
      // Total lessons for this course. When the enrollment is pinned to a
      // course version, count lessons from that version's snapshot so the
      // completion threshold matches exactly what the learner is being shown;
      // otherwise count the live lessons.
      let totalLessons: number | null = null;
      const versionSnapshot = enrollment.course_version_id
        ? await getVersionSnapshotStructure(service, enrollment.course_version_id)
        : null;

      if (versionSnapshot) {
        totalLessons = versionSnapshot.modules.reduce(
          (sum, m) => sum + (Array.isArray(m.lessons) ? m.lessons.length : 0),
          0
        );
      } else {
        const { data: modules } = await service
          .from("modules")
          .select("id")
          .eq("course_id", enrollment.course_id);

        const moduleIds = (modules || []).map((m: { id: string }) => m.id);
        if (moduleIds.length > 0) {
          const { count } = await service
            .from("lessons")
            .select("id", { count: "exact", head: true })
            .in("module_id", moduleIds);
          totalLessons = count ?? null;
        }
      }

      if (totalLessons && totalLessons > 0) {
        const { count: completedLessons } = await service
          .from("lesson_progress")
          .select("id", { count: "exact", head: true })
          .eq("enrollment_id", enrollment_id)
          .eq("status", "completed");

        // If all lessons are completed, mark enrollment as completed
        if (completedLessons && completedLessons >= totalLessons) {
          courseCompleted = true;

          await service
            .from("enrollments")
            .update({
              status: "completed",
              completed_at: new Date().toISOString(),
              certificate_issued: true,
            })
            .eq("id", enrollment_id);

          // Issue the course's completion certificate(s). Staff-awarded
          // credentials (e.g. Mosaic Certified) have no course link and are
          // never issued here — see src/lib/certifications/issue.ts.
          try {
            // Record which course version was completed for provenance. The
            // enrollment is the system of record; this stamps the same
            // reference onto the certificate so it can be traced to the exact
            // version the learner finished.
            const certMetadata = enrollment.course_version_id
              ? {
                  course_version_id: enrollment.course_version_id,
                  course_version_number: versionSnapshot?.versionNumber ?? null,
                }
              : {};
            await issueCourseCompletionCertificates(service, {
              userId: profile.id,
              courseId: enrollment.course_id,
              metadata: certMetadata,
            });
          } catch {
            // A certificate failure must not block completion
          }

          // Someone enrolled through Admin → Certifications → Enroll may have
          // a course held back until this one was finished: open it and email
          // them. Never throws.
          await unlockCertificationCourses(service, {
            userId: profile.id,
            base: appBaseUrl(request.url),
          });

          // Award bonus points for course completion, per the configured rule.
          // Service client required — see the RLS note on the lesson award above.
          try {
            await awardForAction(service, profile.id, "course_completion", {
              referenceType: "enrollment",
              referenceId: enrollment_id,
            });
            newBadges = await checkAndAwardBadges(service, profile.id);
          } catch {
            // Gamification errors should not block completion
          }

          // Track course completion event (fire-and-forget)
          trackLearningEvent({
            userId: profile.id,
            eventType: "complete_course",
            courseId: enrollment.course_id,
            metadata: { enrollment_id },
          }).catch(() => {});

          // Fire enrollment.completed webhook (non-blocking)
          dispatchWebhook("enrollment.completed", {
            enrollment_id,
            user_id: profile.id,
            course_id: enrollment.course_id,
          }).catch(() => {});

          // Create evaluation survey assignments for this course (non-blocking)
          createEvaluationAssignments({
            userId: profile.id,
            courseId: enrollment.course_id,
            enrollmentId: enrollment_id,
          }).catch(() => {});
        }
      }
    }

    return NextResponse.json({ ok: true, newBadges, courseCompleted });
  }

  return NextResponse.json({ ok: true });
}

// Support sendBeacon (which sends POST)
export async function POST(request: NextRequest) {
  return PATCH(request);
}
