"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { PageIntro } from "@/components/ui/page-intro";
import { Select, type SelectOption } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import GemsTabs from "@/components/layout/gems-tabs";
import { errorMessage, gemsFetch } from "@/lib/gems/client";
import { personName } from "./format";
import { courseOptions, matchState, needsMatching, suggestCourse, type MatchRow, type MatchState } from "./matching";
import { useGemsLookups } from "./use-gems-lookups";

// Say which LMS course a GEMS course is, and which LMS user a GEMS
// instructor is. The import links an event's course and instructor only
// when it can tell by itself (a product code, an email); this screen is
// for the rest. A match is applied to every event that uses it by the
// next import, and wins over what the import would work out by itself.

type Kind = "course" | "instructor";

interface Overview {
  courses: MatchRow[];
  instructors: MatchRow[];
}

const LOOKUPS = ["reference", "people"] as const;

const STATE_BADGE: Record<MatchState, { label: string; variant: "success" | "info" | "warning" | "outline" }> = {
  matched: { label: "Matched by hand", variant: "success" },
  linked: { label: "Linked by the import", variant: "info" },
  partly_linked: { label: "Partly linked", variant: "warning" },
  unmatched: { label: "Not matched", variant: "outline" },
};

const KIND_TEXT: Record<Kind, { heading: string; gems: string; lms: string; choose: string; none: string }> = {
  course: {
    heading: "Courses",
    gems: "GEMS course",
    lms: "LMS course",
    choose: "Choose a course",
    none: "No imported event has a GEMS course yet. They appear here after the next import.",
  },
  instructor: {
    heading: "Instructors",
    gems: "GEMS instructor",
    lms: "LMS user",
    choose: "Choose a person",
    none: "No imported event has a GEMS instructor yet.",
  },
};

const gemsLabel = (row: MatchRow) => [row.name ?? "(no name in GEMS)", row.code ? `(${row.code})` : ""].filter(Boolean).join(" ");

export default function MatchingAdmin() {
  const toast = useToast();
  const lookups = useGemsLookups(LOOKUPS);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [show, setShow] = useState<"needs" | "all">("needs");
  const [busy, setBusy] = useState(false);
  // The row whose match is being chosen, and the choice so far.
  const [editing, setEditing] = useState<{ kind: Kind; row: MatchRow } | null>(null);
  const [choice, setChoice] = useState("");
  const [find, setFind] = useState("");

  const load = useCallback(async () => {
    try {
      setOverview(await gemsFetch<Overview>("/api/gems/matches"));
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const options = useMemo<Record<Kind, SelectOption[]>>(
    () => ({
      course: courseOptions(lookups.courses),
      instructor: lookups.people.map((p) => ({ value: p.id, label: `${personName(p)} (${p.email})` })),
    }),
    [lookups.courses, lookups.people]
  );
  const labels = useMemo<Record<Kind, Map<string, string>>>(
    () => ({
      course: new Map(options.course.map((o) => [o.value, o.label])),
      instructor: new Map(options.instructor.map((o) => [o.value, o.label])),
    }),
    [options]
  );

  async function save(kind: Kind, row: MatchRow, targetId: string | null) {
    setBusy(true);
    try {
      await gemsFetch("/api/gems/matches", { method: "PUT", body: { kind, gems_id: row.gems_id, target_id: targetId } });
      toast.success(targetId === null ? "Match removed" : "Match saved");
      setEditing(null);
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function open(kind: Kind, row: MatchRow) {
    setEditing({ kind, row });
    setChoice(row.match_id ?? "");
    setFind("");
  }

  function section(kind: Kind, rows: MatchRow[]) {
    const text = KIND_TEXT[kind];
    const waiting = rows.filter(needsMatching);
    const shown = show === "needs" ? waiting : rows;
    return (
      <section className="mt-8" aria-label={text.heading}>
        <h2 className="text-lg font-semibold text-gray-900">{text.heading}</h2>
        <p className="mt-1 text-sm text-gray-600">
          {rows.length === 0
            ? text.none
            : `Still to match: ${waiting.length} of ${rows.length}. Matched or linked: ${rows.length - waiting.length}.`}
        </p>
        {shown.length > 0 && (
          <div className="mt-3 rounded-lg border border-gray-200 bg-white">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{text.gems}</TableHead>
                  <TableHead className="text-right">Events</TableHead>
                  <TableHead>{text.lms}</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((row) => {
                  const state = matchState(row);
                  // Offered only where there is still something to link.
                  const suggestion = kind === "course" && needsMatching(row) ? suggestCourse(row.name, lookups.courses) : null;
                  return (
                    <TableRow key={row.gems_id}>
                      <TableCell className="font-medium text-gray-900">{gemsLabel(row)}</TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        {row.events}
                        {state === "partly_linked" && <span className="text-gray-500">, {row.linked_events} linked</span>}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge size="sm" variant={STATE_BADGE[state].variant}>
                            {STATE_BADGE[state].label}
                          </Badge>
                          {row.match_id !== null && (
                            <span>{labels[kind].get(row.match_id) ?? `Not in the ${kind === "course" ? "course" : "staff"} list any more`}</span>
                          )}
                        </div>
                        {state === "matched" && row.linked_events < row.events && (
                          <p className="mt-1 text-xs text-gray-500">The next import applies this to its events.</p>
                        )}
                        {suggestion && (
                          <p className="mt-1 text-xs text-gray-600">
                            Same title in the LMS: {labels.course.get(suggestion.id) ?? suggestion.title}
                          </p>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        {suggestion && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="mr-2"
                            disabled={busy}
                            aria-label={`Use the suggested course for ${gemsLabel(row)}`}
                            onClick={() => save(kind, row, suggestion.id)}
                          >
                            Use suggestion
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          aria-label={`${state === "matched" ? "Change the match for" : "Match"} ${gemsLabel(row)}`}
                          onClick={() => open(kind, row)}
                        >
                          {state === "matched" ? "Change" : "Match"}
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    );
  }

  const wanted = find.trim().toLowerCase();
  const editingOptions = editing
    ? options[editing.kind].filter((o) => o.value === choice || wanted === "" || o.label.toLowerCase().includes(wanted))
    : [];

  return (
    <div>
      <GemsTabs />
      <PageIntro
        title="Match GEMS to the LMS"
        description="Say which LMS course each GEMS course is, and which LMS user each GEMS instructor is, so imported events link to them."
        actions={
          <Select
            label="Show"
            value={show}
            options={[
              { label: "Needs matching", value: "needs" },
              { label: "All", value: "all" },
            ]}
            onChange={(v) => setShow(v === "all" ? "all" : "needs")}
          />
        }
      />

      <ul className="mt-6 list-disc space-y-1 pl-5 text-sm text-gray-700">
        <li>
          A match is applied by the import, to every event that uses that course or instructor. The import runs each hour,
          or at once from the <Link href="/gems/import" className="text-primary-600 hover:underline">Import</Link> tab.
        </li>
        <li>A match made here wins over the link the import works out by itself (a GEMS product code, or an email).</li>
        <li>A course or instructor changed by hand on an event is left as it is.</li>
        <li>Removing a match returns its events to what the import works out by itself.</li>
      </ul>

      {loadError || lookups.error ? (
        <div className="mt-8">
          <EmptyState title="Could not load the matches" description={loadError ?? lookups.error ?? undefined} />
        </div>
      ) : overview === null ? (
        <p className="mt-8 text-sm text-gray-600" role="status">
          Loading…
        </p>
      ) : (
        <>
          {section("course", overview.courses)}
          {section("instructor", overview.instructors)}
        </>
      )}

      <Modal
        isOpen={editing !== null}
        onClose={() => setEditing(null)}
        title={editing ? `Match ${gemsLabel(editing.row)}` : undefined}
        footer={
          editing && (
            <>
              {editing.row.match_id !== null && (
                <Button variant="outline-destructive" disabled={busy} onClick={() => save(editing.kind, editing.row, null)}>
                  Remove match
                </Button>
              )}
              <Button variant="outline" onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button
                loading={busy}
                disabled={choice === "" || choice === editing.row.match_id}
                onClick={() => save(editing.kind, editing.row, choice)}
              >
                Save match
              </Button>
            </>
          )
        }
      >
        {editing && (
          <div className="space-y-4">
            <p className="text-sm text-gray-600">
              {editing.row.events} {editing.row.events === 1 ? "event uses" : "events use"} this {KIND_TEXT[editing.kind].gems}.
            </p>
            <Input
              label={editing.kind === "course" ? "Find a course" : "Find a person"}
              value={find}
              onChange={(e) => setFind(e.target.value)}
              helperText={`${editingOptions.length} of ${options[editing.kind].length} shown`}
            />
            <Select
              label={KIND_TEXT[editing.kind].lms}
              placeholder={KIND_TEXT[editing.kind].choose}
              value={choice}
              options={editingOptions}
              onChange={setChoice}
            />
            {editing.kind === "instructor" && (
              <p className="text-xs text-gray-500">
                Only active LMS staff are listed. An instructor with no LMS account cannot be matched until they have one.
              </p>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
