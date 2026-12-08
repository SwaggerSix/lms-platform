import { NextRequest, NextResponse } from "next/server";
import { authorizePermission } from "@/lib/auth/authorize-permission";
import { createServiceClient } from "@/lib/supabase/service";
import { logAudit } from "@/lib/audit";
import { getCurrentCourseVersionId, moveInProgressEnrollments } from "@/lib/courses/versioning";

type Ctx = { params: Promise<{ slug: string }> };

/**
 * POST — move every learner still taking the course onto its live (current)
 * version, keeping their progress. For when an update was published to new
 * learners only, or learners were left on an older version.
 */
export async function POST(_request: NextRequest, { params }: Ctx) {
  const auth = await authorizePermission("courses.publish", "admin", "instructor");
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const service = createServiceClient();
  const { slug } = await params;
  const { data: course } = await service
    .from("courses")
    .select("id, created_by, status")
    .eq("slug", slug)
    .maybeSingle();
  if (!course) return NextResponse.json({ error: "Course not found" }, { status: 404 });
  if (auth.user.role === "instructor" && course.created_by !== auth.user.id) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const versionId = await getCurrentCourseVersionId(service, course.id);
  if (!versionId) return NextResponse.json({ error: "This course has no published version yet." }, { status: 409 });

  const moved = await moveInProgressEnrollments(service, course.id, versionId);
  if (moved === null) return NextResponse.json({ error: "Couldn't move learners. Try again." }, { status: 500 });

  logAudit({
    userId: auth.user.id,
    action: "updated",
    entityType: "course_version",
    entityId: versionId,
    newValues: { course_id: course.id, learners_moved: moved },
  });

  return NextResponse.json({ learners_moved: moved });
}
