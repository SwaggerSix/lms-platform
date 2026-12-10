import { authorize } from "@/lib/auth/authorize";
import { createServiceClient } from "@/lib/supabase/service";
import { hasAnyGemsPermission, resolveGemsPermissions, type GemsPermission } from "./permissions";

/**
 * A signed-in user's GEMS permissions: every one for super_admin, otherwise
 * what their live grants give. Returns null when the grants cannot be read,
 * so callers fail closed.
 */
export async function loadGemsPermissions(user: { id: string; role: string }): Promise<Set<GemsPermission> | null> {
  if (user.role === "super_admin") return resolveGemsPermissions(user.role, []);
  const { data, error } = await createServiceClient()
    .from("gems_access_grants")
    .select("permission")
    .eq("user_id", user.id)
    .is("revoked_at", null);
  if (error) {
    console.error("GEMS access: reading grants failed", error);
    return null;
  }
  return resolveGemsPermissions(user.role, (data ?? []).map((g) => g.permission as string));
}

/**
 * Server-only GEMS access check. Every GEMS route calls this first.
 *
 * Signs the caller in through authorize() (any LMS role), then requires at
 * least one of `anyOf` among their GEMS permissions. The result carries the
 * caller's full GEMS permission set, so a route can decide what to show
 * (for example, money only with gems.finance.view).
 */
export async function authorizeGems(...anyOf: GemsPermission[]) {
  const auth = await authorize();
  if (!auth.authorized) return auth;

  const permissions = await loadGemsPermissions(auth.user);
  if (permissions === null) {
    return { authorized: false as const, error: "Internal server error", status: 500 };
  }
  if (!hasAnyGemsPermission(permissions, anyOf)) {
    return { authorized: false as const, error: "Insufficient permissions", status: 403 };
  }
  return { ...auth, gems: permissions };
}
