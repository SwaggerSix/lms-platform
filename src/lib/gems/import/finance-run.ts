import { createServiceClient } from "@/lib/supabase/service";
import { mapEventExpenseLines, mapEventFinancials } from "./finance-mapping";

// ─────────────────────────────────────────────────────────────────
// GEMS finance import (Phase 3a): promote each imported event's money
// out of the raw mirror into gems_event_financials and
// gems_event_expense_lines.
//
// Reads only the mirror (never GEMS itself) and is idempotent. It runs as
// an optional final step of the main import, and only when the GEMS
// integration's config has finance_import_enabled: true — off by default,
// so no billing data is promoted into structured tables until a GEMS
// administrator turns it on. A dry run writes nothing.
//
// Nothing here is computed: totals and profit stay out until finance has
// agreed the formulas (see the migration header). Stale expense lines
// (a line GEMS later empties) are not pruned yet.
// ─────────────────────────────────────────────────────────────────

type Service = ReturnType<typeof createServiceClient>;

export interface FinanceStats {
  /** Whether finance_import_enabled was on; false means this step did nothing. */
  enabled: boolean;
  events_with_data: number;
  financials_upserted: number;
  lines_upserted: number;
  skipped: number;
}

export function emptyFinanceStats(enabled: boolean): FinanceStats {
  return { enabled, events_with_data: 0, financials_upserted: 0, lines_upserted: 0, skipped: 0 };
}

/** Rows per read, PostgREST's usual ceiling for one response. */
const PAGE = 1000;

export interface FinanceImportArgs {
  service: Service;
  integrationId: string;
  /** GEMS event id → LMS event id, for events already in the LMS. */
  eventIds: ReadonlyMap<number, string>;
  dryRun: boolean;
  /** Stop writing once past this time (shared with the main import's budget). */
  deadline: number;
  note: (issue: string) => void;
}

export async function importEventFinance(args: FinanceImportArgs): Promise<FinanceStats> {
  const { service, integrationId, eventIds, dryRun, deadline, note } = args;
  const stats = emptyFinanceStats(true);
  const nowIso = new Date().toISOString();

  for (let from = 0; ; from += PAGE) {
    const { data, error } = await service
      .from("gems_mirror_records")
      .select("gems_id, payload, missing_since")
      .eq("integration_id", integrationId)
      .eq("entity", "TrainingEvent")
      .order("gems_id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Reading mirrored events for finance: ${error.message}`);
    const rows = (data ?? []) as Array<{
      gems_id: string;
      payload: Record<string, unknown>;
      missing_since: string | null;
    }>;

    for (const row of rows) {
      if (row.missing_since !== null) continue;
      const gemsId = Number(row.gems_id);
      if (!Number.isInteger(gemsId)) continue;
      const eventId = eventIds.get(gemsId) ?? null;
      // Only events already imported, and not a dry-run stand-in id.
      if (eventId === null || eventId.startsWith("dry-run:")) continue;

      const financials = mapEventFinancials(row.payload);
      const lines = mapEventExpenseLines(row.payload);
      if (financials === null && lines.length === 0) continue;
      stats.events_with_data++;

      if (Date.now() > deadline) {
        note("Out of time importing GEMS finance; run the import again to carry on");
        return stats;
      }

      if (dryRun) {
        if (financials !== null) stats.financials_upserted++;
        stats.lines_upserted += lines.length;
        continue;
      }

      if (financials !== null) {
        const { error: fe } = await service
          .from("gems_event_financials")
          .upsert({ event_id: eventId, ...financials, source: "gems", imported_at: nowIso }, { onConflict: "event_id" });
        if (fe) {
          stats.skipped++;
          note(`Event (GEMS id ${gemsId}): its financial snapshot was not saved: ${fe.message}`);
        } else {
          stats.financials_upserted++;
        }
      }

      if (lines.length > 0) {
        const { error: le } = await service
          .from("gems_event_expense_lines")
          .upsert(
            lines.map((l) => ({ event_id: eventId, ...l, source: "gems" })),
            { onConflict: "event_id,line_code" }
          );
        if (le) {
          stats.skipped++;
          note(`Event (GEMS id ${gemsId}): its expense lines were not saved: ${le.message}`);
        } else {
          stats.lines_upserted += lines.length;
        }
      }
    }

    if (rows.length < PAGE) break;
  }

  return stats;
}
