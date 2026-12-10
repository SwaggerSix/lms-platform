import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { authorizeGems } from "@/lib/gems/authorize-gems";
import { dbErrorResponse, jsonError } from "@/lib/gems/http";

// GET /api/gems/reference
// The short lists the event screens need for their dropdowns: event
// statuses and GEMS divisions. Any GEMS permission may read them.
export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await authorizeGems("gems.schedule", "gems.finance.view", "gems.admin");
  if (!auth.authorized) return jsonError(auth.error, auth.status);

  const service = createServiceClient();
  const [statuses, divisions] = await Promise.all([
    service.from("gems_event_statuses").select("code, label, sort_order, is_active").order("sort_order"),
    service.from("gems_divisions").select("id, name, abbreviation, is_active").order("name"),
  ]);
  if (statuses.error) return dbErrorResponse("GEMS statuses", statuses.error);
  if (divisions.error) return dbErrorResponse("GEMS divisions", divisions.error);
  return NextResponse.json({ statuses: statuses.data ?? [], divisions: divisions.data ?? [] });
}
