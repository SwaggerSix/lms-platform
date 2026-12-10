import { NextResponse } from "next/server";
import { authorize } from "@/lib/auth/authorize";
import { loadGemsPermissions } from "@/lib/gems/authorize-gems";
import { jsonError } from "@/lib/gems/http";

// GET /api/gems/me
// The signed-in user's own GEMS permissions, for the sidebar and tab bar to
// decide which GEMS links to show. Anyone signed in may ask; someone with
// no grant gets an empty list, not an error.
export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await authorize();
  if (!auth.authorized) return jsonError(auth.error, auth.status);
  const permissions = await loadGemsPermissions(auth.user);
  if (permissions === null) return jsonError("Internal server error", 500);
  return NextResponse.json({ permissions: [...permissions] });
}
