import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth/authorize";
import { authorizePermission } from "@/lib/auth/authorize-permission";
import { createServiceClient } from "@/lib/supabase/service";
import { logAudit } from "@/lib/audit";
import { snapshotCourseVersion, moveInProgressEnrollments } from "@/lib/courses/versioning";

type Ctx = { params: Promise<{ slug: string }> };

async function resolveCourse(
  service: ReturnType<typeof createServiceClient>,
  slug: string
) {
  const { data } = await service
    .from("courses")
    .select("id, created_by, status")
    .eq("slug", slug)
    .maybeSingle();
  return data as { id: string; created_by: string | null; status: string } | null;
}

function summarize(row: any) {
  const modules = Array.isArray(row.snapshot?.modules) ? row.snapshot.modules : [];
  const lessonCount = modules.reduce(
    (sum: number, m: any) => sum + (Array.isArray(m.lessons) ? m.lessons.length : 0),
    0
  );
  const creator = row.creator;
  return {
    id: row.id,
    version_number: row.version_number,
    is_current: row.is_current,
    published_at: row.published_at,
    published_by: creator ? `${creator.first_name ?? ""} ${creator.last_name ?? ""}`.trim() : null,
    module_count: modules.length,
    lesson_count: lessonCount,
  };
}

export async function GET(_request: NextRequest, { params }: Ctx) {
  const auth = await authorize("admin", "instructor");
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const service = createServiceClient();
  const { slug } = await params;
  const course = await resolveCourse(service, slug);
  if (!course) return NextResponse.json({ error: "Course not found" }, { status: 404 });
  if (auth.user.role === "instructor" && course.created_by !== auth.user.id) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { data, error } = await service
    .from("course_versions")
    .select("id, version_number, is_current, published_at, snapshot, creator:users!course_versions_published_by_fkey(first_name, last_name)")
    .eq("course_id", course.id)
    .order("version_number", { ascending: false });

  if (error) {
    console.error("Course versions GET error:", error.message);
    return NextResponse.json({ error: "An internal error occurred" }, { status: 500 });
  }

  return NextResponse.json({ versions: (data ?? []).map(summarize) });
}

/**
 * POST — capture the course's current content as a new current version.
 * This is the "publish new version" / republish-after-edits action; unlike the
 * automatic snapshot on the draft→published transition, it works on an
 * already-published course so edits become a new, immutable version.
 *
 * Body (optional): { apply_to: "everyone" | "new_only" }.
 * - "new_only" (the default, and the old behavior): learners already taking the
 *   course stay on the version they started.
 * - "everyone": learners still taking the course move to the new version too,
 *   keeping their progress (it is stored per lesson). Use it for fixes.
 */
export async function POST(request: NextRequest, { params }: Ctx) {
  const auth = await authorizePermission("courses.publish", "admin", "instructor");
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const service = createServiceClient();
  const { slug } = await params;
  const course = await resolveCourse(service, slug);
  if (!course) return NextResponse.json({ error: "Course not found" }, { status: 404 });
  if (auth.user.role === "instructor" && course.created_by !== auth.user.id) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  const applyTo = body?.apply_to === undefined ? "new_only" : body.apply_to;
  if (applyTo !== "everyone" && applyTo !== "new_only") {
    return NextResponse.json({ error: 'apply_to must be "everyone" or "new_only"' }, { status: 400 });
  }

  const versionId = await snapshotCourseVersion(service, course.id, auth.user.id);
  if (!versionId) {
    return NextResponse.json({ error: "Failed to publish new version" }, { status: 500 });
  }

  // A failed move is a partial success: the version is live (for new
  // learners), so record it and say so rather than inviting a second publish.
  let moved: number | null = 0;
  let warning: string | undefined;
  if (applyTo === "everyone") {
    moved = await moveInProgressEnrollments(service, course.id, versionId);
    if (moved === null) {
      warning =
        "The update is live for new learners, but learners in progress couldn't be moved to it. Click \"Move them to the live version\" to try again.";
    }
  }

  logAudit({
    userId: auth.user.id,
    action: "created",
    entityType: "course_version",
    entityId: versionId,
    newValues: { course_id: course.id, apply_to: applyTo, learners_moved: moved },
  });

  const { data } = await service
    .from("course_versions")
    .select("id, version_number, is_current, published_at, snapshot, creator:users!course_versions_published_by_fkey(first_name, last_name)")
    .eq("id", versionId)
    .single();

  return NextResponse.json(
    { version: data ? summarize(data) : { id: versionId }, apply_to: applyTo, learners_moved: moved, ...(warning ? { warning } : {}) },
    { status: 201 }
  );
}
