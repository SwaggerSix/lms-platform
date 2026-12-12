import Link from "next/link";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "./format";

// ─────────────────────────────────────────────────────────────────
// The LMS class sessions linked to one training event, with how many
// people are on each session's roster and how many attended.
//
// A session is linked automatically when the ILT sync has made one from
// the same GEMS event (see gems_link_event_sessions in the migrations).
// This screen shows counts only. Learners' names stay on the admin class
// session pages, which only LMS administrators can open.
// ─────────────────────────────────────────────────────────────────

export interface ClassSession {
  ilt_session_id: string;
  title: string;
  session_date: string;
  start_time: string | null;
  end_time: string | null;
  timezone: string | null;
  status: string;
  course_id: string | null;
  course_title: string | null;
  on_roster: number;
  attended: number;
  absent: number;
}

const STATUS: Record<string, { label: string; variant: BadgeProps["variant"] }> = {
  scheduled: { label: "Scheduled", variant: "success" },
  in_progress: { label: "In progress", variant: "info" },
  completed: { label: "Completed", variant: "outline" },
  cancelled: { label: "Cancelled", variant: "danger" },
};

/** "09:00 – 17:00 America/New_York", from the database's "09:00:00" times. */
export function sessionTimes(session: Pick<ClassSession, "start_time" | "end_time" | "timezone">): string {
  const times = [session.start_time, session.end_time].filter(Boolean).map((t) => t!.slice(0, 5));
  return [times.join(" – "), times.length > 0 ? session.timezone : null].filter(Boolean).join(" ");
}

interface Props {
  sessions: ClassSession[];
  /** The event's own LMS course, to point out a session filed under another. */
  eventCourseId: string | null;
  expectedStudents: number | null;
  /** LMS administrators get a link to the pages that hold the rosters. */
  canOpenRosters: boolean;
}

export default function EventClassSessions({ sessions, eventCourseId, expectedStudents, canOpenRosters }: Props) {
  if (sessions.length === 0) {
    return (
      <p className="pt-4 text-sm text-gray-600">
        No LMS class session is linked to this event yet. One is linked automatically, within the hour, once the
        class sync has made a session from the same GEMS event.
      </p>
    );
  }

  // No total across sessions: the days of one event share their students,
  // and counts alone cannot tell the same person on two rosters apart.
  return (
    <div className="pt-4">
      {expectedStudents !== null && <p className="text-sm text-gray-600">Expected students: {expectedStudents}.</p>}
      <div className="mt-3 rounded-lg border border-gray-200 bg-white">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>Time</TableHead>
              <TableHead>Class session</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">On roster</TableHead>
              <TableHead className="text-right">Attended</TableHead>
              <TableHead className="text-right">Absent</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sessions.map((s) => {
              const status = STATUS[s.status] ?? { label: s.status, variant: "outline" as const };
              const otherCourse = eventCourseId !== null && s.course_id !== null && s.course_id !== eventCourseId;
              return (
                <TableRow key={s.ilt_session_id}>
                  <TableCell className="whitespace-nowrap">{formatDate(s.session_date)}</TableCell>
                  <TableCell className="whitespace-nowrap">{sessionTimes(s)}</TableCell>
                  {/* A floor on the width: on a phone the table scrolls sideways instead of stacking the title a word a line. */}
                  <TableCell className="min-w-56">
                    <span className="font-medium text-gray-900">{s.title}</span>
                    {s.course_title && <span className="block text-gray-600">Course: {s.course_title}</span>}
                    {otherCourse && (
                      <span className="block text-amber-700">
                        This session is under a different LMS course from the event.
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge size="sm" variant={status.variant}>
                      {status.label}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">{s.on_roster}</TableCell>
                  <TableCell className="text-right">{s.attended}</TableCell>
                  <TableCell className="text-right">{s.absent}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <p className="mt-2 text-xs text-gray-500">
        Counts come from the class roster and LMS registrations. A person on both is counted once. Names are kept on
        the class session pages
        {canOpenRosters ? (
          <>
            :{" "}
            <Link href="/admin/ilt-sessions" className="text-primary-600 hover:underline">
              open class sessions
            </Link>
            .
          </>
        ) : (
          ", which LMS administrators can open."
        )}
      </p>
    </div>
  );
}
