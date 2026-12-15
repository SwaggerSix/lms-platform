import { NextResponse } from "next/server";
import { authorizeGems } from "@/lib/gems/authorize-gems";
import { jsonError } from "@/lib/gems/http";
import { hasAnyGemsPermission } from "@/lib/gems/permissions";
import { compareGems } from "@/lib/gems/import/compare";

// GET /api/gems/comparison   how far the LMS's GEMS records agree with
//                            GEMS now: counts per record type, each
//                            differing field, and how fresh the copy of
//                            GEMS is
//
// Needs gems.admin. Records are named by GEMS id or event code. A
// differing field's two values may be a name, an address or a note, so
// they are sent only to a caller who may also open the records themselves
// (gems.schedule or gems.finance.view); administering GEMS alone does not
// include that. Nothing is written, stored or logged.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET() {
  const auth = await authorizeGems("gems.admin");
  if (!auth.authorized) return jsonError(auth.error, auth.status);

  try {
    const showValues = hasAnyGemsPermission(auth.gems, ["gems.schedule", "gems.finance.view"]);
    return NextResponse.json(await compareGems({ showValues }));
  } catch (err) {
    // No GEMS integration, or a read failed. The message names tables and
    // columns, never a record's values.
    console.error("GEMS comparison failed", err);
    return jsonError(err instanceof Error ? err.message : "GEMS comparison failed", 500);
  }
}
