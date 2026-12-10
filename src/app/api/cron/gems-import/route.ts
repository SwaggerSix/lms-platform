import { NextRequest, NextResponse } from "next/server";
import { importGems } from "@/lib/gems/import/run";

// Vercel Cron: copies the GEMS mirror into the LMS's GEMS records, so the
// LMS follows GEMS during the parallel run without anyone pressing "Run
// import". Hourly at :55, ten minutes after the mirror starts (the mirror
// stops itself well inside that). Does nothing unless the GEMS
// integration's config has import_schedule_enabled: true.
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

  // Status and counts only: the response never carries GEMS data. What the
  // run did, and what it could not import, is on its gems_import_runs row.
  try {
    const r = await importGems({ dryRun: false, userId: null, scheduled: true });
    return NextResponse.json({
      message: "GEMS import processed",
      status: r.status,
      reason: r.reason ?? null,
      run_id: r.run_id,
      issues: r.issues.length + r.issues_not_listed,
    });
  } catch (err) {
    // Thrown before anything was written, e.g. no GEMS integration here.
    console.error("Cron gems-import: could not start", err);
    return NextResponse.json({
      message: "GEMS import processed",
      status: "failed",
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
