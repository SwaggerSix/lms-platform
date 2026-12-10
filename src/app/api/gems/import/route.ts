import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createServiceClient } from "@/lib/supabase/service";
import { authorizeGems } from "@/lib/gems/authorize-gems";
import { dbErrorResponse, jsonError, readBody } from "@/lib/gems/http";
import { findImportSource, importGems } from "@/lib/gems/import/run";

// GET  /api/gems/import   recent import runs, when the mirror last ran, and
//                         whether the hourly import is turned on
// POST /api/gems/import   { dry_run } preview or run the import from the mirror
//
// Needs gems.admin: a run fills the GEMS tables everyone with GEMS access
// works in. Both answers carry counts, ids, event codes and column names
// only, never a customer's or a person's name.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const importSchema = z.object({ dry_run: z.boolean() }).strict();

export async function GET() {
  const auth = await authorizeGems("gems.admin");
  if (!auth.authorized) return jsonError(auth.error, auth.status);

  const service = createServiceClient();
  const [runs, mirror, schedule] = await Promise.all([
    service
      .from("gems_import_runs")
      .select("id, started_by, scheduled, started_at, completed_at, status, stats, issues")
      .order("started_at", { ascending: false })
      .limit(10),
    service
      .from("gems_mirror_runs")
      .select("started_at, completed_at, status")
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    // Null when there is no single GEMS integration to import from.
    findImportSource(service).then(
      (source) => source.scheduleEnabled,
      () => null
    ),
  ]);
  if (runs.error) return dbErrorResponse("GEMS import runs", runs.error);
  if (mirror.error) return dbErrorResponse("GEMS mirror runs", mirror.error);
  return NextResponse.json({
    runs: runs.data ?? [],
    last_mirror_run: mirror.data ?? null,
    schedule_enabled: schedule,
  });
}

export async function POST(request: NextRequest) {
  const auth = await authorizeGems("gems.admin");
  if (!auth.authorized) return jsonError(auth.error, auth.status);
  const body = await readBody(request, importSchema);
  if (!body.ok) return body.response;

  try {
    return NextResponse.json(await importGems({ dryRun: body.data.dry_run, userId: auth.user.id }));
  } catch (err) {
    // Thrown before anything was written: no GEMS integration, or the run could not be started.
    console.error("GEMS import failed to start", err);
    return jsonError(err instanceof Error ? err.message : "GEMS import failed", 500);
  }
}
