import { NextRequest, NextResponse } from "next/server";
import { logAudit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { authorizeGems } from "@/lib/gems/authorize-gems";
import { jsonError } from "@/lib/gems/http";
import {
  buildPastPerformanceWorkbook,
  isInstructorKey,
  loadPastPerformance,
  type PastPerformanceFilters,
} from "@/lib/gems/past-performance";
import { uuidParam } from "@/lib/gems/schemas";

// GET /api/gems/reports/past-performance
//       ?from=YYYY-MM-DD&to=YYYY-MM-DD   the period (both needed)
//       &customer_id=<uuid>              one customer
//       &instructor=<key>                one instructor, by the key the report gives
//       &scored=true                     only events with a score
//       &format=xlsx                     an Excel workbook in place of JSON
//
// Reading needs gems.schedule or gems.finance.view, the same as the events
// the report is made of; it carries no money. Filters are ids, never names,
// so no person's or customer's name is written to an address or a log.
// Every Excel download is written to the audit log.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: NextRequest) {
  const auth = await authorizeGems("gems.schedule", "gems.finance.view");
  if (!auth.authorized) return jsonError(auth.error, auth.status);

  const p = request.nextUrl.searchParams;
  const from = p.get("from") ?? "";
  const to = p.get("to") ?? "";
  if (!DATE.test(from) || !DATE.test(to)) return jsonError("from and to are required, as YYYY-MM-DD", 400);
  if (to < from) return jsonError("to cannot be before from", 400);
  const customerId = p.get("customer_id");
  if (customerId !== null && !uuidParam.safeParse(customerId).success) return jsonError("customer_id must be a UUID", 400);
  const instructor = p.get("instructor");
  if (instructor !== null && !isInstructorKey(instructor)) return jsonError("instructor is not a valid key", 400);
  const format = p.get("format") ?? "json";
  if (format !== "json" && format !== "xlsx") return jsonError('format must be "json" or "xlsx"', 400);

  const filters: PastPerformanceFilters = {
    from,
    to,
    customerId,
    instructorKey: instructor,
    scoredOnly: p.get("scored") === "true",
  };

  if (format === "xlsx") {
    const rl = await rateLimit(`gems-past-performance-export-${auth.user.id}`, 10, 60000);
    if (!rl.success) return jsonError("Too many requests", 429);
  }

  let report;
  try {
    report = await loadPastPerformance(filters);
  } catch (err) {
    console.error("GEMS past performance report failed", err);
    return jsonError("Internal server error", 500);
  }
  if (format === "json") return NextResponse.json(report);

  logAudit({
    userId: auth.user.id,
    action: "gems_past_performance.export",
    entityType: "gems_report",
    newValues: { ...filters, events: report.rows.length },
  });
  return new NextResponse(new Uint8Array(buildPastPerformanceWorkbook(report, filters)), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="past-performance_${from}_to_${to}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
