import { Download, CalendarCheck, CheckCircle2 } from "lucide-react";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageIntro } from "@/components/ui/page-intro";
import { StatCard } from "@/components/ui/stat-card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { MATCH_STATUS_LABELS, type MatchStatus } from "@/lib/mentorship/program-report";
import type { ProgramData, ProgramPair } from "@/lib/mentorship/program-data";
import MatchStatusActions from "./match-status-actions";

// One program's report: the counts a sponsor asks for, the pairs that are not
// meeting, and every match with how often it meets. Staff and viewers see the
// same page; only staff get the controls that change a match (`canManage`).

const STATUS_VARIANT: Record<MatchStatus, NonNullable<BadgeProps["variant"]>> = {
  pending: "warning",
  matched: "info",
  active: "success",
  inactive: "warning",
  terminated: "danger",
  completed: "default",
  cancelled: "outline",
};

function day(value: string | null | undefined): string {
  if (!value) return "";
  // Program dates are plain dates; timestamps are shown as their UTC date so
  // the page and the export agree whoever opens them.
  const d = new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
  return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

function statusLabel(status: string): string {
  return MATCH_STATUS_LABELS[status as MatchStatus] ?? status;
}

function pairLabel(p: ProgramPair): string {
  return `${p.match.mentee.name} and ${p.match.mentor?.name ?? "no mentor yet"}`;
}

function programDates(start: string | null, end: string | null): string | null {
  if (!start && !end) return null;
  return `${day(start) || "No start date"} to ${day(end) || "no end date"}`;
}

export default function ProgramDashboard({
  data,
  canManage,
}: {
  data: ProgramData;
  canManage: boolean;
}) {
  const { program, summary, pairs } = data;
  const notMeeting = pairs.filter((p) => p.activity.notMeeting);
  const exportHref = (format: "xlsx" | "docx") =>
    `/api/mentorship/programs/${program.id}/export?format=${format}`;

  const description = [program.sponsor, programDates(program.start_date, program.end_date)]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="mx-auto max-w-7xl space-y-8 px-4 py-8 sm:px-6 lg:px-8">
      <PageIntro
        title={program.name}
        description={description || "Mentorship program report"}
        actions={
          <>
            {/* Button is a client component; its style helper cannot be called
                from this server component, so the links go through asChild. */}
            <Button asChild variant="outline">
              <a href={exportHref("xlsx")}>
                <Download className="h-4 w-4" aria-hidden="true" />
                Export to Excel
              </a>
            </Button>
            <Button asChild variant="outline">
              <a href={exportHref("docx")}>
                <Download className="h-4 w-4" aria-hidden="true" />
                Export to Word
              </a>
            </Button>
          </>
        }
      />

      <section aria-labelledby="program-summary">
        <h2 id="program-summary" className="mb-3 text-base font-semibold text-gray-900">
          Summary
        </h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard title="Mentors" value={summary.mentors} />
          <StatCard title="Mentees" value={summary.mentees} />
          <StatCard title="Active matches" value={summary.matchesByStatus.active} />
          <StatCard title="Inactive matches" value={summary.matchesByStatus.inactive} />
          <StatCard title="Terminated matches" value={summary.matchesByStatus.terminated} />
          <StatCard title="Completed matches" value={summary.matchesByStatus.completed} />
          <StatCard title="Sessions completed" value={summary.sessionsCompleted} />
          <StatCard
            title="Sessions per 30 days, active pairs"
            value={summary.avgSessionsPerMonth === null ? "No data yet" : summary.avgSessionsPerMonth.toFixed(1)}
          />
        </div>
        {(summary.matchesByStatus.pending > 0 || summary.matchesByStatus.matched > 0) && (
          <p className="mt-3 text-sm text-gray-600">
            {summary.matchesByStatus.pending} waiting for a mentor, {summary.matchesByStatus.matched} waiting
            for the mentor to accept.
          </p>
        )}
      </section>

      <section aria-labelledby="program-not-meeting">
        <h2 id="program-not-meeting" className="text-base font-semibold text-gray-900">
          Pairs not meeting
        </h2>
        <p className="mb-3 mt-1 text-sm text-gray-600">
          Active pairs with no completed session in the last {program.inactivity_days} days and none booked.
        </p>
        {notMeeting.length === 0 ? (
          <div className="flex items-center gap-2 rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-700">
            <CheckCircle2 className="h-5 w-5 text-green-600" aria-hidden="true" />
            Every active pair has met recently or has a session booked.
          </div>
        ) : (
          <div className="rounded-lg border border-amber-300 bg-white">
            <Table>
              <caption className="sr-only">Active pairs flagged as not meeting</caption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Mentee</TableHead>
                  <TableHead scope="col">Mentor</TableHead>
                  <TableHead scope="col">Days since last contact</TableHead>
                  <TableHead scope="col">Last session</TableHead>
                  <TableHead scope="col">Sessions completed</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {notMeeting.map((p) => (
                  <TableRow key={p.match.id}>
                    <TableCell className="font-medium text-gray-900">{p.match.mentee.name}</TableCell>
                    <TableCell>{p.match.mentor?.name}</TableCell>
                    <TableCell>{p.activity.daysSinceLastContact}</TableCell>
                    <TableCell>{day(p.activity.lastSessionAt) || "None yet"}</TableCell>
                    <TableCell>{p.activity.completedSessions}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <section aria-labelledby="program-matches">
        <h2 id="program-matches" className="mb-3 text-base font-semibold text-gray-900">
          All matches
        </h2>
        {pairs.length === 0 ? (
          <p className="rounded-lg border border-dashed border-gray-300 bg-gray-50 p-6 text-center text-sm text-gray-600">
            No matches in this program yet.
          </p>
        ) : (
          <div className="rounded-lg border border-gray-200 bg-white">
            <Table>
              <caption className="sr-only">Every match in the program, with status and meeting frequency</caption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Mentee</TableHead>
                  <TableHead scope="col">Mentor</TableHead>
                  <TableHead scope="col">Status</TableHead>
                  <TableHead scope="col">Matched</TableHead>
                  <TableHead scope="col">Sessions completed</TableHead>
                  <TableHead scope="col">Sessions per 30 days</TableHead>
                  <TableHead scope="col">Last session</TableHead>
                  <TableHead scope="col">Next session</TableHead>
                  {canManage && (
                    <TableHead scope="col" className="text-right">
                      Actions
                    </TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {pairs.map((p) => (
                  <TableRow key={p.match.id}>
                    <TableCell className="font-medium text-gray-900">{p.match.mentee.name}</TableCell>
                    <TableCell>{p.match.mentor?.name ?? "Not matched yet"}</TableCell>
                    <TableCell>
                      <Badge variant={STATUS_VARIANT[p.match.status as MatchStatus] ?? "outline"} size="sm">
                        {statusLabel(p.match.status)}
                      </Badge>
                      {p.activity.notMeeting && (
                        <Badge variant="warning" size="sm" className="ml-1">
                          Not meeting
                        </Badge>
                      )}
                      {p.match.status_reason && (
                        <p className="mt-1 max-w-xs text-xs text-gray-600">{p.match.status_reason}</p>
                      )}
                    </TableCell>
                    <TableCell>{day(p.match.matched_at)}</TableCell>
                    <TableCell>{p.activity.completedSessions}</TableCell>
                    <TableCell>
                      {p.activity.sessionsPerMonth === null ? "" : p.activity.sessionsPerMonth.toFixed(1)}
                    </TableCell>
                    <TableCell>{day(p.activity.lastSessionAt)}</TableCell>
                    <TableCell>
                      {p.activity.nextSessionAt && (
                        <span className="inline-flex items-center gap-1">
                          <CalendarCheck className="h-4 w-4 text-gray-500" aria-hidden="true" />
                          {day(p.activity.nextSessionAt)}
                        </span>
                      )}
                    </TableCell>
                    {canManage && (
                      <TableCell>
                        <MatchStatusActions
                          matchId={p.match.id}
                          status={p.match.status}
                          pairLabel={pairLabel(p)}
                        />
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <p className="text-xs text-gray-600">
        Report generated {day(data.generatedAt)}. Messages between a pair and their session notes are private
        to the pair and are not part of this report or its exports.
      </p>
    </div>
  );
}
