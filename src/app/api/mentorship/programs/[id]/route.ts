import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth/authorize";
import { createServiceClient } from "@/lib/supabase/service";
import { logAudit } from "@/lib/audit";
import { validateBody, updateMentorshipProgramSchema } from "@/lib/validations";
import { getProgramAccess } from "@/lib/mentorship/program-access";

const PROGRAM_COLUMNS =
  "id, name, sponsor, description, start_date, end_date, status, inactivity_days, ai_matching_enabled, created_at";

/** PATCH /api/mentorship/programs/[id] — staff change a program's settings. */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authorize("admin", "super_admin");
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await params;

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const validation = validateBody(updateMentorshipProgramSchema, body);
  if (!validation.success) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }
  if (Object.keys(validation.data).length === 0) {
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  }

  // A client's admin can change only their own tenant's programs; anything
  // else answers as not found.
  if ((await getProgramAccess(id, auth.user)) !== "manage") {
    return NextResponse.json({ error: "Program not found" }, { status: 404 });
  }

  const service = createServiceClient();
  const { data: existing } = await service
    .from("mentorship_programs")
    .select(PROGRAM_COLUMNS)
    .eq("id", id)
    .maybeSingle();
  if (!existing) return NextResponse.json({ error: "Program not found" }, { status: 404 });

  // The schema checks the two dates against each other only when both are
  // sent; check the one that was sent against the one already stored.
  const start = validation.data.start_date === undefined ? existing.start_date : validation.data.start_date;
  const end = validation.data.end_date === undefined ? existing.end_date : validation.data.end_date;
  if (start && end && end < start) {
    return NextResponse.json({ error: "The end date is before the start date" }, { status: 400 });
  }

  const { data, error } = await service
    .from("mentorship_programs")
    .update(validation.data)
    .eq("id", id)
    .select(PROGRAM_COLUMNS)
    .single();

  if (error) {
    console.error("Mentorship program update error:", error.message);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }

  logAudit({
    userId: auth.user.id,
    action: "mentorship_program.update",
    entityType: "mentorship_program",
    entityId: id,
    oldValues: existing,
    newValues: validation.data,
  });

  return NextResponse.json(data);
}
