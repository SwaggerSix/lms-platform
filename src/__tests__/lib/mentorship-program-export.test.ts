import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import { buildProgramReport } from "@/lib/mentorship/program-report";
import type { ProgramData, ProgramMatch } from "@/lib/mentorship/program-data";
import { buildProgramDocx, buildProgramWorkbook, exportFileName } from "@/lib/mentorship/program-export";

// What leaves the platform in an export, and for whom. A viewer (the
// sponsor's contact) gets the numbers but not a pair's own words.

const now = new Date("2027-03-01T12:00:00Z");
const mentee = { user_id: "u-mentee", name: "Ada Mentee", email: "ada@example.test" };
const mentor = { user_id: "u-mentor", name: "Grace Mentor", email: "grace@example.test" };

const match: ProgramMatch = {
  id: "m1",
  mentee_id: mentee.user_id,
  mentor_id: mentor.user_id,
  status: "active",
  created_at: "2027-01-02T00:00:00Z",
  matched_at: "2027-01-04T00:00:00Z",
  completed_at: null,
  status_changed_at: null,
  mentorship_type: "traditional",
  status_reason: null,
  mentee,
  mentor,
} as ProgramMatch;

const sessions = [
  { request_id: "m1", scheduled_at: "2027-01-20T15:00:00Z", duration_minutes: 60, status: "completed" },
];

function fixture(): ProgramData {
  const members = [
    { ...mentee, role: "mentee", created_at: "2027-01-01T00:00:00Z" },
    { ...mentor, role: "mentor", created_at: "2027-01-01T00:00:00Z" },
  ];
  const report = buildProgramReport({ matches: [match], sessions, members, now: now.getTime(), inactivityDays: 21 });
  return {
    program: {
      id: "p1",
      name: "Pilot / Mentoring: 2027",
      sponsor: "Example Office",
      description: null,
      start_date: "2027-01-01",
      end_date: "2027-12-31",
      status: "active",
      inactivity_days: 21,
      ai_matching_enabled: false,
      created_at: "2026-12-20T00:00:00Z",
    },
    generatedAt: now.toISOString(),
    summary: report.summary,
    members,
    pairs: report.pairs.map((p) => ({ ...p, match, goalsTotal: 1, goalsDone: 0, messages: 4 })),
    sessions,
    goals: [
      { request_id: "m1", title: "PRIVATE GOAL WORDING", target_date: null, status: "open", completed_at: null },
    ],
    reviews: [
      {
        request_id: "m1",
        reviewer: mentee,
        rating: 5,
        outcomes_met: true,
        would_recommend: true,
        review: "PRIVATE REVIEW WORDING",
        key_takeaways: "PRIVATE TAKEAWAY WORDING",
        created_at: "2027-02-20T00:00:00Z",
      },
    ],
  };
}

function allText(file: Buffer): { sheets: string[]; text: string } {
  const wb = XLSX.read(file, { type: "buffer" });
  const text = wb.SheetNames.map((n) => XLSX.utils.sheet_to_csv(wb.Sheets[n])).join("\n");
  return { sheets: wb.SheetNames, text };
}

describe("buildProgramWorkbook", () => {
  it("gives staff every sheet, with goals and evaluation comments", () => {
    const { sheets, text } = allText(buildProgramWorkbook(fixture(), "full"));
    expect(sheets).toEqual(["Summary", "Participants", "Matches", "Sessions", "Evaluations", "Goals"]);
    expect(text).toContain("PRIVATE GOAL WORDING");
    expect(text).toContain("PRIVATE REVIEW WORDING");
    expect(text).toContain("Ada Mentee");
  });

  it("gives a viewer the records without a pair's own words", () => {
    const { sheets, text } = allText(buildProgramWorkbook(fixture(), "standard"));
    expect(sheets).toEqual(["Summary", "Participants", "Matches", "Sessions", "Evaluations"]);
    expect(text).not.toContain("PRIVATE");
    // The scored answers and the people are still there.
    expect(text).toContain("Ada Mentee");
    expect(text).toContain("Grace Mentor");
  });
});

describe("buildProgramDocx", () => {
  it("builds a Word file", async () => {
    const file = await buildProgramDocx(fixture());
    // A .docx is a zip: it starts with "PK".
    expect(file.subarray(0, 2).toString("latin1")).toBe("PK");
    expect(file.length).toBeGreaterThan(2000);
  });
});

describe("exportFileName", () => {
  it("makes a safe, dated file name", () => {
    const name = exportFileName("Pilot / Mentoring: 2027", now.toISOString(), "xlsx");
    expect(name).toMatch(/^[a-z0-9-]+-2027-03-01\.xlsx$/);
  });
});
