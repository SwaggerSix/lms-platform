import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { authorizeGems } from "@/lib/gems/authorize-gems";
import { dbErrorResponse, jsonError, likePattern } from "@/lib/gems/http";

// GET /api/gems/people?q=<text>
// Active staff (not learners) for the event screens' instructor and manager
// pickers and for the access page: id, name, email and role only. Learners
// are left out because they are never event staff or GEMS users.
//
// Why not /api/users: that route is for LMS admins, and a GEMS scheduler
// may be a manager or instructor.
export const dynamic = "force-dynamic";

const STAFF_ROLES = ["instructor", "manager", "admin", "super_admin"];

export async function GET(request: NextRequest) {
  const auth = await authorizeGems("gems.schedule", "gems.finance.view", "gems.admin");
  if (!auth.authorized) return jsonError(auth.error, auth.status);

  let query = createServiceClient()
    .from("users")
    .select("id, first_name, last_name, email, role")
    .eq("status", "active")
    .in("role", STAFF_ROLES)
    .order("last_name", { ascending: true })
    .limit(500);

  const q = request.nextUrl.searchParams.get("q")?.trim();
  if (q) {
    // Commas and parentheses would break PostgREST's or() syntax.
    const safe = likePattern(q.replace(/[,()]/g, " "));
    query = query.or(`first_name.ilike.${safe},last_name.ilike.${safe},email.ilike.${safe}`);
  }

  const { data, error } = await query;
  if (error) return dbErrorResponse("GEMS people", error);
  return NextResponse.json({ people: data ?? [] });
}
