import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth/authorize";
import { createServiceClient } from "@/lib/supabase/service";
import { mirrorGems } from "@/lib/integrations/gems/mirror/sync";

// GET  /api/integrations/gems/mirror?integration_id=<uuid>  recent mirror runs
// POST /api/integrations/gems/mirror?integration_id=<uuid>  run the mirror now
//
// Super-admin only, like the rest of GEMS's admin routes: the mirror holds
// customer and billing data and is not scoped to a tenant. Both answers
// carry run counts and error text only, never mirrored records.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function integrationIdFrom(request: NextRequest): string | null {
  const id = request.nextUrl.searchParams.get("integration_id");
  return id && UUID.test(id) ? id : null;
}

export async function GET(request: NextRequest) {
  const auth = await authorize("super_admin");
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const integrationId = integrationIdFrom(request);
  if (!integrationId) return NextResponse.json({ error: "integration_id is required" }, { status: 400 });

  const service = createServiceClient();
  const { data, error } = await service
    .from("gems_mirror_runs")
    .select("id, started_at, completed_at, status, stats, errors, sweep_cursor")
    .eq("integration_id", integrationId)
    .order("started_at", { ascending: false })
    .limit(20);
  if (error) {
    console.error("GEMS mirror runs: read failed", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
  return NextResponse.json({ runs: data ?? [] });
}

export async function POST(request: NextRequest) {
  const auth = await authorize("super_admin");
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const integrationId = integrationIdFrom(request);
  if (!integrationId) return NextResponse.json({ error: "integration_id is required" }, { status: 400 });

  try {
    const result = await mirrorGems(integrationId);
    return NextResponse.json(result);
  } catch (err) {
    console.error("GEMS mirror: run failed", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "GEMS mirror failed" },
      { status: 500 }
    );
  }
}
