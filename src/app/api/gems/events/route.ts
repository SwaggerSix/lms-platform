import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { authorizeGems } from "@/lib/gems/authorize-gems";
import { EVENT_COLUMNS, EVENT_LIST_COLUMNS } from "@/lib/gems/events";
import { dbErrorResponse, jsonError, likePattern, paging, readBody } from "@/lib/gems/http";
import { gemsEventCreateSchema, uuidParam } from "@/lib/gems/schemas";

// GET  /api/gems/events   list: ?from=&to= (start date), ?ends_from= (end date),
//                         ?status=, ?customer_id=, ?instructor_user_id=,
//                         ?q= (event code), ?include_archived=true
//                         ?ends_from= with ?to= gives every event that overlaps a
//                         period, including one that started before it (the calendar).
// POST /api/gems/events   create; the event code is assigned by the database
//
// Reading needs gems.schedule or gems.finance.view; creating needs
// gems.schedule. GEMS is not tenant-scoped, so the grant is the gate.
export const dynamic = "force-dynamic";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: NextRequest) {
  const auth = await authorizeGems("gems.schedule", "gems.finance.view");
  if (!auth.authorized) return jsonError(auth.error, auth.status);

  const p = request.nextUrl.searchParams;
  const { limit, offset } = paging(request);
  let query = createServiceClient()
    .from("gems_training_events")
    .select(EVENT_LIST_COLUMNS, { count: "exact" })
    .order("start_date", { ascending: true })
    .order("event_code", { ascending: true })
    .range(offset, offset + limit - 1);

  for (const [param, apply] of [
    ["from", (v: string) => query.gte("start_date", v)],
    ["to", (v: string) => query.lte("start_date", v)],
    ["ends_from", (v: string) => query.gte("end_date", v)],
  ] as const) {
    const value = p.get(param);
    if (value === null) continue;
    if (!DATE.test(value)) return jsonError(`${param} must be YYYY-MM-DD`, 400);
    query = apply(value);
  }
  for (const column of ["customer_id", "instructor_user_id"] as const) {
    const value = p.get(column);
    if (value === null) continue;
    if (!uuidParam.safeParse(value).success) return jsonError(`${column} must be a UUID`, 400);
    query = query.eq(column, value);
  }
  const status = p.get("status");
  if (status) query = query.eq("status_code", status);
  const q = p.get("q")?.trim();
  if (q) query = query.ilike("event_code", likePattern(q));
  if (p.get("include_archived") !== "true") query = query.eq("archived", false);

  const { data, error, count } = await query;
  if (error) return dbErrorResponse("GEMS list events", error);
  return NextResponse.json({ items: data ?? [], total: count ?? 0, limit, offset });
}

export async function POST(request: NextRequest) {
  const auth = await authorizeGems("gems.schedule");
  if (!auth.authorized) return jsonError(auth.error, auth.status);
  const body = await readBody(request, gemsEventCreateSchema);
  if (!body.ok) return body.response;

  const { data, error } = await createServiceClient()
    .from("gems_training_events")
    .insert({ ...body.data, created_by: auth.user.id, updated_by: auth.user.id })
    .select(EVENT_COLUMNS)
    .single();
  if (error) return dbErrorResponse("GEMS create event", error);
  return NextResponse.json({ item: data }, { status: 201 });
}
