import { describe, it, expect } from "vitest";
import {
  buildProgramReport,
  canTransition,
  capacityDelta,
  pairActivity,
  type ReportMatch,
  type ReportSession,
} from "@/lib/mentorship/program-report";

/**
 * Program reporting: match statuses, how often a pair meets, and which pairs
 * are flagged as not meeting. A sponsor reads these numbers, so the rules are
 * pinned here.
 */

const DAY = 86_400_000;
const NOW = new Date("2027-03-01T12:00:00Z").getTime();
const daysAgo = (n: number) => new Date(NOW - n * DAY).toISOString();
const daysAhead = (n: number) => new Date(NOW + n * DAY).toISOString();

function match(over: Partial<ReportMatch> = {}): ReportMatch {
  return {
    id: "m1",
    status: "active",
    mentee_id: "mentee-1",
    mentor_id: "mentor-1",
    created_at: daysAgo(100),
    matched_at: daysAgo(90),
    completed_at: null,
    status_changed_at: null,
    ...over,
  };
}

function session(status: string, scheduled_at: string | null, request_id = "m1"): ReportSession {
  return { request_id, status, scheduled_at };
}

describe("pairActivity", () => {
  it("counts completed sessions and finds the last and next one", () => {
    const a = pairActivity(
      match(),
      [
        session("completed", daysAgo(60)),
        session("completed", daysAgo(10)),
        session("cancelled", daysAgo(5)),
        session("no_show", daysAgo(3)),
        session("scheduled", daysAhead(4)),
        session("scheduled", daysAhead(20)),
      ],
      NOW
    );
    expect(a.completedSessions).toBe(2);
    expect(a.lastSessionAt).toBe(daysAgo(10));
    expect(a.nextSessionAt).toBe(daysAhead(4));
    expect(a.daysSinceLastContact).toBe(10);
  });

  it("measures meeting frequency per 30 days since matching", () => {
    // 90 days matched, 3 completed sessions: one a month.
    const a = pairActivity(
      match(),
      [session("completed", daysAgo(80)), session("completed", daysAgo(50)), session("completed", daysAgo(20))],
      NOW
    );
    expect(a.sessionsPerMonth).toBe(1);
  });

  it("does not inflate the rate for a pair matched less than 30 days ago", () => {
    const a = pairActivity(match({ matched_at: daysAgo(10) }), [session("completed", daysAgo(2))], NOW);
    expect(a.sessionsPerMonth).toBe(1);
  });

  it("measures an ended pair up to when it ended", () => {
    // Matched 120 days ago, terminated 60 days ago, 2 sessions in those 60 days.
    const a = pairActivity(
      match({ status: "terminated", matched_at: daysAgo(120), status_changed_at: daysAgo(60) }),
      [session("completed", daysAgo(110)), session("completed", daysAgo(80))],
      NOW
    );
    expect(a.sessionsPerMonth).toBe(1);
    expect(a.daysSinceLastContact).toBeNull();
    expect(a.notMeeting).toBe(false);
  });

  it("flags an active pair with no completed session inside the threshold and nothing booked", () => {
    const a = pairActivity(match(), [session("completed", daysAgo(30))], NOW, 21);
    expect(a.notMeeting).toBe(true);
  });

  it("counts from the match date when the pair has never met", () => {
    const a = pairActivity(match({ matched_at: daysAgo(25) }), [], NOW, 21);
    expect(a.daysSinceLastContact).toBe(25);
    expect(a.notMeeting).toBe(true);
  });

  it("does not flag a pair that has a session booked", () => {
    const a = pairActivity(
      match(),
      [session("completed", daysAgo(30)), session("scheduled", daysAhead(2))],
      NOW,
      21
    );
    expect(a.notMeeting).toBe(false);
  });

  it("does not flag a pair that met recently", () => {
    const a = pairActivity(match(), [session("completed", daysAgo(20))], NOW, 21);
    expect(a.notMeeting).toBe(false);
  });

  it("uses the program's own threshold", () => {
    const sessions = [session("completed", daysAgo(16))];
    expect(pairActivity(match(), sessions, NOW, 14).notMeeting).toBe(true);
    expect(pairActivity(match(), sessions, NOW, 21).notMeeting).toBe(false);
  });

  it("never flags a paused pair, and a past 'scheduled' session is not a booking", () => {
    const stale = [session("scheduled", daysAgo(40))];
    expect(pairActivity(match({ status: "inactive" }), stale, NOW, 21).notMeeting).toBe(false);
    expect(pairActivity(match(), stale, NOW, 21).notMeeting).toBe(true);
  });

  it("ignores sessions with no date", () => {
    const a = pairActivity(match(), [session("completed", null)], NOW);
    expect(a.completedSessions).toBe(0);
    expect(a.lastSessionAt).toBeNull();
  });
});

describe("buildProgramReport", () => {
  it("counts matches by status, people once each, and flagged pairs", () => {
    const matches: ReportMatch[] = [
      match({ id: "a", mentee_id: "e1", mentor_id: "r1" }),
      match({ id: "b", mentee_id: "e2", mentor_id: "r1" }),
      match({ id: "c", status: "inactive", mentee_id: "e3", mentor_id: "r2" }),
      match({ id: "d", status: "terminated", mentee_id: "e4", mentor_id: "r2", status_changed_at: daysAgo(5) }),
      match({ id: "e", status: "pending", mentee_id: "e5", mentor_id: null, matched_at: null }),
    ];
    const sessions: ReportSession[] = [
      session("completed", daysAgo(5), "a"),
      session("scheduled", daysAhead(3), "a"),
      session("completed", daysAgo(40), "b"),
      session("completed", daysAgo(45), "c"),
    ];
    const report = buildProgramReport({
      matches,
      sessions,
      members: [
        { user_id: "r1", role: "mentor" },
        { user_id: "r3", role: "mentor" }, // enrolled, not yet matched
        { user_id: "e1", role: "mentee" },
        { user_id: "v1", role: "viewer" },
      ],
      now: NOW,
      inactivityDays: 21,
    });

    expect(report.summary.totalMatches).toBe(5);
    expect(report.summary.matchesByStatus).toEqual({
      pending: 1,
      matched: 0,
      active: 2,
      inactive: 1,
      terminated: 1,
      completed: 0,
      cancelled: 0,
    });
    expect(report.summary.mentors).toBe(3); // r1, r2, r3
    expect(report.summary.mentees).toBe(5); // e1..e5, viewer not counted
    expect(report.summary.sessionsCompleted).toBe(3);
    expect(report.summary.sessionsUpcoming).toBe(1);
    expect(report.summary.notMeeting).toBe(1); // only "b": active, 40 days, nothing booked
    expect(report.pairs.find((p) => p.match.id === "b")?.activity.notMeeting).toBe(true);
    expect(report.pairs.find((p) => p.match.id === "c")?.activity.notMeeting).toBe(false);
  });

  it("averages meeting frequency over active pairs only", () => {
    const report = buildProgramReport({
      matches: [
        match({ id: "a" }), // 90 days, 3 sessions: 1.0
        match({ id: "b" }), // 90 days, 6 sessions: 2.0
        match({ id: "c", status: "completed", completed_at: daysAgo(1) }),
      ],
      sessions: [
        ...[80, 50, 20].map((d) => session("completed", daysAgo(d), "a")),
        ...[85, 70, 55, 40, 25, 10].map((d) => session("completed", daysAgo(d), "b")),
        session("completed", daysAgo(30), "c"),
      ],
      now: NOW,
    });
    expect(report.summary.avgSessionsPerMonth).toBe(1.5);
  });

  it("reports no average when there are no active pairs", () => {
    const report = buildProgramReport({ matches: [], sessions: [], now: NOW });
    expect(report.summary.avgSessionsPerMonth).toBeNull();
    expect(report.summary.mentors).toBe(0);
  });
});

describe("status changes", () => {
  it("allows pausing, resuming and ending an active pair", () => {
    expect(canTransition("active", "inactive")).toBe(true);
    expect(canTransition("inactive", "active")).toBe(true);
    expect(canTransition("active", "terminated")).toBe(true);
    expect(canTransition("inactive", "terminated")).toBe(true);
    expect(canTransition("inactive", "completed")).toBe(true);
  });

  it("keeps the existing accept, decline and complete steps", () => {
    expect(canTransition("matched", "active")).toBe(true);
    expect(canTransition("matched", "cancelled")).toBe(true);
    expect(canTransition("active", "completed")).toBe(true);
  });

  it("refuses to reopen an ended match or skip acceptance", () => {
    expect(canTransition("terminated", "active")).toBe(false);
    expect(canTransition("completed", "active")).toBe(false);
    expect(canTransition("cancelled", "matched")).toBe(false);
    expect(canTransition("pending", "active")).toBe(false);
    expect(canTransition("matched", "inactive")).toBe(false);
  });

  it("frees the mentor's place only when a pair that held one ends", () => {
    expect(capacityDelta("matched", "active")).toBe(1);
    expect(capacityDelta("active", "inactive")).toBe(0);
    expect(capacityDelta("inactive", "active")).toBe(0);
    expect(capacityDelta("active", "terminated")).toBe(-1);
    expect(capacityDelta("inactive", "completed")).toBe(-1);
    expect(capacityDelta("matched", "cancelled")).toBe(0);
    expect(capacityDelta("active", "cancelled")).toBe(-1);
  });
});
