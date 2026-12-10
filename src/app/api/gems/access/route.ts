import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { authorizeGems } from "@/lib/gems/authorize-gems";
import { dbErrorResponse, jsonError, readBody } from "@/lib/gems/http";
import { gemsGrantSchema, uuidParam } from "@/lib/gems/schemas";

// GET    /api/gems/access            everyone's GEMS grants, live and revoked
// POST   /api/gems/access            grant a permission to a person
// DELETE /api/gems/access?id=<uuid>  revoke a grant
//
// Needs gems.admin. Granting or revoking gems.admin itself needs
// super_admin, so GEMS administrators cannot create more of themselves.
// Grants are never deleted: a revoke is stamped, so the record of who had
// access, when, and who gave it stays.
export const dynamic = "force-dynamic";

const GRANT_COLUMNS =
  "id, user_id, permission, reason, granted_by, granted_at, revoked_by, revoked_at, user:users!gems_access_grants_user_id_fkey(id, email, first_name, last_name, role)";

export async function GET() {
  const auth = await authorizeGems("gems.admin");
  if (!auth.authorized) return jsonError(auth.error, auth.status);

  const { data, error } = await createServiceClient()
    .from("gems_access_grants")
    .select(GRANT_COLUMNS)
    .order("granted_at", { ascending: false })
    .limit(500);
  if (error) return dbErrorResponse("GEMS list grants", error);
  return NextResponse.json({ grants: data ?? [] });
}

export async function POST(request: NextRequest) {
  const auth = await authorizeGems("gems.admin");
  if (!auth.authorized) return jsonError(auth.error, auth.status);
  const body = await readBody(request, gemsGrantSchema);
  if (!body.ok) return body.response;
  if (body.data.permission === "gems.admin" && auth.user.role !== "super_admin") {
    return jsonError("Only a super admin can grant gems.admin", 403);
  }

  const service = createServiceClient();
  const { data: target } = await service
    .from("users")
    .select("id, status")
    .eq("id", body.data.user_id)
    .maybeSingle();
  if (!target || target.status !== "active") return jsonError("That user does not exist or is not active", 400);

  const { data, error } = await service
    .from("gems_access_grants")
    .insert({
      user_id: body.data.user_id,
      permission: body.data.permission,
      reason: body.data.reason ?? null,
      granted_by: auth.user.id,
    })
    .select("id, user_id, permission, reason, granted_by, granted_at")
    .single();
  if (error?.code === "23505") return jsonError("That person already has this permission", 409);
  if (error) return dbErrorResponse("GEMS grant", error);
  return NextResponse.json({ grant: data }, { status: 201 });
}

export async function DELETE(request: NextRequest) {
  const auth = await authorizeGems("gems.admin");
  if (!auth.authorized) return jsonError(auth.error, auth.status);
  const id = request.nextUrl.searchParams.get("id");
  if (!id || !uuidParam.safeParse(id).success) return jsonError("id is required", 400);

  const service = createServiceClient();
  const { data: grant, error: readError } = await service
    .from("gems_access_grants")
    .select("id, permission, revoked_at")
    .eq("id", id)
    .maybeSingle();
  if (readError) return dbErrorResponse("GEMS read grant", readError);
  if (!grant || grant.revoked_at !== null) return jsonError("Not found", 404);
  if (grant.permission === "gems.admin" && auth.user.role !== "super_admin") {
    return jsonError("Only a super admin can revoke gems.admin", 403);
  }

  const { error } = await service
    .from("gems_access_grants")
    .update({ revoked_at: new Date().toISOString(), revoked_by: auth.user.id })
    .eq("id", id)
    .is("revoked_at", null);
  if (error) return dbErrorResponse("GEMS revoke grant", error);
  return NextResponse.json({ revoked: true });
}
