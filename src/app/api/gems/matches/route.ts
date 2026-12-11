import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createServiceClient } from "@/lib/supabase/service";
import { authorizeGems } from "@/lib/gems/authorize-gems";
import { dbErrorResponse, jsonError, readBody } from "@/lib/gems/http";
import { GEMS_STAFF_ROLES } from "@/lib/gems/staff";

// GET /api/gems/matches   the GEMS courses and instructors the imported
//                         events use: how many events each has, how many
//                         of those are linked to the LMS, and the match an
//                         administrator made, if any
// PUT /api/gems/matches   { kind, gems_id, target_id } make or change a
//                         match; target_id: null removes it
//
// Needs gems.admin: a match changes every event that uses that course or
// instructor. The import applies it (and stops applying it once removed);
// nothing here writes to an event.
export const dynamic = "force-dynamic";

/** Where each kind of match is kept, and the view that counts its events. */
const KINDS = {
  course: {
    table: "gems_course_matches",
    usage: "gems_course_usage",
    key: "gems_course_product_id",
    target: "course_id",
    usageColumns: "gems_course_product_id, product_code, name, events, linked_events",
  },
  instructor: {
    table: "gems_instructor_matches",
    usage: "gems_instructor_usage",
    key: "gems_instructor_id",
    target: "user_id",
    usageColumns: "gems_instructor_id, name, events, linked_events",
  },
} as const;
type Kind = keyof typeof KINDS;

/** GEMS has a few hundred courses and under a hundred instructors; this is PostgREST's own ceiling. */
const MOST_ROWS = 1000;

const matchSchema = z
  .object({
    kind: z.enum(["course", "instructor"]),
    gems_id: z.number().int().positive().max(2147483647),
    target_id: z.string().uuid().nullable(),
  })
  .strict();

type Service = ReturnType<typeof createServiceClient>;
type Row = Record<string, unknown>;

/** One kind's rows for the screen: busiest first, each with its match. */
async function load(service: Service, kind: Kind) {
  const k = KINDS[kind];
  const [usage, matches] = await Promise.all([
    service
      .from(k.usage)
      .select(k.usageColumns)
      .order("events", { ascending: false })
      .order(k.key, { ascending: true })
      .limit(MOST_ROWS),
    service.from(k.table).select(`${k.key}, ${k.target}`).limit(MOST_ROWS),
  ]);
  const error = usage.error ?? matches.error;
  if (error) return { ok: false as const, error };

  const matchByGemsId = new Map(
    ((matches.data ?? []) as unknown as Row[]).map((m) => [m[k.key] as number, m[k.target] as string])
  );
  return {
    ok: true as const,
    rows: ((usage.data ?? []) as unknown as Row[]).map((u) => ({
      gems_id: u[k.key] as number,
      code: (u.product_code as string | null | undefined) ?? null,
      name: (u.name as string | null) ?? null,
      events: u.events as number,
      linked_events: u.linked_events as number,
      match_id: matchByGemsId.get(u[k.key] as number) ?? null,
    })),
  };
}

export async function GET() {
  const auth = await authorizeGems("gems.admin");
  if (!auth.authorized) return jsonError(auth.error, auth.status);

  const service = createServiceClient();
  const [courses, instructors] = await Promise.all([load(service, "course"), load(service, "instructor")]);
  if (!courses.ok) return dbErrorResponse("GEMS course matches", courses.error);
  if (!instructors.ok) return dbErrorResponse("GEMS instructor matches", instructors.error);
  return NextResponse.json({ courses: courses.rows, instructors: instructors.rows });
}

export async function PUT(request: NextRequest) {
  const auth = await authorizeGems("gems.admin");
  if (!auth.authorized) return jsonError(auth.error, auth.status);
  const body = await readBody(request, matchSchema);
  if (!body.ok) return body.response;
  const { kind, gems_id: gemsId, target_id: targetId } = body.data;
  const k = KINDS[kind];
  const service = createServiceClient();

  if (targetId === null) {
    const { error } = await service.from(k.table).delete().eq(k.key, gemsId);
    if (error) return dbErrorResponse("GEMS match", error);
    return NextResponse.json({ kind, gems_id: gemsId, target_id: null });
  }

  if (kind === "instructor") {
    // The same people the pick list offers: an event's instructor is a
    // member of staff, never a learner or a closed account.
    const { data: person, error } = await service
      .from("users")
      .select("id")
      .eq("id", targetId)
      .eq("status", "active")
      .in("role", GEMS_STAFF_ROLES)
      .maybeSingle();
    if (error) return dbErrorResponse("GEMS match", error);
    if (!person) return jsonError("Choose an active member of staff", 400);
  }

  // A course that does not exist is refused by the database (23503).
  const { error } = await service
    .from(k.table)
    .upsert(
      { [k.key]: gemsId, [k.target]: targetId, updated_by: auth.user.id, updated_at: new Date().toISOString() },
      { onConflict: k.key }
    );
  if (error) return dbErrorResponse("GEMS match", error);
  return NextResponse.json({ kind, gems_id: gemsId, target_id: targetId });
}
