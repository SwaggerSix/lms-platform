import { createServiceClient } from "@/lib/supabase/service";
import {
  buildProgramReport,
  type PairActivity,
  type ProgramSummary,
  type ReportMatch,
} from "./program-report";

// Loads everything the program dashboard and the export show for one
// program. Server-only (service role); callers check access first with
// getProgramAccess().
//
// Left out on purpose, for every reader: the messages a pair send each other
// and the notes they keep on their sessions. Those are private to the pair.
// The report carries only how many messages there are.

export interface ProgramRecord {
  id: string;
  name: string;
  sponsor: string | null;
  description: string | null;
  start_date: string | null;
  end_date: string | null;
  status: string;
  inactivity_days: number;
  ai_matching_enabled: boolean;
  created_at: string;
}

export interface ProgramPerson {
  user_id: string;
  name: string;
  email: string;
}

export interface ProgramMember extends ProgramPerson {
  role: string;
  created_at: string;
}

export interface ProgramMatch extends ReportMatch {
  mentorship_type: string | null;
  status_reason: string | null;
  mentee: ProgramPerson;
  mentor: ProgramPerson | null;
}

export interface ProgramPair {
  match: ProgramMatch;
  activity: PairActivity;
  goalsTotal: number;
  goalsDone: number;
  messages: number;
}

export interface ProgramSessionRow {
  request_id: string;
  scheduled_at: string | null;
  duration_minutes: number | null;
  status: string;
}

export interface ProgramGoalRow {
  request_id: string;
  title: string;
  target_date: string | null;
  status: string;
  completed_at: string | null;
}

export interface ProgramReviewRow {
  request_id: string;
  reviewer: ProgramPerson | null;
  rating: number;
  outcomes_met: boolean | null;
  would_recommend: boolean | null;
  review: string | null;
  key_takeaways: string | null;
  created_at: string;
}

export interface ProgramData {
  program: ProgramRecord;
  generatedAt: string;
  summary: ProgramSummary;
  members: ProgramMember[];
  pairs: ProgramPair[];
  sessions: ProgramSessionRow[];
  goals: ProgramGoalRow[];
  reviews: ProgramReviewRow[];
}

type UserRow = { id: string; first_name: string | null; last_name: string | null; email: string | null };

function person(u: UserRow | UserRow[] | null | undefined): ProgramPerson | null {
  const row = Array.isArray(u) ? u[0] : u;
  if (!row) return null;
  const name = [row.first_name, row.last_name].filter(Boolean).join(" ").trim();
  return { user_id: row.id, name: name || row.email || "Unknown", email: row.email ?? "" };
}

// PostgREST returns at most PAGE rows a request, so read on until a short
// page: a report that silently stopped at the first page would under-count.
const PAGE = 1000;
// It also puts an `in` list in the URL, so keep each list short.
const CHUNK = 150;

type PageResult = { data: unknown; error: { message: string } | null };

async function readAll<T>(
  label: string,
  page: (from: number, to: number) => PromiseLike<PageResult>
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(`${label}: ${error.message}`);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

async function selectByRequest<T>(
  table: string,
  columns: string,
  requestIds: string[],
  orderBy: string
): Promise<T[]> {
  const service = createServiceClient();
  const out: T[] = [];
  for (let i = 0; i < requestIds.length; i += CHUNK) {
    const chunk = requestIds.slice(i, i + CHUNK);
    out.push(
      ...(await readAll<T>(table, (from, to) =>
        service
          .from(table)
          .select(columns)
          .in("request_id", chunk)
          .order(orderBy, { ascending: true })
          .order("id", { ascending: true })
          .range(from, to)
      ))
    );
  }
  return out;
}

const USER_COLUMNS = "id, first_name, last_name, email";

export async function loadProgramData(
  programId: string,
  now: number = Date.now()
): Promise<ProgramData | null> {
  const service = createServiceClient();

  const { data: program } = await service
    .from("mentorship_programs")
    .select(
      "id, name, sponsor, description, start_date, end_date, status, inactivity_days, ai_matching_enabled, created_at"
    )
    .eq("id", programId)
    .maybeSingle();
  if (!program) return null;

  type MemberRow = { user_id: string; role: string; created_at: string; user: UserRow | UserRow[] | null };
  type MatchRow = Omit<ProgramMatch, "mentee" | "mentor"> & {
    mentee: UserRow | UserRow[] | null;
    mentor: UserRow | UserRow[] | null;
  };

  const [memberRows, matchRows] = await Promise.all([
    readAll<MemberRow>("members", (from, to) =>
      service
        .from("mentorship_program_members")
        .select(`user_id, role, created_at, user:users!mentorship_program_members_user_id_fkey(${USER_COLUMNS})`)
        .eq("program_id", programId)
        .order("created_at", { ascending: true })
        .order("user_id", { ascending: true })
        .order("role", { ascending: true })
        .range(from, to)
    ),
    readAll<MatchRow>("matches", (from, to) =>
      service
        .from("mentorship_requests")
        .select(
          `id, status, mentee_id, mentor_id, mentorship_type, created_at, matched_at, completed_at, status_changed_at, status_reason, mentee:users!mentorship_requests_mentee_id_fkey(${USER_COLUMNS}), mentor:users!mentorship_requests_mentor_id_fkey(${USER_COLUMNS})`
        )
        .eq("program_id", programId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to)
    ),
  ]);

  const members: ProgramMember[] = memberRows.map((m) => {
    const p = person(m.user);
    return {
      user_id: m.user_id,
      role: m.role,
      created_at: m.created_at,
      name: p?.name ?? "Unknown",
      email: p?.email ?? "",
    };
  });

  const matches: ProgramMatch[] = matchRows.map((m) => ({
    ...m,
    mentee: person(m.mentee) ?? { user_id: m.mentee_id, name: "Unknown", email: "" },
    mentor: person(m.mentor),
  }));

  const ids = matches.map((m) => m.id);
  type ReviewRow = Omit<ProgramReviewRow, "reviewer"> & { reviewer: UserRow | UserRow[] | null };
  const [sessions, goals, reviewRows, messageRows] = await Promise.all([
    selectByRequest<ProgramSessionRow>(
      "mentorship_sessions",
      "request_id, scheduled_at, duration_minutes, status",
      ids,
      "scheduled_at"
    ),
    selectByRequest<ProgramGoalRow>(
      "mentorship_goals",
      "request_id, title, target_date, status, completed_at",
      ids,
      "created_at"
    ),
    selectByRequest<ReviewRow>(
      "mentor_reviews",
      `request_id, rating, outcomes_met, would_recommend, review, key_takeaways, created_at, reviewer:users!mentor_reviews_reviewer_id_fkey(${USER_COLUMNS})`,
      ids,
      "created_at"
    ),
    selectByRequest<{ request_id: string }>("mentorship_messages", "request_id", ids, "created_at"),
  ]);

  const report = buildProgramReport({
    matches,
    sessions,
    members,
    now,
    inactivityDays: program.inactivity_days,
  });

  const goalCounts = new Map<string, { total: number; done: number }>();
  for (const g of goals) {
    const c = goalCounts.get(g.request_id) ?? { total: 0, done: 0 };
    c.total++;
    if (g.status === "done") c.done++;
    goalCounts.set(g.request_id, c);
  }
  const messageCounts = new Map<string, number>();
  for (const m of messageRows) {
    messageCounts.set(m.request_id, (messageCounts.get(m.request_id) ?? 0) + 1);
  }

  return {
    program: program as ProgramRecord,
    generatedAt: new Date(now).toISOString(),
    summary: report.summary,
    members,
    pairs: report.pairs.map(({ match, activity }) => ({
      match,
      activity,
      goalsTotal: goalCounts.get(match.id)?.total ?? 0,
      goalsDone: goalCounts.get(match.id)?.done ?? 0,
      messages: messageCounts.get(match.id) ?? 0,
    })),
    sessions,
    goals,
    reviews: reviewRows.map((r) => ({ ...r, reviewer: person(r.reviewer) })),
  };
}
