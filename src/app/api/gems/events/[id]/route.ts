import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { authorizeGems } from "@/lib/gems/authorize-gems";
import { CLASS_SESSION_COLUMNS, EVENT_COLUMNS } from "@/lib/gems/events";
import { dbErrorResponse, jsonError, readBody } from "@/lib/gems/http";
import { gemsEventUpdateSchema, uuidParam } from "@/lib/gems/schemas";

// GET   /api/gems/events/{id}   the event, its status history and its class sessions
// PATCH /api/gems/events/{id}   edit fields, lock or unlock, archive
//
// Status is changed through POST .../status so every change is recorded.
// The database refuses edits to a locked event and requires unlocking to
// be an update of its own; those refusals come back as 409 with the reason.
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: Ctx) {
  const auth = await authorizeGems("gems.schedule", "gems.finance.view");
  if (!auth.authorized) return jsonError(auth.error, auth.status);
  const { id } = await params;
  if (!uuidParam.safeParse(id).success) return jsonError("Not found", 404);

  const service = createServiceClient();
  const [event, history, sessions] = await Promise.all([
    service.from("gems_training_events").select(EVENT_COLUMNS).eq("id", id).maybeSingle(),
    service
      .from("gems_event_status_history")
      .select("id, from_status, to_status, changed_by, changed_at, reason")
      .eq("event_id", id)
      .order("changed_at", { ascending: true }),
    service
      .from("gems_event_class_sessions")
      .select(CLASS_SESSION_COLUMNS)
      .eq("event_id", id)
      .order("session_date", { ascending: true })
      .order("start_time", { ascending: true }),
  ]);
  if (event.error) return dbErrorResponse("GEMS read event", event.error);
  if (!event.data) return jsonError("Not found", 404);
  if (history.error) return dbErrorResponse("GEMS read event history", history.error);
  if (sessions.error) return dbErrorResponse("GEMS read event sessions", sessions.error);

  return NextResponse.json({
    item: event.data,
    status_history: history.data ?? [],
    class_sessions: sessions.data ?? [],
  });
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const auth = await authorizeGems("gems.schedule");
  if (!auth.authorized) return jsonError(auth.error, auth.status);
  const { id } = await params;
  if (!uuidParam.safeParse(id).success) return jsonError("Not found", 404);
  const body = await readBody(request, gemsEventUpdateSchema);
  if (!body.ok) return body.response;

  const { data, error } = await createServiceClient()
    .from("gems_training_events")
    .update({ ...body.data, updated_by: auth.user.id })
    .eq("id", id)
    .select(EVENT_COLUMNS)
    .single();
  if (error) return dbErrorResponse("GEMS update event", error);
  return NextResponse.json({ item: data });
}
