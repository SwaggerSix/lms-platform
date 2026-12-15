import * as XLSX from "xlsx";
import {
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import { MATCH_STATUSES, MATCH_STATUS_LABELS, type MatchStatus } from "./program-report";
import type { ProgramData, ProgramPair } from "./program-data";

// A program's data as files a sponsor can open and edit: an Excel workbook
// with one sheet per kind of record, and a Word summary. Neither is
// password-protected, and neither is a PDF.
//
// `detail` decides how much goes in:
//   "full"     for program staff: everything in the report, including the
//              wording of each pair's goals and the written comments on
//              evaluations.
//   "standard" for a viewer: the same sheets, with goals as counts and
//              evaluations as their scored answers only. A pair's own words
//              are theirs unless staff hand them over.
// Messages and session notes are in neither (see program-data).

export type ExportDetail = "full" | "standard";

type Cell = string | number;

function date(value: string | null | undefined): string {
  return value ? value.slice(0, 10) : "";
}

function yesNo(value: boolean | null | undefined): string {
  return value === true ? "Yes" : value === false ? "No" : "";
}

function statusLabel(status: string): string {
  return MATCH_STATUS_LABELS[status as MatchStatus] ?? status;
}

function num(value: number | null): Cell {
  return value === null ? "" : value;
}

export function summaryRows(data: ProgramData): Cell[][] {
  const { program, summary } = data;
  return [
    ["Program", program.name],
    ["Sponsor", program.sponsor ?? ""],
    ["Program status", program.status],
    ["Start date", date(program.start_date)],
    ["End date", date(program.end_date)],
    ["Report generated (UTC)", data.generatedAt.replace("T", " ").slice(0, 16)],
    [],
    ["Mentors", summary.mentors],
    ["Mentees", summary.mentees],
    ["Matches, all statuses", summary.totalMatches],
    ...MATCH_STATUSES.map((s): Cell[] => [`Matches: ${MATCH_STATUS_LABELS[s]}`, summary.matchesByStatus[s]]),
    [],
    ["Sessions completed", summary.sessionsCompleted],
    ["Pairs with a session booked", summary.sessionsUpcoming],
    ["Average sessions per 30 days, active pairs", num(summary.avgSessionsPerMonth)],
    [`Active pairs not meeting (no session in ${program.inactivity_days} days, none booked)`, summary.notMeeting],
  ];
}

const MATCH_HEADER = [
  "Match ID",
  "Mentee",
  "Mentee email",
  "Mentor",
  "Mentor email",
  "Type",
  "Status",
  "Status reason",
  "Status changed",
  "Requested",
  "Matched",
  "Completed",
  "Sessions completed",
  "Sessions per 30 days",
  "Last session",
  "Next session",
  "Days since last contact",
  "Not meeting",
  "Goals set",
  "Goals done",
  "Messages",
];

function matchRow(p: ProgramPair): Cell[] {
  const { match: m, activity: a } = p;
  return [
    m.id,
    m.mentee.name,
    m.mentee.email,
    m.mentor?.name ?? "",
    m.mentor?.email ?? "",
    m.mentorship_type ?? "",
    statusLabel(m.status),
    m.status_reason ?? "",
    date(m.status_changed_at),
    date(m.created_at),
    date(m.matched_at),
    date(m.completed_at),
    a.completedSessions,
    num(a.sessionsPerMonth),
    date(a.lastSessionAt),
    date(a.nextSessionAt),
    num(a.daysSinceLastContact),
    a.notMeeting ? "Yes" : "No",
    p.goalsTotal,
    p.goalsDone,
    p.messages,
  ];
}

function sheet(rows: Cell[][], widths: number[]): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = widths.map((wch) => ({ wch }));
  return ws;
}

export function buildProgramWorkbook(data: ProgramData, detail: ExportDetail): Buffer {
  const pairName = new Map(
    data.pairs.map((p) => [p.match.id, `${p.match.mentee.name} / ${p.match.mentor?.name ?? "unmatched"}`])
  );
  const wb = XLSX.utils.book_new();

  XLSX.utils.book_append_sheet(wb, sheet(summaryRows(data), [58, 40]), "Summary");

  XLSX.utils.book_append_sheet(
    wb,
    sheet(
      [
        ["Name", "Email", "Role", "Added"],
        ...data.members.map((m): Cell[] => [m.name, m.email, m.role, date(m.created_at)]),
      ],
      [28, 34, 10, 12]
    ),
    "Participants"
  );

  XLSX.utils.book_append_sheet(
    wb,
    sheet([MATCH_HEADER, ...data.pairs.map(matchRow)], MATCH_HEADER.map((h) => Math.max(12, h.length + 2))),
    "Matches"
  );

  XLSX.utils.book_append_sheet(
    wb,
    sheet(
      [
        ["Match ID", "Pair", "Date", "Time (UTC)", "Minutes", "Status"],
        ...data.sessions.map((s): Cell[] => [
          s.request_id,
          pairName.get(s.request_id) ?? "",
          date(s.scheduled_at),
          s.scheduled_at ? s.scheduled_at.slice(11, 16) : "",
          s.duration_minutes ?? "",
          s.status,
        ]),
      ],
      [38, 40, 12, 12, 9, 12]
    ),
    "Sessions"
  );

  const evaluationHeader = ["Match ID", "Pair", "Submitted", "Rating (1-5)", "Outcomes met", "Would recommend"];
  XLSX.utils.book_append_sheet(
    wb,
    sheet(
      [
        detail === "full"
          ? [...evaluationHeader, "Submitted by", "Comments", "Key takeaways"]
          : evaluationHeader,
        ...data.reviews.map((r): Cell[] => {
          const base: Cell[] = [
            r.request_id,
            pairName.get(r.request_id) ?? "",
            date(r.created_at),
            r.rating,
            yesNo(r.outcomes_met),
            yesNo(r.would_recommend),
          ];
          return detail === "full"
            ? [...base, r.reviewer?.name ?? "", r.review ?? "", r.key_takeaways ?? ""]
            : base;
        }),
      ],
      [38, 40, 12, 12, 14, 16, 28, 60, 60]
    ),
    "Evaluations"
  );

  if (detail === "full") {
    XLSX.utils.book_append_sheet(
      wb,
      sheet(
        [
          ["Match ID", "Pair", "Goal", "Target date", "Status", "Completed"],
          ...data.goals.map((g): Cell[] => [
            g.request_id,
            pairName.get(g.request_id) ?? "",
            g.title,
            date(g.target_date),
            g.status,
            date(g.completed_at),
          ]),
        ],
        [38, 40, 60, 12, 10, 12]
      ),
      "Goals"
    );
  }

  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

// ─── Word ────────────────────────────────────────────────────

function cell(text: string, bold = false): TableCell {
  return new TableCell({
    children: [new Paragraph({ children: [new TextRun({ text, bold })] })],
  });
}

// The first row is marked as a header row, so a screen reader announces the
// column names and Word repeats them when the table runs over a page.
function table(header: string[], rows: string[][]): Table {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({ tableHeader: true, children: header.map((h) => cell(h, true)) }),
      ...rows.map((r) => new TableRow({ children: r.map((c) => cell(c)) })),
    ],
  });
}

function text(value: Cell | undefined): string {
  return value === undefined ? "" : String(value);
}

export async function buildProgramDocx(data: ProgramData): Promise<Buffer> {
  const { program } = data;
  const notMeeting = data.pairs.filter((p) => p.activity.notMeeting);

  const children: Array<Paragraph | Table> = [
    new Paragraph({ text: `${program.name}: program report`, heading: HeadingLevel.TITLE }),
    new Paragraph({
      children: [
        new TextRun(
          [
            program.sponsor ? `Sponsor: ${program.sponsor}.` : "",
            program.start_date || program.end_date
              ? `Program dates: ${date(program.start_date) || "not set"} to ${date(program.end_date) || "not set"}.`
              : "",
            `Generated ${data.generatedAt.slice(0, 10)}.`,
          ]
            .filter(Boolean)
            .join(" ")
        ),
      ],
    }),

    new Paragraph({ text: "Summary", heading: HeadingLevel.HEADING_1 }),
    table(
      ["Measure", "Value"],
      summaryRows(data)
        .slice(7) // the rows above repeat the title block
        .filter((r) => r.length > 0)
        .map((r) => [text(r[0]), text(r[1])])
    ),

    new Paragraph({ text: "Pairs not meeting", heading: HeadingLevel.HEADING_1 }),
  ];

  if (notMeeting.length === 0) {
    children.push(
      new Paragraph(
        `No active pair has gone ${program.inactivity_days} days without a completed session and without one booked.`
      )
    );
  } else {
    children.push(
      table(
        ["Mentee", "Mentor", "Days since last contact", "Last session"],
        notMeeting.map((p) => [
          p.match.mentee.name,
          p.match.mentor?.name ?? "",
          text(num(p.activity.daysSinceLastContact)),
          date(p.activity.lastSessionAt) || "None yet",
        ])
      )
    );
  }

  children.push(
    new Paragraph({ text: "Matches", heading: HeadingLevel.HEADING_1 }),
    data.pairs.length === 0
      ? new Paragraph("No matches yet.")
      : table(
          ["Mentee", "Mentor", "Status", "Matched", "Sessions completed", "Sessions per 30 days", "Last session"],
          data.pairs.map((p) => [
            p.match.mentee.name,
            p.match.mentor?.name ?? "",
            statusLabel(p.match.status),
            date(p.match.matched_at),
            String(p.activity.completedSessions),
            text(num(p.activity.sessionsPerMonth)),
            date(p.activity.lastSessionAt),
          ])
        )
  );

  const doc = new Document({
    title: `${program.name}: program report`,
    description: "Mentorship program summary",
    sections: [{ children }],
  });
  return Packer.toBuffer(doc);
}

/** A file name safe for a Content-Disposition header. */
export function exportFileName(programName: string, generatedAt: string, ext: "xlsx" | "docx"): string {
  const slug =
    programName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "mentorship-program";
  return `${slug}-${generatedAt.slice(0, 10)}.${ext}`;
}
