import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth/authorize";
import { createServiceClient } from "@/lib/supabase/service";
import { logAudit } from "@/lib/audit";
import { validateBody, createMentorshipProgramSchema } from "@/lib/validations";
import { isProgramStaff, listViewerPrograms, staffTenantId } from "@/lib/mentorship/program-access";

const PROGRAM_COLUMNS =
  "id, tenant_id, name, sponsor, description, start_date, end_date, status, inactivity_days, ai_matching_enabled, created_at";

/**
 * GET /api/mentorship/programs
 * Staff get every program; anyone else gets the programs they watch as a
 * viewer (usually none).
 */
export async function GET() {
  const auth = await authorize();
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });

  if (!isProgramStaff(auth.user.role)) {
    return NextResponse.json({ programs: await listViewerPrograms(auth.user.id) });
  }

  const service = createServiceClient();
  let query = service
    .from("mentorship_programs")
    .select(PROGRAM_COLUMNS)
    .order("created_at", { ascending: false });

  // A client's admin sees their own tenant's programs only.
  const tenantId = await staffTenantId(auth.user);
  if (tenantId) query = query.eq("tenant_id", tenantId);

  const { data, error } = await query;

  if (error) {
    console.error("Mentorship programs list error:", error.message);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
  return NextResponse.json({ programs: data ?? [] });
}

/** POST /api/mentorship/programs — staff create a program. */
export async function POST(request: NextRequest) {
  const auth = await authorize("admin", "super_admin");
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const validation = validateBody(createMentorshipProgramSchema, body);
  if (!validation.success) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }

  const service = createServiceClient();

  // A client's admin creates programs in their own tenant, whatever the body
  // says. Platform-wide staff choose the tenant (or none).
  const ownTenantId = await staffTenantId(auth.user);
  const tenantId = ownTenantId ?? validation.data.tenant_id ?? null;
  if (!ownTenantId && tenantId) {
    const { data: tenant } = await service.from("tenants").select("id").eq("id", tenantId).maybeSingle();
    if (!tenant) return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }

  const { data, error } = await service
    .from("mentorship_programs")
    .insert({ ...validation.data, tenant_id: tenantId, created_by: auth.user.id })
    .select(PROGRAM_COLUMNS)
    .single();

  if (error) {
    console.error("Mentorship program create error:", error.message);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }

  logAudit({
    userId: auth.user.id,
    action: "mentorship_program.create",
    entityType: "mentorship_program",
    entityId: data.id,
    newValues: { ...validation.data, tenant_id: tenantId },
  });

  return NextResponse.json(data, { status: 201 });
}
