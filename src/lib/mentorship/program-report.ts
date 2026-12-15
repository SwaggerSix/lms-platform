// Pure reporting logic for mentorship programs: what state each match is in,
// how often a pair meets, and which pairs are not meeting. No database access
// here, so the program dashboard, the export and the nudge cron all apply the
// same rules (and the rules can be tested on their own).

export const MATCH_STATUSES = [
  "pending",
  "matched",
  "active",
  "inactive",
  "terminated",
  "completed",
  "cancelled",
] as const;

export type MatchStatus = (typeof MATCH_STATUSES)[number];

/** Statuses in which the mentee still holds a mentorship (cannot open another). */
export const OPEN_MATCH_STATUSES: MatchStatus[] = ["pending", "matched", "active", "inactive"];

/** Statuses in which the pair counts against the mentor's capacity. */
export const CAPACITY_MATCH_STATUSES: MatchStatus[] = ["active", "inactive"];

export const MATCH_STATUS_LABELS: Record<MatchStatus, string> = {
  pending: "Pending",
  matched: "Matched",
  active: "Active",
  inactive: "Inactive",
  terminated: "Terminated",
  completed: "Completed",
  cancelled: "Cancelled",
};

export const DEFAULT_INACTIVITY_DAYS = 21;

const DAY_MS = 86_400_000;
// Meeting frequency is a rate per 30 days. A pair younger than that is
// measured over a full 30 days, so one early session does not read as
// "three a month".
const MONTH_MS = 30 * DAY_MS;

export interface ReportMatch {
  id: string;
  status: string;
  mentee_id: string;
  mentor_id: string | null;
  created_at: string | null;
  matched_at: string | null;
  completed_at: string | null;
  status_changed_at?: string | null;
}

export interface ReportSession {
  request_id: string;
  status: string;
  scheduled_at: string | null;
}

export interface PairActivity {
  completedSessions: number;
  lastSessionAt: string | null;
  nextSessionAt: string | null;
  /** Whole days since the last completed session, or since matching when
   * there has been none. Null unless the pair is active or inactive. */
  daysSinceLastContact: number | null;
  /** Completed sessions per 30 days since the pair was matched. */
  sessionsPerMonth: number | null;
  /** Active, past the inactivity threshold, and nothing booked. */
  notMeeting: boolean;
}

function time(value: string | null | undefined): number | null {
  if (!value) return null;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
}

/**
 * Activity for one match from its own sessions.
 *
 * `sessions` must already be limited to this match.
 */
export function pairActivity(
  match: ReportMatch,
  sessions: ReportSession[],
  now: number,
  inactivityDays: number = DEFAULT_INACTIVITY_DAYS
): PairActivity {
  let completedSessions = 0;
  let last: number | null = null;
  let next: number | null = null;

  for (const s of sessions) {
    const at = time(s.scheduled_at);
    if (at === null) continue;
    if (s.status === "completed") {
      completedSessions++;
      if (last === null || at > last) last = at;
    } else if (s.status === "scheduled" && at >= now) {
      if (next === null || at < next) next = at;
    }
  }

  const matchedAt = time(match.matched_at);
  const ongoing = match.status === "active" || match.status === "inactive";

  let daysSinceLastContact: number | null = null;
  if (ongoing && match.mentor_id) {
    const lastContact = last ?? matchedAt;
    if (lastContact !== null) {
      daysSinceLastContact = Math.max(0, Math.floor((now - lastContact) / DAY_MS));
    }
  }

  let sessionsPerMonth: number | null = null;
  if (matchedAt !== null) {
    // An ended pair is measured up to when it ended, not up to today.
    const endedAt = ongoing
      ? null
      : time(match.status_changed_at) ?? time(match.completed_at);
    const until = endedAt ?? now;
    const span = Math.max(until - matchedAt, MONTH_MS);
    sessionsPerMonth = Math.round((completedSessions / (span / MONTH_MS)) * 10) / 10;
  }

  const notMeeting =
    match.status === "active" &&
    !!match.mentor_id &&
    daysSinceLastContact !== null &&
    daysSinceLastContact >= inactivityDays &&
    next === null;

  return {
    completedSessions,
    lastSessionAt: last === null ? null : new Date(last).toISOString(),
    nextSessionAt: next === null ? null : new Date(next).toISOString(),
    daysSinceLastContact,
    sessionsPerMonth,
    notMeeting,
  };
}

export interface ProgramSummary {
  mentors: number;
  mentees: number;
  totalMatches: number;
  matchesByStatus: Record<MatchStatus, number>;
  sessionsCompleted: number;
  sessionsUpcoming: number;
  /** Active pairs flagged as not meeting. */
  notMeeting: number;
  /** Mean sessions per 30 days across active pairs; null when there are none. */
  avgSessionsPerMonth: number | null;
}

export interface ProgramMemberRef {
  user_id: string;
  role: string;
}

export interface ProgramReport<M extends ReportMatch> {
  summary: ProgramSummary;
  pairs: Array<{ match: M; activity: PairActivity }>;
}

/**
 * Summary counts and per-pair activity for one set of matches.
 *
 * Mentors and mentees are counted as people: everyone enrolled in that part
 * plus anyone who appears in a match without having been enrolled (a pair an
 * admin assigned directly), each person once.
 */
export function buildProgramReport<M extends ReportMatch>(input: {
  matches: M[];
  sessions: ReportSession[];
  members?: ProgramMemberRef[];
  now: number;
  inactivityDays?: number;
}): ProgramReport<M> {
  const inactivityDays = input.inactivityDays ?? DEFAULT_INACTIVITY_DAYS;

  const sessionsByMatch = new Map<string, ReportSession[]>();
  for (const s of input.sessions) {
    const list = sessionsByMatch.get(s.request_id);
    if (list) list.push(s);
    else sessionsByMatch.set(s.request_id, [s]);
  }

  const matchesByStatus = Object.fromEntries(
    MATCH_STATUSES.map((s) => [s, 0])
  ) as Record<MatchStatus, number>;

  const mentors = new Set<string>();
  const mentees = new Set<string>();
  for (const m of input.members ?? []) {
    if (m.role === "mentor") mentors.add(m.user_id);
    if (m.role === "mentee") mentees.add(m.user_id);
  }

  let sessionsCompleted = 0;
  let sessionsUpcoming = 0;
  let notMeeting = 0;
  let activeRateTotal = 0;
  let activeRateCount = 0;

  const pairs = input.matches.map((match) => {
    const activity = pairActivity(
      match,
      sessionsByMatch.get(match.id) ?? [],
      input.now,
      inactivityDays
    );

    if ((MATCH_STATUSES as readonly string[]).includes(match.status)) {
      matchesByStatus[match.status as MatchStatus]++;
    }
    mentees.add(match.mentee_id);
    if (match.mentor_id) mentors.add(match.mentor_id);

    sessionsCompleted += activity.completedSessions;
    if (activity.nextSessionAt) sessionsUpcoming++;
    if (activity.notMeeting) notMeeting++;
    if (match.status === "active" && activity.sessionsPerMonth !== null) {
      activeRateTotal += activity.sessionsPerMonth;
      activeRateCount++;
    }

    return { match, activity };
  });

  return {
    summary: {
      mentors: mentors.size,
      mentees: mentees.size,
      totalMatches: input.matches.length,
      matchesByStatus,
      sessionsCompleted,
      sessionsUpcoming,
      notMeeting,
      avgSessionsPerMonth:
        activeRateCount > 0 ? Math.round((activeRateTotal / activeRateCount) * 10) / 10 : null,
    },
    pairs,
  };
}

/**
 * What a status change does to the mentor's count of current mentees.
 * +1 when the pair starts holding a place, -1 when it gives one up, else 0.
 */
export function capacityDelta(from: string, to: string): -1 | 0 | 1 {
  const held = (CAPACITY_MATCH_STATUSES as string[]).includes(from);
  const holds = (CAPACITY_MATCH_STATUSES as string[]).includes(to);
  if (!held && holds) return 1;
  if (held && !holds) return -1;
  return 0;
}

/** Status changes only program staff may make. */
export const STAFF_ONLY_STATUSES: MatchStatus[] = ["inactive", "terminated"];

const ALLOWED_TRANSITIONS: Record<MatchStatus, MatchStatus[]> = {
  pending: ["matched", "cancelled"],
  matched: ["active", "cancelled"],
  active: ["inactive", "terminated", "completed", "cancelled"],
  inactive: ["active", "terminated", "completed", "cancelled"],
  terminated: [],
  completed: [],
  cancelled: [],
};

export function canTransition(from: string, to: string): boolean {
  return (ALLOWED_TRANSITIONS[from as MatchStatus] ?? []).includes(to as MatchStatus);
}
