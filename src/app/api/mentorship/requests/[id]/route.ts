import { authorize } from "@/lib/auth/authorize";
import { createServiceClient } from "@/lib/supabase/service";
import { NextRequest, NextResponse } from "next/server";
import { validateBody, updateMentorshipRequestSchema } from "@/lib/validations";
import { awardMentorBadges } from "@/lib/mentorship/badges";
import { logAudit } from "@/lib/audit";
import { getProgramAccess, isProgramStaff, withinActorTenant } from "@/lib/mentorship/program-access";
import { canTransition, capacityDelta, STAFF_ONLY_STATUSES } from "@/lib/mentorship/program-report";

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authorize();
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await params;

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const validation = validateBody(updateMentorshipRequestSchema, body);
  if (!validation.success) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }

  const service = createServiceClient();

  // Get existing request
  const { data: existing } = await service
    .from("mentorship_requests")
    .select("*")
    .eq("id", id)
    .single();

  if (!existing) {
    return NextResponse.json({ error: "Request not found" }, { status: 404 });
  }

  // Only the mentee, the mentor, or program staff can update
  const isParticipant =
    existing.mentee_id === auth.user.id || existing.mentor_id === auth.user.id;
  // Staff act only on matches inside their own tenant.
  const isStaff =
    isProgramStaff(auth.user.role) &&
    (await withinActorTenant(auth.user, [existing.mentee_id, existing.mentor_id]));

  if (!isParticipant && !isStaff) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { status: nextStatus, reason, program_id: programId } = validation.data;
  const updates: Record<string, unknown> = {};

  if (programId !== undefined) {
    if (!isStaff) {
      return NextResponse.json({ error: "Only program staff can change a match's program" }, { status: 403 });
    }
    if (programId !== null && (await getProgramAccess(programId, auth.user)) !== "manage") {
      return NextResponse.json({ error: "Program not found" }, { status: 404 });
    }
    updates.program_id = programId;
  }

  if (nextStatus !== undefined && nextStatus !== existing.status) {
    if (!canTransition(existing.status, nextStatus)) {
      return NextResponse.json(
        { error: `A ${existing.status} mentorship cannot be changed to ${nextStatus}` },
        { status: 409 }
      );
    }
    // Pausing a pair or ending it early is a program decision, and so is
    // bringing a paused pair back.
    const staffOnly =
      (STAFF_ONLY_STATUSES as string[]).includes(nextStatus) || existing.status === "inactive";
    if (staffOnly && !isStaff) {
      return NextResponse.json({ error: "Only program staff can make this change" }, { status: 403 });
    }

    updates.status = nextStatus;
    updates.status_changed_at = new Date().toISOString();
    updates.status_changed_by = auth.user.id;
    updates.status_reason = reason || null;
    if (nextStatus === "completed") updates.completed_at = updates.status_changed_at;

    // Keep the mentor's count of current mentees in step: a pair holds a
    // place while it is active or paused.
    const delta = capacityDelta(existing.status, nextStatus);
    if (delta !== 0 && existing.mentor_id) {
      const { data: profile } = await service
        .from("mentor_profiles")
        .select("current_mentee_count")
        .eq("user_id", existing.mentor_id)
        .single();

      if (profile) {
        await service
          .from("mentor_profiles")
          .update({
            current_mentee_count: Math.max(0, (profile.current_mentee_count ?? 0) + delta),
          })
          .eq("user_id", existing.mentor_id);
      }
    }
  }

  if (Object.keys(updates).length === 0) {
    return NextResponse.json(existing);
  }

  const { data, error } = await service
    .from("mentorship_requests")
    .update(updates)
    .eq("id", id)
    .select(
      "*, mentee:users!mentorship_requests_mentee_id_fkey(id, first_name, last_name), mentor:users!mentorship_requests_mentor_id_fkey(id, first_name, last_name)"
    )
    .single();

  if (error) {
    console.error("Mentorship request update error:", error.message);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }

  if (updates.status) {
    logAudit({
      userId: auth.user.id,
      action: "mentorship_request.status",
      entityType: "mentorship_request",
      entityId: id,
      oldValues: { status: existing.status },
      newValues: { status: updates.status, reason: updates.status_reason },
    });
  }

  // When a mentorship completes, check the mentor for any newly-earned badges.
  if (updates.status === "completed" && existing.mentor_id) {
    await awardMentorBadges(existing.mentor_id);
  }

  return NextResponse.json(data);
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authorize();
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await params;
  const service = createServiceClient();

  // Verify ownership
  const { data: existing } = await service
    .from("mentorship_requests")
    .select("mentee_id, status")
    .eq("id", id)
    .single();

  if (!existing) {
    return NextResponse.json({ error: "Request not found" }, { status: 404 });
  }

  const staffMayDelete =
    isProgramStaff(auth.user.role) && (await withinActorTenant(auth.user, [existing.mentee_id]));
  if (existing.mentee_id !== auth.user.id && !staffMayDelete) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  if (existing.status === "active" || existing.status === "inactive") {
    return NextResponse.json(
      { error: "Cannot delete an active or paused mentorship. Cancel it first." },
      { status: 400 }
    );
  }

  const { error } = await service
    .from("mentorship_requests")
    .delete()
    .eq("id", id);

  if (error) {
    console.error("Mentorship request delete error:", error.message);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }

  return NextResponse.json({ message: "Request deleted" });
}
