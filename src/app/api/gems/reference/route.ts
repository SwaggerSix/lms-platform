import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { authorizeGems } from "@/lib/gems/authorize-gems";
import { dbErrorResponse, jsonError } from "@/lib/gems/http";

// GET /api/gems/reference
// The short lists the event screens need for their dropdowns: event
// statuses, GEMS divisions and LMS courses (with their GEMS product code,
// and their status and slug, which tell apart two courses with one title).
// Any GEMS permission may read them.
export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await authorizeGems("gems.schedule", "gems.finance.view", "gems.admin");
  if (!auth.authorized) return jsonError(auth.error, auth.status);

  const service = createServiceClient();
  const [statuses, divisions, courses] = await Promise.all([
    service.from("gems_event_statuses").select("code, label, sort_order, is_active").order("sort_order"),
    service.from("gems_divisions").select("id, name, abbreviation, is_active").order("name"),
    service.from("courses").select("id, title, status, slug, metadata").order("title").limit(1000),
  ]);
  if (statuses.error) return dbErrorResponse("GEMS statuses", statuses.error);
  if (divisions.error) return dbErrorResponse("GEMS divisions", divisions.error);
  if (courses.error) return dbErrorResponse("GEMS courses", courses.error);
  return NextResponse.json({
    statuses: statuses.data ?? [],
    divisions: divisions.data ?? [],
    courses: (courses.data ?? []).map((c) => ({
      id: c.id as string,
      title: c.title as string,
      status: c.status as string,
      slug: c.slug as string,
      gems_course_code: ((c.metadata as Record<string, unknown> | null)?.gems_course_code as string | undefined) ?? null,
    })),
  });
}
