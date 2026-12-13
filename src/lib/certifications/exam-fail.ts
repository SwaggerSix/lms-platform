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
 *   (digest.ts) and the Award screen, so one missed email isn't the end of it.
 * - reopenExam: the Award screen's "Open another attempt". Gives the learner
 *   one more try and emails them. Nothing is enforced (no wait, no refresher):
 *   when a learner is ready is the assessor's call. Who reopened it and when
 *   is kept on the learner's progress row (`bookmark_data.examReopen`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail } from "@/lib/email/sender";
import { customTemplate } from "@/lib/email/templates";
import { courseShortName } from "./capstone-service";
import { requiredCourseIds } from "./requirements";
import { isScormFailed, sanitizeRuntimeState } from "@/lib/scorm/package";

const appUrl = () => (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/$/, "");

export interface ExamOutcome {
  /** Attempts used, when the package records them (the Mosaic player does). */
  attempts: number | null;
  /** Last score, 0–100. */
  score: number | null;
}

/**
 * The Mosaic player's exam record inside its saved state: `e.n` attempts
 * counted against the course's limit, `e.a` extra attempts staff have opened
 * (reopenExam: each one takes 1 off `n` and adds 1 to `a`, so `n + a` is how
 * many the learner has really taken), `e.sc` last score, `x` an exam under way.
 * Null for any other package.
 */
function mosaicExam(suspendData: string | null | undefined) {
  try {
    const o = suspendData ? (JSON.parse(suspendData) as { e?: Record<string, unknown>; x?: unknown }) : null;
    const e = o?.e;
    if (!o || !e || typeof e !== "object" || typeof e.n !== "number" || !Number.isFinite(e.n)) return null;
    const extra = typeof e.a === "number" && Number.isFinite(e.a) && e.a > 0 ? e.a : 0;
    return { state: o as Record<string, unknown>, e, n: e.n, extra, running: o.x != null };
  } catch {
    return null; // not this player's state
  }
}

/** Extra attempts staff have opened, per the saved state (0 for any other package). */
export function extraAttempts(suspendData: string | null | undefined): number {
  return mosaicExam(suspendData)?.extra ?? 0;
}

/** Attempts and score from the Mosaic player's saved state; nulls for any other package. */
export function examOutcome(suspendData: string | null | undefined, fallbackScore?: number | null): ExamOutcome {
  let attempts: number | null = null;
  let score: number | null = null;
  const m = mosaicExam(suspendData);
  if (m) {
    if (m.n + m.extra > 0) attempts = m.n + m.extra;
    if (typeof m.e.sc === "number" && Number.isFinite(m.e.sc)) score = m.e.sc;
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
      `${summary} They can't take it again until you open another attempt for them: Award screen, "Out of exam attempts". The course tells them their assessor will be in touch.` +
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

/** The SCORM lessons of these courses: lesson id → course id. */
async function scormLessons(service: SupabaseClient, courseIds: string[]): Promise<Map<string, string>> {
  const { data: mods, error: me } = await service.from("modules").select("id, course_id").in("course_id", courseIds).limit(2000);
  if (me) throw new Error(me.message);
  const courseOfModule = new Map(((mods ?? []) as { id: string; course_id: string }[]).map((m) => [m.id, m.course_id]));
  if (!courseOfModule.size) return new Map();
  const { data: lessons, error: le } = await service
    .from("lessons")
    .select("id, module_id")
    .in("module_id", [...courseOfModule.keys()])
    .eq("content_type", "scorm")
    .limit(2000);
  if (le) throw new Error(le.message);
  return new Map(((lessons ?? []) as { id: string; module_id: string }[]).map((l) => [l.id, courseOfModule.get(l.module_id)!]));
}

/** Learners whose final exam in one of these courses is failed with no attempt left, right now. */
export async function failedExams(service: SupabaseClient, courseIds: string[]): Promise<FailedExam[]> {
  if (!courseIds.length) return [];
  const courseOfLesson = await scormLessons(service, courseIds);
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

type Fail = { ok: false; status: number; error: string };
const fail = (status: number, error: string): Fail => ({ ok: false, status, error });

/**
 * Open one more final exam attempt for a learner who has none left.
 *
 * Works on the Mosaic player's saved state: one attempt comes off the count
 * the course checks against its limit, and one is added to the extra attempts
 * opened, so the course shows "attempt 3 of 3" and the record still says how
 * many were really taken. A course tab the learner left open still holds the
 * old state; /api/scorm/runtime refuses its saves (fewer extra attempts than
 * the record), so it can't undo this.
 */
export async function reopenExam(
  service: SupabaseClient,
  args: { learnerId: string; courseId: string; reopenedBy: string; note?: string; now?: Date }
): Promise<{ ok: true; attempt: number } | Fail> {
  const lessons = await scormLessons(service, [args.courseId]);
  if (!lessons.size) return fail(404, "Not found");
  const { data: rows, error } = await service
    .from("lesson_progress")
    .select("id, bookmark_data")
    .eq("user_id", args.learnerId)
    .in("lesson_id", [...lessons.keys()])
    .limit(50);
  if (error) {
    console.error("Exam reopen error:", error.message);
    return fail(500, "Internal server error");
  }
  type Row = { id: string; bookmark_data: Record<string, unknown> | null };
  const row = ((rows ?? []) as Row[]).find((r) => isScormFailed(sanitizeRuntimeState((r.bookmark_data as { scorm?: unknown } | null)?.scorm ?? null)));
  if (!row) return fail(409, "This learner isn't out of exam attempts.");
  const bookmark = row.bookmark_data as Record<string, unknown>;
  const scorm = bookmark.scorm as Record<string, unknown>;
  const m = mosaicExam(typeof scorm.suspendData === "string" ? scorm.suspendData : null);
  if (!m || m.n < 1 || m.running) return fail(409, "This course's exam can't be reopened from here.");

  const now = (args.now ?? new Date()).toISOString();
  const suspendData = JSON.stringify({ ...m.state, e: { ...m.e, n: m.n - 1, a: m.extra + 1 } });
  const next: Record<string, unknown> = {
    ...bookmark,
    scorm: {
      ...scorm,
      suspendData,
      lessonStatus: scorm.lessonStatus === "failed" ? "incomplete" : scorm.lessonStatus,
      successStatus: scorm.successStatus === "failed" ? "unknown" : scorm.successStatus,
      updatedAt: now,
    },
    examReopen: { at: now, by: args.reopenedBy },
  };
  delete next.examFailedAt;

  // Only if the learner's progress hasn't been saved again since we read it.
  let q = service.from("lesson_progress").update({ bookmark_data: next }).eq("id", row.id);
  q = typeof scorm.updatedAt === "string" ? q.eq("bookmark_data->scorm->>updatedAt", scorm.updatedAt) : q;
  const { data: upd, error: ue } = await q.select("id");
  if (ue) {
    console.error("Exam reopen error:", ue.message);
    return fail(500, "Internal server error");
  }
  if (!upd || upd.length === 0) return fail(409, "This learner's progress changed just now. Try again.");

  const attempt = m.n + m.extra + 1;
  await notifyExamReopened(service, { ...args, attempt }).catch((e) =>
    console.error("[exam reopened] email:", (e as Error).message)
  );
  return { ok: true, attempt };
}

async function notifyExamReopened(
  service: SupabaseClient,
  args: { learnerId: string; courseId: string; note?: string; attempt: number }
) {
  const [{ data: u }, { data: course }] = await Promise.all([
    service.from("users").select("email, first_name").eq("id", args.learnerId).maybeSingle(),
    service.from("courses").select("title").eq("id", args.courseId).maybeSingle(),
  ]);
  if (!u?.email) return;
  const courseName = courseShortName(course?.title) ?? "your course";
  const tpl = customTemplate({
    subject: `${courseName}: another final exam attempt is open`,
    bodyText:
      `Hi ${u.first_name || "there"},\n\n` +
      `Another attempt at the ${courseName} final exam is open for you. Take it when you're ready: open the course and go to Final exam.` +
      `\n\nIf the course is already open in a browser tab, close that tab and open the course again first.` +
      (args.note?.trim() ? `\n\nA note from your assessor:\n${args.note.trim()}` : ""),
    ctaText: "Open the course",
    ctaUrl: `${appUrl()}/learn/player/${args.courseId}`,
  });
  await sendEmail({ to: u.email, subject: tpl.subject, html: tpl.html, text: tpl.text });
}
