import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { authorizeGems } from "@/lib/gems/authorize-gems";
import { dbErrorResponse, jsonError, readBody } from "@/lib/gems/http";
import { gemsEventStatusSchema, uuidParam } from "@/lib/gems/schemas";

// POST /api/gems/events/{id}/status   { status_code, reason? }
// The only way to change an event's status: the database function records
// who changed it, when and why. `changed` is false when the event was
// already in that status.
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Ctx) {
  const auth = await authorizeGems("gems.schedule");
  if (!auth.authorized) return jsonError(auth.error, auth.status);
  const { id } = await params;
  if (!uuidParam.safeParse(id).success) return jsonError("Not found", 404);
  const body = await readBody(request, gemsEventStatusSchema);
  if (!body.ok) return body.response;

  const { data, error } = await createServiceClient().rpc("gems_set_event_status", {
    p_event_id: id,
    p_status_code: body.data.status_code,
    // The caller's own id, never one from the request.
    p_user_id: auth.user.id,
    p_reason: body.data.reason ?? null,
  });
  if (error) return dbErrorResponse("GEMS set event status", error);
  return NextResponse.json({ changed: data === true, status_code: body.data.status_code });
}
