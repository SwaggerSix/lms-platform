import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth/authorize";
import { logAudit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { getProgramAccess } from "@/lib/mentorship/program-access";
import { loadProgramData } from "@/lib/mentorship/program-data";
import {
  buildProgramDocx,
  buildProgramWorkbook,
  exportFileName,
} from "@/lib/mentorship/program-export";

export const runtime = "nodejs";

const CONTENT_TYPES = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
} as const;

/**
 * GET /api/mentorship/programs/[id]/export?format=xlsx|docx
 *
 * The program's data as an editable file: an Excel workbook of every record
 * in the report, or a Word summary. Staff get the full detail; a viewer gets
 * the same sheets without a pair's own words (see program-export). Every
 * download is written to the audit log.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authorize();
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await params;
  const format = new URL(request.url).searchParams.get("format") ?? "xlsx";
  if (format !== "xlsx" && format !== "docx") {
    return NextResponse.json({ error: 'Invalid format. Must be "xlsx" or "docx".' }, { status: 400 });
  }

  // Not found and not allowed answer alike, so the route does not confirm
  // which program ids exist.
  const access = await getProgramAccess(id, auth.user);
  if (!access) return NextResponse.json({ error: "Program not found" }, { status: 404 });

  const rl = await rateLimit(`mentorship-program-export-${auth.user.id}`, 10, 60000);
  if (!rl.success) return NextResponse.json({ error: "Too many requests" }, { status: 429 });

  let data;
  try {
    data = await loadProgramData(id);
  } catch (err) {
    console.error("Mentorship program export error:", err);
    return NextResponse.json({ error: "Failed to build the export" }, { status: 500 });
  }
  if (!data) return NextResponse.json({ error: "Program not found" }, { status: 404 });

  const detail = access === "manage" ? "full" : "standard";
  const file =
    format === "xlsx" ? buildProgramWorkbook(data, detail) : await buildProgramDocx(data);

  logAudit({
    userId: auth.user.id,
    action: "mentorship_program.export",
    entityType: "mentorship_program",
    entityId: id,
    newValues: { format, detail },
  });

  return new NextResponse(new Uint8Array(file), {
    headers: {
      "Content-Type": CONTENT_TYPES[format],
      "Content-Disposition": `attachment; filename="${exportFileName(data.program.name, data.generatedAt, format)}"`,
      "Cache-Control": "no-store",
    },
  });
}
