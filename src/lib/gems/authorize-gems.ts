import { authorize } from "@/lib/auth/authorize";
import { createServiceClient } from "@/lib/supabase/service";
import { hasAnyGemsPermission, resolveGemsPermissions, type GemsPermission } from "./permissions";

/**
 * Server-only GEMS access check. Every GEMS route calls this first.
 *
 * Signs the caller in through authorize() (any LMS role), then requires at
 * least one of `anyOf` among their live GEMS grants. super_admin passes.
 * The result carries the caller's full GEMS permission set, so a route can
 * decide what to show (for example, money only with gems.finance.view).
 */
export async function authorizeGems(...anyOf: GemsPermission[]) {
  const auth = await authorize();
  if (!auth.authorized) return auth;

  let granted: string[] = [];
  if (auth.user.role !== "super_admin") {
    const { data, error } = await createServiceClient()
      .from("gems_access_grants")
      .select("permission")
      .eq("user_id", auth.user.id)
      .is("revoked_at", null);
    if (error) {
      console.error("GEMS access: reading grants failed", error);
      return { authorized: false as const, error: "Internal server error", status: 500 };
    }
    granted = (data ?? []).map((g) => g.permission as string);
  }

  const permissions = resolveGemsPermissions(auth.user.role, granted);
  if (!hasAnyGemsPermission(permissions, anyOf)) {
    return { authorized: false as const, error: "Insufficient permissions", status: 403 };
  }
  return { ...auth, gems: permissions };
}
