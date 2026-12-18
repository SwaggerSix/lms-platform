/**
 * Enrolling a learner in the course(s) a certification needs.
 *
 * A certification isn't assigned directly: the learner is enrolled in its
 * course(s) and the certificate follows (see requirements.ts). This does that
 * in one step for Admin → Certifications → Enroll.
 *
 * It keeps the rules of assigning a single course (POST /api/enrollments):
 * a course outside its availability window, or with a prerequisite the
 * learner hasn't met, is not enrolled; the caller is told which and why.
 * Nobody is enrolled while a course isn't published: the callers check
 * `unpublished` from loadCertificationCourses first.
 * A course held back by a prerequisite is marked `waiting`: it is enrolled
 * later, when the learner finishes the earlier course (unlock.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { requiredCourseIds, type CourseRequirement } from "./requirements";
import { getCurrentCourseVersionId } from "@/lib/courses/versioning";
import { provisionCourseMaterials } from "@/lib/services/course-materials";
import { awardForAction } from "@/lib/gamification/point-rules";
import { trackLearningEvent } from "@/lib/ai/track-event";
import { dispatchWebhook } from "@/lib/webhooks/dispatcher";
import { logAudit } from "@/lib/audit";

/** The courses to enrol in: what the award needs, or the course a completion certificate is for. */
export function certificationCourseIds(cert: CourseRequirement & { course_id?: string | null }): string[] {
  const ids = requiredCourseIds(cert);
  if (ids.length) return ids;
  return cert.course_id ? [cert.course_id] : [];
}

export interface CertCourse {
  id: string;
  title: string;
  /** draft, published or archived. Learners can only open a published course. */
  status?: string | null;
  /** "assigned": sold in the store, or assigned by a platform administrator. */
  enrollment_type?: string | null;
  available_from: string | null;
  available_until: string | null;
}

export type CourseOutcome =
  | { courseId: string; title: string; result: "enrolled"; enrollmentId: string }
  | { courseId: string; title: string; result: "already" }
  | { courseId: string; title: string; result: "blocked"; reason: string; waiting?: boolean }
  | { courseId: string; title: string; result: "error" };

interface Prerequisite {
  course_id: string;
  prerequisite_course_id: string;
  requirement_type: string;
  min_score: number | null;
  prerequisite_course: { title: string | null } | { title: string | null }[] | null;
}

function unavailable(course: CertCourse, now: number): string | null {
  if (course.available_from && now < new Date(course.available_from).getTime()) return "Not available yet";
  if (course.available_until && now > new Date(course.available_until).getTime()) return "No longer available";
  return null;
}

function prereqTitle(p: Prerequisite): string {
  const c = Array.isArray(p.prerequisite_course) ? p.prerequisite_course[0] : p.prerequisite_course;
  return c?.title || "another course";
}

/** Why `p` isn't met by the learner's enrollment in the prerequisite course, or null if it is. */
function unmet(p: Prerequisite, held: { status: string; score: number | null } | undefined): string | null {
  const title = prereqTitle(p);
  if (p.requirement_type === "enrollment") {
    return !held || held.status === "dropped" ? `Needs to be enrolled in ${title} first` : null;
  }
  if (p.requirement_type === "min_score") {
    const need = p.min_score ?? 0;
    return !held || held.status !== "completed" || (held.score ?? 0) < need
      ? `Needs to finish ${title} with at least ${need}% first`
      : null;
  }
  return !held || held.status !== "completed" ? `Needs to finish ${title} first` : null;
}

/**
 * Enrols one learner in each of `courses`, in order. Courses they already
 * have are left alone. Returns what happened per course.
 */
export async function enrollInCertificationCourses(
  service: SupabaseClient,
  opts: { userId: string; courses: CertCourse[]; assignedBy: string; dueDate: string | null }
): Promise<CourseOutcome[]> {
  const { userId, courses, assignedBy, dueDate } = opts;
  const courseIds = courses.map((c) => c.id);
  if (!courseIds.length) return [];

  const failAll = () => courses.map((c) => ({ courseId: c.id, title: c.title, result: "error" as const }));

  // If this can't be read, enroll no one: treating it as "no prerequisites"
  // would let people past ones they haven't met.
  const { data: prereqRows, error: prereqError } = await service
    .from("course_prerequisites")
    .select("course_id, prerequisite_course_id, requirement_type, min_score, prerequisite_course:courses!course_prerequisites_prerequisite_course_id_fkey(title)")
    .in("course_id", courseIds);
  if (prereqError) {
    console.error("Certification enroll: prerequisite lookup failed:", prereqError.message);
    return failAll();
  }
  const prereqs = (prereqRows ?? []) as Prerequisite[];

  const lookup = [...new Set([...courseIds, ...prereqs.map((p) => p.prerequisite_course_id)])];
  const { data: heldRows, error: heldError } = await service
    .from("enrollments")
    .select("course_id, status, score")
    .eq("user_id", userId)
    .in("course_id", lookup);
  if (heldError) {
    console.error("Certification enroll: enrollment lookup failed:", heldError.message);
    return failAll();
  }
  const held = new Map<string, { status: string; score: number | null }>();
  for (const r of (heldRows ?? []) as { course_id: string; status: string; score: number | null }[]) {
    held.set(r.course_id, { status: r.status, score: r.score });
  }

  const now = Date.now();
  const out: CourseOutcome[] = [];
  for (const course of courses) {
    const base = { courseId: course.id, title: course.title };
    const mine = held.get(course.id);
    if (mine) {
      // An enrollment that failed or expired is not one they can use; saying
      // "already enrolled" would hide that they are locked out.
      if (mine.status === "failed" || mine.status === "expired") {
        out.push({
          ...base,
          result: "blocked",
          reason:
            mine.status === "expired"
              ? "Their earlier enrollment in this course expired"
              : "Their earlier attempt at this course was failed",
        });
      } else {
        out.push({ ...base, result: "already" });
      }
      continue;
    }
    const closed = unavailable(course, now);
    if (closed) {
      out.push({ ...base, result: "blocked", reason: closed });
      continue;
    }
    const needs = prereqs
      .filter((p) => p.course_id === course.id)
      .map((p) => unmet(p, held.get(p.prerequisite_course_id)))
      .find(Boolean);
    if (needs) {
      out.push({ ...base, result: "blocked", reason: needs, waiting: true });
      continue;
    }

    // Pin to the course's current published version, as a single assignment does.
    const versionId = await getCurrentCourseVersionId(service, course.id);
    const { data: row, error } = await service
      .from("enrollments")
      .insert({
        user_id: userId,
        course_id: course.id,
        due_date: dueDate,
        assigned_by: assignedBy,
        ...(versionId ? { course_version_id: versionId } : {}),
      })
      .select("id")
      .single();
    if (error) {
      // Enrolled by someone else in the meantime.
      if (error.code === "23505") {
        out.push({ ...base, result: "already" });
        continue;
      }
      console.error("Certification enroll: insert failed:", error.message);
      out.push({ ...base, result: "error" });
      continue;
    }
    // A later course in this list may need enrollment in this one.
    held.set(course.id, { status: "enrolled", score: null });
    out.push({ ...base, result: "enrolled", enrollmentId: row.id as string });

    // Same follow-ups as a single assignment; none of them undo the enrollment.
    try {
      await provisionCourseMaterials(service, userId, course.id);
      await awardForAction(service, userId, "enrollment", { referenceType: "course", referenceId: course.id });
    } catch (e) {
      console.error("Certification enroll: follow-up failed:", (e as Error).message);
    }
    trackLearningEvent({
      userId,
      eventType: "enroll",
      courseId: course.id,
      metadata: { assigned_by: assignedBy },
    }).catch(() => {});
    dispatchWebhook("enrollment.created", {
      enrollment_id: row.id,
      user_id: userId,
      course_id: course.id,
    }).catch(() => {});
    logAudit({
      userId: assignedBy,
      action: "created",
      entityType: "enrollment",
      entityId: row.id,
      newValues: { user_id: userId, course_id: course.id },
    });
  }
  return out;
}

/**
 * The courses of a certification, in its own order (e.g. MOS-100 before
 * MOS-230). `missing` counts required courses that no longer exist;
 * `unpublished` names those that exist but are a draft or archived; `sold`
 * names those sold in the store (enrollment_type "assigned"), which only a
 * super admin may give away.
 */
export async function loadCertificationCourses(
  service: SupabaseClient,
  cert: CourseRequirement & { course_id?: string | null }
): Promise<{ courses: CertCourse[]; missing: number; unpublished: string[]; sold: string[] } | null> {
  const ids = certificationCourseIds(cert);
  if (!ids.length) return { courses: [], missing: 0, unpublished: [], sold: [] };
  const { data, error } = await service
    .from("courses")
    .select("id, title, status, enrollment_type, available_from, available_until")
    .in("id", ids);
  if (error) {
    console.error("Certification enroll: course lookup failed:", error.message);
    return null;
  }
  const byId = new Map(((data ?? []) as CertCourse[]).map((c) => [c.id, c]));
  const courses = ids.map((cid) => byId.get(cid)).filter((c): c is CertCourse => !!c);
  return {
    courses,
    missing: ids.length - courses.length,
    unpublished: courses.filter((c) => c.status !== "published").map((c) => c.title),
    sold: courses.filter((c) => c.enrollment_type === "assigned").map((c) => c.title),
  };
}
