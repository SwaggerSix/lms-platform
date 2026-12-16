"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageIntro } from "@/components/ui/page-intro";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import GemsTabs from "@/components/layout/gems-tabs";
import { errorMessage, gemsFetch } from "@/lib/gems/client";
import type { GemsComparison, ListedDifference, TypeComparison } from "@/lib/gems/import/compare";
import { GEMS_PERMISSION_LABELS } from "@/lib/gems/permissions";
import { KIND_TEXT, fieldLabel, freshnessWarnings } from "./comparison";
import { formatDateTime } from "./format";
import { RECORD_TYPES } from "./import-admin";

// How far the LMS's GEMS records agree with GEMS, for the time both are
// in use. The Import screen says what a run did; this says where the two
// systems stand now, including fields edited in the LMS alone (which the
// import leaves as they are without reporting them) and how recently
// GEMS was last read.

const COUNT_COLUMNS: Array<{ key: keyof TypeComparison; label: string }> = [
  { key: "in_gems", label: "In GEMS" },
  { key: "in_both", label: "In both" },
  { key: "same", label: "Agree" },
  { key: "differ", label: "Differ" },
  { key: "to_import", label: "Waiting for import" },
  { key: "refused", label: "Refused" },
  { key: "blank", label: "Blank in GEMS" },
  { key: "gone", label: "Gone from GEMS" },
  { key: "made_in_lms", label: "Made in the LMS" },
];

/** Counts that mean the two systems are apart, shown in amber when not zero. */
const APART: ReadonlySet<keyof TypeComparison> = new Set(["differ", "to_import", "refused", "gone"]);

const value = (v: string | null) => (v === null ? <span className="text-gray-500">(empty)</span> : v);

function recordCell(d: ListedDifference) {
  // Only events have a page of their own; the other records open from their lists.
  return d.target === "event" ? (
    <Link href={`/gems/events/${d.record_id}`} className="text-primary-600 hover:underline">
      {d.label}
    </Link>
  ) : (
    d.label
  );
}

export default function ComparisonAdmin() {
  const [comparison, setComparison] = useState<GemsComparison | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setComparison(await gemsFetch<GemsComparison>("/api/gems/comparison"));
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const warnings = comparison ? freshnessWarnings(comparison.freshness, new Date(comparison.compared_at)) : [];
  const f = comparison?.freshness;

  return (
    <div>
      <GemsTabs />
      <PageIntro
        title="Compare GEMS and the LMS"
        description="Where the LMS's GEMS records agree with GEMS and where they differ, while both systems are in use."
        actions={
          <Button variant="outline" loading={loading} onClick={load}>
            Compare again
          </Button>
        }
      />

      {loadError ? (
        <div className="mt-8">
          <EmptyState title="Could not compare GEMS and the LMS" description={loadError} />
        </div>
      ) : comparison === null || f === undefined ? (
        <p className="mt-8 text-sm text-gray-600" role="status">
          Comparing… this reads every record and can take a minute.
        </p>
      ) : (
        <>
          <p className="mt-6 text-sm text-gray-600">Compared {formatDateTime(comparison.compared_at)}.</p>
          {comparison.status === "partial" && (
            <p className="mt-2 text-sm text-amber-700" role="alert">
              The comparison ran out of time before it finished, so the counts below are short. Compare again.
            </p>
          )}

          <section className="mt-8" aria-label="The copy of GEMS">
            <h2 className="text-lg font-semibold text-gray-900">The copy of GEMS</h2>
            <p className="mt-1 text-sm text-gray-600">
              The LMS is compared with its own copy of GEMS, read from GEMS every hour. The comparison is only as current as
              that copy.
            </p>
            <dl className="mt-3 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-gray-500">GEMS last read</dt>
                <dd className="text-gray-900">{f.last_mirror_run ? formatDateTime(f.last_mirror_run.started_at) : "Never"}</dd>
              </div>
              <div>
                <dt className="text-gray-500">Import last ran</dt>
                <dd className="text-gray-900">{f.last_import_run ? formatDateTime(f.last_import_run.started_at) : "Never"}</dd>
              </div>
              <div>
                <dt className="text-gray-500">All GEMS events read since</dt>
                <dd className="text-gray-900">{f.oldest_event_read_at ? formatDateTime(f.oldest_event_read_at) : "No events yet"}</dd>
              </div>
              <div>
                <dt className="text-gray-500">Catch-up through past events</dt>
                <dd className="text-gray-900">
                  {f.catch_up_position === null
                    ? "Not started"
                    : `${f.catch_up_stalled ? "Stopped" : "Moving"}, at GEMS event id ${f.catch_up_position}`}
                </dd>
              </div>
            </dl>
            {warnings.length === 0 ? (
              <p className="mt-3 text-sm text-gray-600">The copy is being kept up to date.</p>
            ) : (
              <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-amber-700" aria-label="Needs attention">
                {warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
          </section>

          <section className="mt-8" aria-label="Records">
            <h2 className="text-lg font-semibold text-gray-900">Records</h2>
            <div className="mt-3 rounded-lg border border-gray-200 bg-white">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Record type</TableHead>
                    {COUNT_COLUMNS.map((c) => (
                      <TableHead key={c.key} className="text-right">
                        {c.label}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {RECORD_TYPES.map(({ key, label }) => {
                    const counts = comparison.types[key as keyof typeof comparison.types];
                    if (!counts) return null;
                    return (
                      <TableRow key={key}>
                        <TableCell className="font-medium text-gray-900">{label}</TableCell>
                        {COUNT_COLUMNS.map((c) => (
                          <TableCell
                            key={c.key}
                            className={`text-right ${APART.has(c.key) && counts[c.key] > 0 ? "font-medium text-amber-700" : ""}`}
                          >
                            {counts[c.key]}
                          </TableCell>
                        ))}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-gray-600">
              <li>Only the fields the import carries are compared. Money and purchase orders are not among them.</li>
              <li>
                Refused records are in GEMS and cannot be brought in as they are. The{" "}
                <Link href="/gems/import" className="text-primary-600 hover:underline">
                  Import
                </Link>{" "}
                tab lists each one and why.
              </li>
              <li>
                Blank records are in GEMS with nothing to tell them by: for an event, no code, status, course or customer.
                They are not brought in.
              </li>
            </ul>
          </section>

          <section className="mt-8" aria-label="Differing fields">
            <h2 className="text-lg font-semibold text-gray-900">Differing fields</h2>
            {comparison.differences.length === 0 ? (
              <p className="mt-1 text-sm text-gray-600">
                Every record that is in both systems agrees with GEMS on every imported field.
              </p>
            ) : (
              <>
                {!comparison.values_shown && (
                  <p className="mt-1 text-sm text-gray-600">
                    The values are shown only to someone who may also open GEMS records (
                    {GEMS_PERMISSION_LABELS["gems.schedule"].label} or {GEMS_PERMISSION_LABELS["gems.finance.view"].label}). The{" "}
                    <Link href="/gems/access" className="text-primary-600 hover:underline">
                      Access
                    </Link>{" "}
                    tab grants that.
                  </p>
                )}
                <div className="mt-3 rounded-lg border border-gray-200 bg-white">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Record</TableHead>
                        <TableHead>Field</TableHead>
                        <TableHead>In GEMS</TableHead>
                        <TableHead>In the LMS</TableHead>
                        <TableHead>What happens</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {comparison.differences.map((d) => (
                        <TableRow key={`${d.target}:${d.record_id}:${d.column}`}>
                          <TableCell className="whitespace-nowrap font-medium text-gray-900">{recordCell(d)}</TableCell>
                          <TableCell className="whitespace-nowrap">{fieldLabel(d.column)}</TableCell>
                          {d.link ? (
                            <TableCell colSpan={2} className="text-gray-600">
                              Each system links this to a different record.
                            </TableCell>
                          ) : !comparison.values_shown ? (
                            <TableCell colSpan={2} className="text-gray-600">
                              Not shown.
                            </TableCell>
                          ) : (
                            <>
                              <TableCell className="break-words">{value(d.gems)}</TableCell>
                              <TableCell className="break-words">{value(d.lms)}</TableCell>
                            </>
                          )}
                          <TableCell className="min-w-56 text-gray-600">{KIND_TEXT[d.kind]}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
                {comparison.differences_not_listed > 0 && (
                  <p className="mt-3 text-sm text-gray-600">
                    {comparison.differences_not_listed} more differing {comparison.differences_not_listed === 1 ? "field is" : "fields are"}{" "}
                    not listed.
                  </p>
                )}
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}
