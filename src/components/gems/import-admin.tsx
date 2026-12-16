"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Modal } from "@/components/ui/modal";
import { PageIntro } from "@/components/ui/page-intro";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import GemsTabs from "@/components/layout/gems-tabs";
import { errorMessage, gemsFetch } from "@/lib/gems/client";
import { formatDateTime } from "./format";

// Bring GEMS's records into the LMS from the read-only mirror. "Preview"
// works out what a run would do and writes nothing; "Run import" does it.
// A run can be repeated at any time: it adds what is new, follows changes
// made in GEMS, and leaves alone anything that was changed in the LMS.

interface Stats {
  in_gems: number;
  created: number;
  updated: number;
  unchanged: number;
  kept_lms: number;
  skipped: number;
  /** Records with nothing filled in in GEMS. Runs before this was counted do not have it. */
  blank?: number;
  gone: number;
}

interface ImportResult {
  run_id: string | null;
  dry_run: boolean;
  status: "completed" | "partial" | "failed" | "skipped";
  reason?: string;
  stats: Record<string, Stats>;
  /** Class sessions linked to their event by this run (or that a run would link). */
  sessions_linked: number;
  issues: string[];
  issues_not_listed: number;
}

interface PastRun {
  id: string;
  /** Started by the hourly schedule rather than by a person. */
  scheduled: boolean;
  started_at: string;
  completed_at: string | null;
  status: string;
  stats: Record<string, Stats>;
  issues: string[];
}

interface Overview {
  runs: PastRun[];
  last_mirror_run: { started_at: string; completed_at: string | null; status: string } | null;
  /** Whether the hourly import is turned on; null when it cannot be told. */
  schedule_enabled: boolean | null;
}

/** The imported record types, in the order they are imported. Shared with the Compare screen. */
export const RECORD_TYPES: Array<{ key: string; label: string }> = [
  { key: "division", label: "Divisions" },
  { key: "customer", label: "Customers" },
  { key: "customer_division", label: "Customer divisions" },
  { key: "location", label: "Locations" },
  { key: "contact", label: "Contacts" },
  { key: "event", label: "Training events" },
];

const STATUS_BADGE: Record<string, { label: string; variant: "success" | "warning" | "danger" | "outline" }> = {
  completed: { label: "Completed", variant: "success" },
  partial: { label: "Stopped early", variant: "warning" },
  failed: { label: "Failed", variant: "danger" },
  skipped: { label: "Did not run", variant: "outline" },
  running: { label: "Running", variant: "outline" },
};

function StatusBadge({ status }: { status: string }) {
  const badge = STATUS_BADGE[status] ?? { label: status, variant: "outline" as const };
  return (
    <Badge size="sm" variant={badge.variant}>
      {badge.label}
    </Badge>
  );
}

function total(stats: Record<string, Stats>, field: keyof Stats): number {
  return RECORD_TYPES.reduce((sum, t) => sum + (stats[t.key]?.[field] ?? 0), 0);
}

export default function ImportAdmin() {
  const toast = useToast();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"preview" | "run" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);

  const load = useCallback(async () => {
    try {
      setOverview(await gemsFetch<Overview>("/api/gems/import"));
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function start(dryRun: boolean) {
    setBusy(dryRun ? "preview" : "run");
    setConfirming(false);
    try {
      const r = await gemsFetch<ImportResult>("/api/gems/import", { method: "POST", body: { dry_run: dryRun } });
      setResult(r);
      if (r.status === "skipped") toast.error(r.reason ?? "The import did not run");
      else if (!dryRun) toast.success(r.status === "completed" ? "Import finished" : "Import stopped early");
      if (!dryRun) await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const mirror = overview?.last_mirror_run ?? null;

  return (
    <div>
      <GemsTabs />
      <PageIntro
        title="Import from GEMS"
        description="Copies customers, locations, contacts and training events from the LMS's read-only copy of GEMS. Nothing is ever written to GEMS."
        actions={
          <>
            <Button variant="outline" onClick={() => start(true)} loading={busy === "preview"} disabled={busy !== null}>
              Preview
            </Button>
            <Button onClick={() => setConfirming(true)} loading={busy === "run"} disabled={busy !== null}>
              Run import
            </Button>
          </>
        }
      />

      <ul className="mt-6 list-disc space-y-1 pl-5 text-sm text-gray-700">
        <li>A record GEMS has and the LMS does not is created.</li>
        <li>A record already imported follows later changes made in GEMS.</li>
        <li>A field changed in the LMS is never overwritten. If GEMS changes it too, the LMS value is kept and listed below.</li>
        <li>Money, purchase orders and invoices are not imported yet.</li>
      </ul>
      <p className="mt-3 text-sm text-gray-600">
        {mirror
          ? `GEMS was last copied ${formatDateTime(mirror.started_at)}. The import uses that copy.`
          : "GEMS has not been copied into the LMS yet, so there is nothing to import."}
      </p>
      {overview && overview.schedule_enabled !== null && (
        <p className="mt-1 text-sm text-gray-600">
          {overview.schedule_enabled
            ? "The hourly import is on: the import also runs by itself each hour, after GEMS is copied."
            : "The hourly import is off: the import runs only when it is started here."}
        </p>
      )}

      {result && result.status !== "skipped" && (
        <section className="mt-8" aria-label="Result">
          <div className="flex items-center gap-3">
            <h2 className="text-lg font-semibold text-gray-900">
              {result.dry_run ? "Preview: what a run would do" : "This run"}
            </h2>
            <StatusBadge status={result.status} />
          </div>
          {result.dry_run && <p className="mt-1 text-sm text-gray-600">Nothing was changed.</p>}
          <div className="mt-3 rounded-lg border border-gray-200 bg-white">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Records</TableHead>
                  <TableHead className="text-right">In GEMS</TableHead>
                  <TableHead className="text-right">{result.dry_run ? "To create" : "Created"}</TableHead>
                  <TableHead className="text-right">{result.dry_run ? "To update" : "Updated"}</TableHead>
                  <TableHead className="text-right">No change</TableHead>
                  <TableHead className="text-right">LMS edit kept</TableHead>
                  <TableHead className="text-right">Skipped</TableHead>
                  <TableHead className="text-right">Blank in GEMS</TableHead>
                  <TableHead className="text-right">Gone from GEMS</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {RECORD_TYPES.map((t) => {
                  const s = result.stats[t.key];
                  return (
                    <TableRow key={t.key}>
                      <TableCell className="font-medium text-gray-900">{t.label}</TableCell>
                      <TableCell className="text-right">{s?.in_gems ?? 0}</TableCell>
                      <TableCell className="text-right">{s?.created ?? 0}</TableCell>
                      <TableCell className="text-right">{s?.updated ?? 0}</TableCell>
                      <TableCell className="text-right">{s?.unchanged ?? 0}</TableCell>
                      <TableCell className="text-right">{s?.kept_lms ?? 0}</TableCell>
                      <TableCell className="text-right">{s?.skipped ?? 0}</TableCell>
                      <TableCell className="text-right">{s?.blank ?? 0}</TableCell>
                      <TableCell className="text-right">{s?.gone ?? 0}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          {result.sessions_linked > 0 && (
            <p className="mt-3 text-sm text-gray-600">
              {result.dry_run ? "Class sessions to link to their event" : "Class sessions linked to their event"}:{" "}
              {result.sessions_linked}.
            </p>
          )}

          {result.issues.length > 0 && (
            <>
              <h3 className="mt-6 text-sm font-semibold text-gray-900">
                To look at ({result.issues.length + result.issues_not_listed})
              </h3>
              <ul className="mt-2 max-h-80 list-disc space-y-1 overflow-y-auto rounded-lg border border-gray-200 bg-white py-3 pl-8 pr-4 text-sm text-gray-700">
                {result.issues.map((issue, i) => (
                  <li key={i}>{issue}</li>
                ))}
              </ul>
              {result.issues_not_listed > 0 && (
                <p className="mt-2 text-sm text-gray-600">and {result.issues_not_listed} more that are not listed.</p>
              )}
            </>
          )}
        </section>
      )}

      <section className="mt-8" aria-label="Earlier runs">
        <h2 className="text-lg font-semibold text-gray-900">Earlier runs</h2>
        <div className="mt-3 rounded-lg border border-gray-200 bg-white">
          {loadError ? (
            <EmptyState title="Could not load earlier runs" description={loadError} />
          ) : !overview || overview.runs.length === 0 ? (
            <EmptyState title="The import has not been run yet" description="Preview first to see what a run would do." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Started</TableHead>
                  <TableHead>Started by</TableHead>
                  <TableHead>Result</TableHead>
                  <TableHead className="text-right">Created</TableHead>
                  <TableHead className="text-right">Updated</TableHead>
                  <TableHead className="text-right">LMS edit kept</TableHead>
                  <TableHead className="text-right">Skipped</TableHead>
                  <TableHead className="text-right">To look at</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {overview.runs.map((run) => (
                  <TableRow key={run.id}>
                    <TableCell className="whitespace-nowrap">{formatDateTime(run.started_at)}</TableCell>
                    <TableCell>{run.scheduled ? "Schedule" : "A person"}</TableCell>
                    <TableCell>
                      <StatusBadge status={run.status} />
                    </TableCell>
                    <TableCell className="text-right">{total(run.stats, "created")}</TableCell>
                    <TableCell className="text-right">{total(run.stats, "updated")}</TableCell>
                    <TableCell className="text-right">{total(run.stats, "kept_lms")}</TableCell>
                    <TableCell className="text-right">{total(run.stats, "skipped")}</TableCell>
                    <TableCell className="text-right">{run.issues.length}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      </section>

      <Modal
        isOpen={confirming}
        onClose={() => setConfirming(false)}
        title="Run the import?"
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button onClick={() => start(false)}>Run import</Button>
          </>
        }
      >
        <p className="text-sm text-gray-700">
          This creates and updates GEMS records in the LMS from the latest copy of GEMS. Everyone with GEMS access
          will see them. Changes made in the LMS are kept. Nothing is written to GEMS.
        </p>
      </Modal>
    </div>
  );
}
