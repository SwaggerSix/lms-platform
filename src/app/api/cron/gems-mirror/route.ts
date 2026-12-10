import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { mirrorGems } from "@/lib/integrations/gems/mirror/sync";

// Vercel Cron: refreshes the read-only GEMS mirror (gems_mirror_* tables).
// Hourly, because each run reads only a slice of past events by id; at the
// default budget every event is re-read within about a day. A GEMS
// integration without mirror_enabled is skipped.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  return handler(request);
}
export async function POST(request: NextRequest) {
  return handler(request);
}

async function handler(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const service = createServiceClient();
  const { data: integrations, error } = await service
    .from("external_integrations")
    .select("id")
    .eq("provider", "gems")
    .eq("is_active", true);
  if (error) {
    console.error("Cron gems-mirror: failed to list integrations", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }

  // Counts and statuses only: the response never carries GEMS data.
  const results: Array<{ integration_id: string; status: string; errors?: number; error?: string }> = [];
  for (const integration of integrations ?? []) {
    try {
      const r = await mirrorGems(integration.id);
      results.push({ integration_id: integration.id, status: r.status, errors: r.errors.length });
    } catch (err) {
      results.push({
        integration_id: integration.id,
        status: "failed",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return NextResponse.json({ message: "GEMS mirror processed", results });
}
