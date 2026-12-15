import { createServiceClient } from "@/lib/supabase/service";
import { getTenantUserIds, resolveTenantForUser } from "@/lib/tenants/tenant-queries";

// Who may see a mentorship program.
//
//   manage: program staff (admin, super_admin). They create programs, enrol
//           people, change match statuses, and see everything in the report.
//           A client's own admin is held to their tenant, the same way the
//           rest of the platform scopes them (tenants/tenant-queries): they
//           manage only programs that belong to it.
//   view:   someone enrolled on the program as a viewer, such as the
//           sponsor's point of contact. Read-only, this program only, and
//           through the program report alone: a viewer needs no admin role
//           and gets no other access from being one.
//
// Mentors and mentees get neither: they see their own mentorship, not the
// program's.
export type ProgramAccess = "manage" | "view";

type Actor = { id: string; role: string | null | undefined };

export function isProgramStaff(role: string | null | undefined): boolean {
  return role === "admin" || role === "super_admin";
}

/**
 * The tenant an actor is held to, or null when they are platform-wide
 * (super_admin, or someone who belongs to no tenant).
 */
export async function staffTenantId(user: Actor): Promise<string | null> {
  return resolveTenantForUser(user.id, user.role ?? "");
}

export async function getProgramAccess(programId: string, user: Actor): Promise<ProgramAccess | null> {
  const service = createServiceClient();

  if (isProgramStaff(user.role)) {
    const tenantId = await staffTenantId(user);
    if (!tenantId) return "manage";
    const { data: program } = await service
      .from("mentorship_programs")
      .select("tenant_id")
      .eq("id", programId)
      .maybeSingle();
    return program && program.tenant_id === tenantId ? "manage" : null;
  }

  const { data } = await service
    .from("mentorship_program_members")
    .select("program_id")
    .eq("program_id", programId)
    .eq("user_id", user.id)
    .eq("role", "viewer")
    .maybeSingle();

  return data ? "view" : null;
}

/**
 * Whether these people are all inside the actor's tenant. Always true for an
 * actor who is platform-wide. Role checks are the caller's job; this is only
 * the tenant boundary.
 */
export async function withinActorTenant(
  user: Actor,
  userIds: Array<string | null | undefined>
): Promise<boolean> {
  const tenantId = await staffTenantId(user);
  if (!tenantId) return true;
  const inTenant = new Set(await getTenantUserIds(tenantId));
  return userIds.filter((id): id is string => !!id).every((id) => inTenant.has(id));
}

export interface ViewableProgram {
  id: string;
  name: string;
  sponsor: string | null;
  status: string;
  start_date: string | null;
  end_date: string | null;
}

/** Programs this person watches as a viewer (not the ones they take part in). */
export async function listViewerPrograms(userId: string): Promise<ViewableProgram[]> {
  const service = createServiceClient();
  const { data } = await service
    .from("mentorship_program_members")
    .select("program:mentorship_programs(id, name, sponsor, status, start_date, end_date)")
    .eq("user_id", userId)
    .eq("role", "viewer");

  const rows = (data ?? []) as unknown as Array<{ program: ViewableProgram | ViewableProgram[] | null }>;
  return rows
    .map((r) => (Array.isArray(r.program) ? r.program[0] : r.program))
    .filter((p): p is ViewableProgram => !!p)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The program a mentee's next request belongs to: the one active program
 * they are enrolled on as a mentee. Null when there is none, or more than
 * one (staff then place the match by hand).
 */
export async function resolveMenteeProgram(
  menteeId: string
): Promise<{ id: string; ai_matching_enabled: boolean } | null> {
  const service = createServiceClient();
  const { data } = await service
    .from("mentorship_program_members")
    .select("program:mentorship_programs(id, status, ai_matching_enabled)")
    .eq("user_id", menteeId)
    .eq("role", "mentee");

  type P = { id: string; status: string; ai_matching_enabled: boolean };
  const rows = (data ?? []) as unknown as Array<{ program: P | P[] | null }>;
  const active = rows
    .map((r) => (Array.isArray(r.program) ? r.program[0] : r.program))
    .filter((p): p is P => !!p && p.status === "active");

  if (active.length !== 1) return null;
  return { id: active[0].id, ai_matching_enabled: !!active[0].ai_matching_enabled };
}
