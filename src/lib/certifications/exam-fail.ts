/**
 * A learner has failed a certification course's final exam and can't retake it.
 *
 * The Mosaic courses' final exam runs inside the SCORM package: two attempts,
 * and after the second fail the course tells the learner their instructor
 * will open a final attempt. Until now nobody was told, so the learner waited.
 * The package reports this as lesson status "failed" (mosaic-player
 * `gradeExam`: only once the last allowed attempt fails).
 *
 * - notifyExamFailed: emails (and leaves an in-app notice for) the staff who
 *   look after a certification that needs the course (`notify_user_ids`, the
 *   same people told when work is handed in). Called by /api/scorm/runtime the
 *   moment the status becomes "failed". Best effort.
 * - failedExams: who is still in that state, for the weekly digest
 *   (digest.ts), so one missed email isn't the end of it.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail } from "@/lib/email/sender";
import { customTemplate } from "@/lib/email/templates";
import { courseShortName } from "./capstone-service";
import { requiredCourseIds } from "./requirements";

const appUrl = () => (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/$/, "");

export interface ExamOutcome {
  /** Attempts used, when the package records them (the Mosaic player does). */
  attempts: number | null;
  /** Last score, 0–100. */
  score: number | null;
}

/** Attempts and score from the Mosaic player's saved state (`e: {n, sc}`); nulls for any other package. */
export function examOutcome(suspendData: string | null | undefined, fallbackScore?: number | null): ExamOutcome {
  let attempts: number | null = null;
  let score: number | null = null;
  try {
    const e = suspendData ? (JSON.parse(suspendData) as { e?: { n?: unknown; sc?: unknown } })?.e : null;
    if (e && typeof e.n === "number" && Number.isFinite(e.n) && e.n > 0) attempts = e.n;
    if (e && typeof e.sc === "number" && Number.isFinite(e.sc)) score = e.sc;
  } catch {
    /* not this player's state */
  }
  if (score === null && typeof fallbackScore === "number" && Number.isFinite(fallbackScore)) score = fallbackScore;
  return { attempts, score: score === null ? null : Math.round(score) };
}

/** "used both final exam attempts (74% on the last one)" / "did not pass the final exam". */
export function outcomeText(o: ExamOutcome): string {
  const score = o.score === null ? "" : ` (${o.score}%${o.attempts && o.attempts > 1 ? " on the last one" : ""})`;
  if (!o.attempts) return `did not pass the final exam${score}`;
  const used = o.attempts === 1 ? "their only final exam attempt" : o.attempts === 2 ? "both final exam attempts" : `all ${o.attempts} final exam attempts`;
  return `used ${used} without passing${score}`;
}

interface CertRow {
  id: string;
  name: string;
  award_requires_course_id: string | null;
  award_requires_course_ids?: string[] | null;
  notify_user_ids: string[] | null;
}

/** Active staff-awarded certifications that need this course. */
async function certsNeeding(service: SupabaseClient, courseId: string): Promise<CertRow[]> {
  const { data, error } = await service
    .from("certifications")
    .select("id, name, award_requires_course_id, award_requires_course_ids, notify_user_ids")
    .eq("status", "active")
    .not("capstone_key", "is", null)
    .limit(50);
  if (error) throw new Error(error.message);
  return ((data ?? []) as CertRow[]).filter((c) => requiredCourseIds(c).includes(courseId));
}

/**
 * Tell the staff who look after the certification(s) this course leads to.
 * Returns how many people were emailed (0 when the course leads to no
 * certification, or nobody has asked to be told).
 */
export async function notifyExamFailed(
  service: SupabaseClient,
  args: { learnerId: string; courseId: string; suspendData?: string | null; score?: number | null }
): Promise<{ notified: number }> {
  const certs = await certsNeeding(service, args.courseId);
  const staffIds = [...new Set(certs.flatMap((c) => c.notify_user_ids ?? []))].filter((id) => id !== args.learnerId);
  if (!staffIds.length) return { notified: 0 };

  const [{ data: staff }, { data: learner }, { data: course }] = await Promise.all([
    service.from("users").select("id, email").in("id", staffIds),
    service.from("users").select("first_name, last_name, email").eq("id", args.learnerId).maybeSingle(),
    service.from("courses").select("title").eq("id", args.courseId).maybeSingle(),
  ]);
  const people = ((staff ?? []) as { id: string; email: string | null }[]).filter((s) => s.email);
  if (!people.length) return { notified: 0 };

  const who = `${learner?.first_name ?? ""} ${learner?.last_name ?? ""}`.trim() || learner?.email || "A learner";
  const courseName = courseShortName(course?.title) ?? "a certification course";
  const what = outcomeText(examOutcome(args.suspendData, args.score));
  const certNames = [...new Set(certs.filter((c) => (c.notify_user_ids ?? []).length).map((c) => c.name))];
  const title = `${courseName}: ${who} has no final exam attempts left`;
  const summary = `${who} ${what} for ${courseName}.`;

  const tpl = customTemplate({
    subject: title,
    bodyText:
      `${summary} They can't take it again until someone opens another attempt for them, and the course tells them their instructor will be in touch.` +
      (certNames.length ? `\n\nThis holds up: ${certNames.join(", ")}.` : "") +
      (learner?.email ? `\n\nYou can reach them at ${learner.email}.` : ""),
    ctaText: "Open the Award screen",
    ctaUrl: `${appUrl()}/admin/certifications`,
  });
  await sendEmail({ to: people.map((p) => p.email!), subject: tpl.subject, html: tpl.html, text: tpl.text });

  // The bell too, in case the email is missed. Never fails the email.
  const { error } = await service.from("notifications").insert(
    people.map((p) => ({
      user_id: p.id,
      type: "certification",
      channel: "in_app",
      title,
      body: summary,
      link: "/admin/certifications",
      is_read: false,
    }))
  );
  if (error) console.error("[exam failed] in-app notice:", error.message);
  return { notified: people.length };
}

export interface FailedExam {
  userId: string;
  courseId: string;
  outcome: ExamOutcome;
  /** When it was failed (or, for one failed before this was recorded, last saved). */
  since: string | null;
}

/** Learners whose final exam in one of these courses is failed with no attempt left, right now. */
export async function failedExams(service: SupabaseClient, courseIds: string[]): Promise<FailedExam[]> {
  if (!courseIds.length) return [];
  const { data: mods, error: me } = await service.from("modules").select("id, course_id").in("course_id", courseIds).limit(2000);
  if (me) throw new Error(me.message);
  const courseOfModule = new Map(((mods ?? []) as { id: string; course_id: string }[]).map((m) => [m.id, m.course_id]));
  if (!courseOfModule.size) return [];
  const { data: lessons, error: le } = await service
    .from("lessons")
    .select("id, module_id")
    .in("module_id", [...courseOfModule.keys()])
    .eq("content_type", "scorm")
    .limit(2000);
  if (le) throw new Error(le.message);
  const courseOfLesson = new Map(
    ((lessons ?? []) as { id: string; module_id: string }[]).map((l) => [l.id, courseOfModule.get(l.module_id)!])
  );
  if (!courseOfLesson.size) return [];
  const { data: rows, error } = await service
    .from("lesson_progress")
    .select(
      "user_id, lesson_id, score, failed_at:bookmark_data->>examFailedAt, updated_at:bookmark_data->scorm->>updatedAt, suspend_data:bookmark_data->scorm->>suspendData"
    )
    .in("lesson_id", [...courseOfLesson.keys()])
    .or("bookmark_data->scorm->>lessonStatus.eq.failed,bookmark_data->scorm->>successStatus.eq.failed")
    .limit(2000);
  if (error) throw new Error(error.message);
  type Row = { user_id: string; lesson_id: string; score: number | string | null; failed_at: string | null; updated_at: string | null; suspend_data: string | null };
  return ((rows ?? []) as Row[]).map((r) => ({
    userId: r.user_id,
    courseId: courseOfLesson.get(r.lesson_id)!,
    outcome: examOutcome(r.suspend_data, r.score == null ? null : Number(r.score)),
    since: r.failed_at ?? r.updated_at ?? null,
  }));
}
