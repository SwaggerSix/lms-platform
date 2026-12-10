import { redirect } from "next/navigation";
import { authorizeGems } from "./authorize-gems";
import type { GemsPermission } from "./permissions";

/**
 * Guard for GEMS pages (server components). Sends anyone without one of
 * `anyOf` away before anything renders, and returns the caller's GEMS
 * permissions for the page to pass to its client component.
 *
 * GEMS pages live under /gems, not /admin: the middleware limits /admin to
 * admins, and GEMS access is granted per person whatever their LMS role.
 * The pages show nothing by themselves; every piece of data still comes
 * from an /api/gems route that checks the grant again.
 */
export async function requireGemsPage(
  ...anyOf: GemsPermission[]
): Promise<{ permissions: GemsPermission[]; role: string }> {
  const auth = await authorizeGems(...anyOf);
  if (!auth.authorized) redirect(auth.status === 401 ? "/login" : "/dashboard");
  return { permissions: [...auth.gems], role: auth.user.role };
}
