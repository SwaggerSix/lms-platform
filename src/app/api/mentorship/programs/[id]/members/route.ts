import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth/authorize";
import { createServiceClient } from "@/lib/supabase/service";
import { logAudit } from "@/lib/audit";
import { validateBody, mentorshipProgramMemberSchema } from "@/lib/validations";
import { getProgramAccess } from "@/lib/mentorship/program-access";
import { getTenantUserIds } from "@/lib/tenants/tenant-queries";

// Staff enrol people on a program as mentor or mentee, or give someone
// read-only sight of it as a viewer. Adding a viewer is what lets a
// sponsor's point of contact see the program report, so both adding and
// removing are written to the audit log.

async function readMember(request: NextRequest) {
  let body;
  try {
    body = await request.json();
  } catch {
    return { error: "Invalid JSON body" } as const;
  }
  const validation = validateBody(mentorshipProgramMemberSchema, body);
  if (!validation.success) return { error: validation.error } as const;
  return { data: validation.data } as const;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authorize("admin", "super_admin");
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await params;
  const parsed = await readMember(request);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { user_id, role } = parsed.data;

  if ((await getProgramAccess(id, auth.user)) !== "manage") {
    return NextResponse.json({ error: "Program not found" }, { status: 404 });
  }

  const service = createServiceClient();
  const [{ data: program }, { data: user }] = await Promise.all([
    service.from("mentorship_programs").select("id, tenant_id").eq("id", id).maybeSingle(),
    service.from("users").select("id").eq("id", user_id).maybeSingle(),
  ]);
  if (!program) return NextResponse.json({ error: "Program not found" }, { status: 404 });
  if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });

  // A tenant's program takes only that tenant's people, so enrolling someone
  // can never show them (or show a viewer) another client's users.
  if (program.tenant_id && !(await getTenantUserIds(program.tenant_id)).includes(user_id)) {
    return NextResponse.json(
      { error: "This person does not belong to the program's organization" },
      { status: 409 }
    );
  }

  const { error } = await service
    .from("mentorship_program_members")
    .upsert(
      { program_id: id, user_id, role, added_by: auth.user.id },
      { onConflict: "program_id,user_id,role", ignoreDuplicates: true }
    );

  if (error) {
    console.error("Mentorship program member add error:", error.message);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }

  logAudit({
    userId: auth.user.id,
    action: "mentorship_program.member_add",
    entityType: "mentorship_program",
    entityId: id,
    newValues: { user_id, role },
  });

  return NextResponse.json({ program_id: id, user_id, role }, { status: 201 });
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authorize("admin", "super_admin");
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await params;
  const parsed = await readMember(request);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { user_id, role } = parsed.data;

  if ((await getProgramAccess(id, auth.user)) !== "manage") {
    return NextResponse.json({ error: "Program not found" }, { status: 404 });
  }

  const service = createServiceClient();
  const { error } = await service
    .from("mentorship_program_members")
    .delete()
    .eq("program_id", id)
    .eq("user_id", user_id)
    .eq("role", role);

  if (error) {
    console.error("Mentorship program member remove error:", error.message);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }

  logAudit({
    userId: auth.user.id,
    action: "mentorship_program.member_remove",
    entityType: "mentorship_program",
    entityId: id,
    oldValues: { user_id, role },
  });

  return NextResponse.json({ message: "Removed" });
}
