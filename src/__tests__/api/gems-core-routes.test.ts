import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/authorize", () => ({ authorize: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));

import { authorize } from "@/lib/auth/authorize";
import { createServiceClient } from "@/lib/supabase/service";
import { authorizeGems } from "@/lib/gems/authorize-gems";
import * as events from "@/app/api/gems/events/route";
import * as eventById from "@/app/api/gems/events/[id]/route";
import * as eventStatus from "@/app/api/gems/events/[id]/status/route";
import * as customers from "@/app/api/gems/customers/route";
import * as access from "@/app/api/gems/access/route";
import * as me from "@/app/api/gems/me/route";
import * as people from "@/app/api/gems/people/route";
import * as reference from "@/app/api/gems/reference/route";
import * as matches from "@/app/api/gems/matches/route";

// GEMS routes: who gets in, and what reaches the database. All data is fictional.

const USER = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER = "aaaaaaaa-0000-4000-8000-000000000002";
const EVENT = "bbbbbbbb-0000-4000-8000-000000000001";
const GRANT = "cccccccc-0000-4000-8000-000000000001";

interface Call {
  table: string;
  op: string;
  payload?: unknown;
  filters: Array<[string, unknown[]]>;
}

/** A recording stand-in for the Supabase service client. */
function fakeService(opts: { grants?: string[]; respond?: (call: Call) => { data?: unknown; error?: unknown; count?: number } }) {
  const calls: Call[] = [];
  const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const answer = (call: Call) => {
    if (call.table === "gems_access_grants" && call.op === "select" && call.filters.some(([f, a]) => f === "eq" && a[0] === "user_id")) {
      return { data: (opts.grants ?? []).map((permission) => ({ permission })), error: null };
    }
    return { data: null, error: null, ...(opts.respond?.(call) ?? {}) };
  };
  const from = (table: string) => {
    const call: Call = { table, op: "select", filters: [] };
    calls.push(call);
    const b: Record<string, unknown> = {};
    for (const op of ["insert", "update", "upsert", "delete"]) {
      b[op] = (payload: unknown) => {
        call.op = op;
        call.payload = payload;
        return b;
      };
    }
    b.select = () => b;
    for (const f of ["eq", "is", "in", "gte", "lte", "ilike", "or", "order", "range", "limit"]) {
      b[f] = (...args: unknown[]) => {
        call.filters.push([f, args]);
        return b;
      };
    }
    b.single = async () => answer(call);
    b.maybeSingle = async () => answer(call);
    b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(answer(call)).then(ok, bad);
    return b;
  };
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    rpcs.push({ fn, args });
    return { data: true, error: null };
  };
  vi.mocked(createServiceClient).mockReturnValue({ from, rpc } as never);
  return { calls, rpcs };
}

const signIn = (role: string, id = USER) =>
  vi.mocked(authorize).mockResolvedValue({ authorized: true, user: { id, role, organization_id: null } } as never);

const req = (path: string, method = "GET", body?: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.mocked(authorize).mockReset();
  vi.mocked(createServiceClient).mockReset();
});
afterEach(() => vi.restoreAllMocks());

describe("authorizeGems", () => {
  it("passes on a failed sign-in unchanged", async () => {
    vi.mocked(authorize).mockResolvedValue({ authorized: false, error: "Not authenticated", status: 401 } as never);
    expect(await authorizeGems("gems.schedule")).toMatchObject({ authorized: false, status: 401 });
  });

  it("refuses an LMS admin who has no GEMS grant", async () => {
    signIn("admin");
    fakeService({ grants: [] });
    expect(await authorizeGems("gems.schedule")).toMatchObject({ authorized: false, status: 403 });
  });

  it("reads only the caller's own live grants", async () => {
    signIn("manager");
    const { calls } = fakeService({ grants: ["gems.schedule"] });
    const auth = await authorizeGems("gems.schedule", "gems.finance.view");
    expect(auth.authorized).toBe(true);
    expect(calls[0].filters).toEqual([
      ["eq", ["user_id", USER]],
      ["is", ["revoked_at", null]],
    ]);
  });

  it("refuses a grant for a different permission", async () => {
    signIn("admin");
    fakeService({ grants: ["gems.schedule"] });
    expect(await authorizeGems("gems.finance.view")).toMatchObject({ authorized: false, status: 403 });
    expect(await authorizeGems("gems.admin")).toMatchObject({ authorized: false, status: 403 });
  });

  it("lets a super admin through without reading grants", async () => {
    signIn("super_admin");
    const { calls } = fakeService({});
    expect((await authorizeGems("gems.admin")).authorized).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("fails closed when grants cannot be read", async () => {
    signIn("admin");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(createServiceClient).mockReturnValue({
      from: () => {
        const b: Record<string, unknown> = {};
        b.select = b.eq = () => b;
        b.is = async () => ({ data: null, error: { message: "db down" } });
        return b;
      },
    } as never);
    expect(await authorizeGems("gems.schedule")).toMatchObject({ authorized: false, status: 500 });
  });
});

describe("GEMS routes refuse callers without the right grant", () => {
  it.each([
    ["list events", () => events.GET(req("/api/gems/events"))],
    ["create event", () => events.POST(req("/api/gems/events", "POST", { start_date: "2027-03-01", end_date: "2027-03-01" }))],
    ["read event", () => eventById.GET(req(`/api/gems/events/${EVENT}`), ctx(EVENT))],
    ["edit event", () => eventById.PATCH(req(`/api/gems/events/${EVENT}`, "PATCH", { locked: true }), ctx(EVENT))],
    ["set status", () => eventStatus.POST(req(`/api/gems/events/${EVENT}/status`, "POST", { status_code: "scheduled" }), ctx(EVENT))],
    ["list customers", () => customers.GET(req("/api/gems/customers"))],
    ["create customer", () => customers.POST(req("/api/gems/customers", "POST", { name: "Example Agency" }))],
    ["list grants", () => access.GET()],
    ["grant", () => access.POST(req("/api/gems/access", "POST", { user_id: OTHER, permission: "gems.schedule" }))],
    ["revoke", () => access.DELETE(req(`/api/gems/access?id=${GRANT}`, "DELETE"))],
  ])("%s: an admin with no GEMS grant gets 403 and nothing is written", async (_name, call) => {
    signIn("admin");
    const { calls, rpcs } = fakeService({ grants: [] });
    const res = await call();
    expect(res.status).toBe(403);
    expect(calls.filter((c) => c.op !== "select")).toEqual([]);
    expect(calls.filter((c) => c.table !== "gems_access_grants")).toEqual([]);
    expect(rpcs).toEqual([]);
  });

  it("finance viewers can read events but not change them", async () => {
    signIn("manager");
    fakeService({ grants: ["gems.finance.view"], respond: () => ({ data: [], count: 0 }) });
    expect((await events.GET(req("/api/gems/events"))).status).toBe(200);
    expect((await events.POST(req("/api/gems/events", "POST", { start_date: "2027-03-01", end_date: "2027-03-01" }))).status).toBe(403);
  });
});

describe("events", () => {
  it("creates with the caller as author and lets the database assign the code", async () => {
    signIn("manager");
    const { calls } = fakeService({
      grants: ["gems.schedule"],
      respond: (c) => (c.op === "insert" ? { data: { id: EVENT, event_code: "2027-001" } } : {}),
    });

    const res = await events.POST(req("/api/gems/events", "POST", { start_date: "2027-03-01", end_date: "2027-03-02" }));

    expect(res.status).toBe(201);
    const insert = calls.find((c) => c.op === "insert")!;
    expect(insert.table).toBe("gems_training_events");
    expect(insert.payload).toEqual({ start_date: "2027-03-01", end_date: "2027-03-02", created_by: USER, updated_by: USER });
  });

  it("rejects a body that tries to set the code or author", async () => {
    signIn("manager");
    const { calls } = fakeService({ grants: ["gems.schedule"] });
    const res = await events.POST(
      req("/api/gems/events", "POST", { start_date: "2027-03-01", end_date: "2027-03-02", event_code: "2027-999", created_by: OTHER })
    );
    expect(res.status).toBe(400);
    expect(calls.some((c) => c.op === "insert")).toBe(false);
  });

  it("validates list filters before querying", async () => {
    signIn("manager");
    fakeService({ grants: ["gems.schedule"], respond: () => ({ data: [], count: 0 }) });
    expect((await events.GET(req("/api/gems/events?from=March"))).status).toBe(400);
    expect((await events.GET(req("/api/gems/events?customer_id=1%20or%201=1"))).status).toBe(400);
    expect((await events.GET(req("/api/gems/events?from=2027-01-01&to=2027-12-31&status=scheduled"))).status).toBe(200);
  });

  it("lists the events that overlap a period, for the calendar", async () => {
    signIn("manager");
    const { calls } = fakeService({ grants: ["gems.schedule"], respond: () => ({ data: [], count: 0 }) });

    expect((await events.GET(req("/api/gems/events?ends_from=2027-02-28&to=2027-04-03"))).status).toBe(200);

    // Starts on or before the period's last day, and ends on or after its first.
    const filters = calls.find((c) => c.table === "gems_training_events")!.filters;
    expect(filters).toContainEqual(["lte", ["start_date", "2027-04-03"]]);
    expect(filters).toContainEqual(["gte", ["end_date", "2027-02-28"]]);
    expect(filters.some(([f, a]) => f === "gte" && a[0] === "start_date")).toBe(false);
    expect((await events.GET(req("/api/gems/events?ends_from=last%20week"))).status).toBe(400);
  });

  it("returns the database's refusal when an event is locked", async () => {
    signIn("manager");
    fakeService({
      grants: ["gems.schedule"],
      respond: (c) => (c.op === "update" ? { error: { code: "P0001", message: "Event 2027-001 is locked" } } : {}),
    });
    const res = await eventById.PATCH(req(`/api/gems/events/${EVENT}`, "PATCH", { course_notes: "x" }), ctx(EVENT));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Event 2027-001 is locked" });
  });

  it("treats a malformed id as not found without querying", async () => {
    signIn("manager");
    const { calls } = fakeService({ grants: ["gems.schedule"] });
    const res = await eventById.GET(req("/api/gems/events/nope"), ctx("nope"));
    expect(res.status).toBe(404);
    expect(calls.filter((c) => c.table === "gems_training_events")).toEqual([]);
  });

  it("returns an event's class sessions from the counting view, never reading the rosters", async () => {
    signIn("manager");
    const SESSION = {
      ilt_session_id: "dddddddd-0000-4000-8000-000000000001", title: "Example Course 2031-004",
      session_date: "2031-03-03", on_roster: 12, attended: 10, absent: 2,
    };
    const { calls } = fakeService({
      grants: ["gems.finance.view"],
      respond: (c) =>
        c.table === "gems_training_events"
          ? { data: { id: EVENT, event_code: "2031-004" } }
          : { data: c.table === "gems_event_class_sessions" ? [SESSION] : [] },
    });

    const res = await eventById.GET(req(`/api/gems/events/${EVENT}`), ctx(EVENT));
    expect(res.status).toBe(200);
    expect((await res.json()).class_sessions).toEqual([SESSION]);

    expect(calls.find((c) => c.table === "gems_event_class_sessions")!.filters).toContainEqual(["eq", ["event_id", EVENT]]);
    // People are counted in the database; their rows never reach this route.
    const tables = calls.map((c) => c.table);
    for (const table of ["ilt_roster_entries", "ilt_attendance", "ilt_sessions"]) expect(tables).not.toContain(table);
  });

  it("does not answer for an event whose class sessions cannot be read", async () => {
    signIn("manager");
    fakeService({
      grants: ["gems.schedule"],
      respond: (c) =>
        c.table === "gems_event_class_sessions"
          ? { error: { code: "42501", message: "permission denied" } }
          : { data: c.table === "gems_training_events" ? { id: EVENT } : [] },
    });
    expect((await eventById.GET(req(`/api/gems/events/${EVENT}`), ctx(EVENT))).status).toBe(500);
  });

  it("changes status through the recording function, as the caller", async () => {
    signIn("manager");
    const { rpcs } = fakeService({ grants: ["gems.schedule"] });
    const res = await eventStatus.POST(
      req(`/api/gems/events/${EVENT}/status`, "POST", { status_code: "scheduled", reason: "Confirmed by customer" }),
      ctx(EVENT)
    );
    expect(res.status).toBe(200);
    expect(rpcs).toEqual([
      {
        fn: "gems_set_event_status",
        args: { p_event_id: EVENT, p_status_code: "scheduled", p_user_id: USER, p_reason: "Confirmed by customer" },
      },
    ]);
  });
});

describe("access grants", () => {
  const activeUser = (c: Call) => (c.table === "users" ? { data: { id: OTHER, status: "active" } } : {});

  it("lets a GEMS admin grant ordinary permissions, recorded under their name", async () => {
    signIn("admin");
    const { calls } = fakeService({
      grants: ["gems.admin"],
      respond: (c) => (c.op === "insert" ? { data: { id: GRANT } } : activeUser(c)),
    });
    const res = await access.POST(
      req("/api/gems/access", "POST", { user_id: OTHER, permission: "gems.finance.view", reason: "Month-end close" })
    );
    expect(res.status).toBe(201);
    expect(calls.find((c) => c.op === "insert")!.payload).toEqual({
      user_id: OTHER,
      permission: "gems.finance.view",
      reason: "Month-end close",
      granted_by: USER,
    });
  });

  it("only lets a super admin grant or revoke gems.admin", async () => {
    signIn("admin");
    const { calls } = fakeService({
      grants: ["gems.admin"],
      respond: (c) =>
        c.table === "gems_access_grants" ? { data: { id: GRANT, permission: "gems.admin", revoked_at: null } } : activeUser(c),
    });
    expect((await access.POST(req("/api/gems/access", "POST", { user_id: OTHER, permission: "gems.admin" }))).status).toBe(403);
    expect((await access.DELETE(req(`/api/gems/access?id=${GRANT}`, "DELETE"))).status).toBe(403);
    expect(calls.filter((c) => c.op !== "select")).toEqual([]);

    signIn("super_admin");
    expect((await access.DELETE(req(`/api/gems/access?id=${GRANT}`, "DELETE"))).status).toBe(200);
  });

  it("will not grant to a missing or inactive user", async () => {
    signIn("super_admin");
    const { calls } = fakeService({ respond: (c) => (c.table === "users" ? { data: { id: OTHER, status: "suspended" } } : {}) });
    const res = await access.POST(req("/api/gems/access", "POST", { user_id: OTHER, permission: "gems.schedule" }));
    expect(res.status).toBe(400);
    expect(calls.some((c) => c.op === "insert")).toBe(false);
  });

  it("revokes by stamping the grant, never deleting it", async () => {
    signIn("super_admin");
    const { calls } = fakeService({
      respond: (c) => (c.op === "select" ? { data: { id: GRANT, permission: "gems.schedule", revoked_at: null } } : {}),
    });
    const res = await access.DELETE(req(`/api/gems/access?id=${GRANT}`, "DELETE"));
    expect(res.status).toBe(200);
    const update = calls.find((c) => c.op === "update")!;
    expect(update.payload).toMatchObject({ revoked_by: USER, revoked_at: expect.any(String) });
    expect(update.filters).toEqual([
      ["eq", ["id", GRANT]],
      ["is", ["revoked_at", null]],
    ]);
  });
});

describe("lookups for the screens", () => {
  it("tells a signed-in user their own GEMS permissions, empty when they have none", async () => {
    signIn("admin");
    fakeService({ grants: [] });
    expect(await (await me.GET()).json()).toEqual({ permissions: [] });

    signIn("manager");
    fakeService({ grants: ["gems.finance.edit"] });
    const body = await (await me.GET()).json();
    expect(body.permissions.sort()).toEqual(["gems.finance.edit", "gems.finance.view"]);
  });

  it("does not answer /me for someone who is not signed in", async () => {
    vi.mocked(authorize).mockResolvedValue({ authorized: false, error: "Not authenticated", status: 401 } as never);
    expect((await me.GET()).status).toBe(401);
  });

  it("fails closed on /me when the grants cannot be read", async () => {
    signIn("admin");
    vi.spyOn(console, "error").mockImplementation(() => {});
    fakeService({});
    vi.mocked(createServiceClient).mockReturnValue({
      from: () => ({ select: () => ({ eq: () => ({ is: async () => ({ data: null, error: { message: "down" } }) }) }) }),
    } as never);
    expect((await me.GET()).status).toBe(500);
  });

  it("lists people only to someone with a GEMS grant, and only active staff", async () => {
    signIn("admin");
    fakeService({ grants: [] });
    expect((await people.GET(req("/api/gems/people"))).status).toBe(403);

    signIn("manager");
    const { calls } = fakeService({
      grants: ["gems.schedule"],
      respond: (c) => (c.table === "users" ? { data: [{ id: OTHER, first_name: "Ada", last_name: "Example", email: "ada@example.test", role: "instructor" }] } : {}),
    });
    const res = await people.GET(req("/api/gems/people?q=a,b(c)"));
    expect((await res.json()).people).toHaveLength(1);
    const users = calls.find((c) => c.table === "users")!;
    expect(users.filters).toContainEqual(["eq", ["status", "active"]]);
    expect(users.filters).toContainEqual(["in", ["role", ["instructor", "manager", "admin", "super_admin"]]]);
    // Characters that would break out of the or() filter are removed.
    const or = users.filters.find(([f]) => f === "or")![1][0] as string;
    expect(or).not.toMatch(/[()]|a,b/);
  });

  it("returns courses with their GEMS product code in the reference lists", async () => {
    signIn("manager");
    fakeService({
      grants: ["gems.finance.view"],
      respond: (c) =>
        c.table === "courses"
          ? {
              data: [
                { id: "c1", title: "Sample Course", status: "published", slug: "sample-course", metadata: { gems_course_code: "SC-101" } },
                { id: "c2", title: "No Code", status: "archived", slug: "no-code", metadata: null },
              ],
            }
          : { data: [] },
    });
    const body = await (await reference.GET()).json();
    expect(body.courses).toEqual([
      { id: "c1", title: "Sample Course", status: "published", slug: "sample-course", gems_course_code: "SC-101" },
      { id: "c2", title: "No Code", status: "archived", slug: "no-code", gems_course_code: null },
    ]);
  });
});

describe("GEMS matches", () => {
  const COURSE = "dddddddd-0000-4000-8000-000000000001";
  const put = (body: unknown) => matches.PUT(req("/api/gems/matches", "PUT", body));
  const writes = (calls: Call[]) => calls.filter((c) => c.op !== "select");

  it("is for GEMS administrators only", async () => {
    signIn("manager");
    const { calls } = fakeService({ grants: ["gems.schedule", "gems.finance.edit"] });
    expect((await matches.GET()).status).toBe(403);
    expect((await put({ kind: "course", gems_id: 7, target_id: COURSE })).status).toBe(403);
    expect(calls.every((c) => c.table === "gems_access_grants")).toBe(true);
  });

  it("lists the GEMS courses and instructors the events use, each with its match", async () => {
    signIn("manager");
    const { calls } = fakeService({
      grants: ["gems.admin"],
      respond: (c) =>
        ({
          gems_course_usage: {
            data: [
              { gems_course_product_id: 7, product_code: "SC-101", name: "Sample Course", events: 12, linked_events: 12 },
              { gems_course_product_id: 9, product_code: null, name: "Course Without A Code", events: 3, linked_events: 0 },
            ],
          },
          gems_course_matches: { data: [{ gems_course_product_id: 9, course_id: COURSE }, { gems_course_product_id: 44, course_id: COURSE }] },
          gems_instructor_usage: { data: [{ gems_instructor_id: 4, name: "Example Instructor", events: 5, linked_events: 0 }] },
          gems_instructor_matches: { data: [] },
        })[c.table] ?? {},
    });

    const res = await matches.GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      courses: [
        { gems_id: 7, code: "SC-101", name: "Sample Course", events: 12, linked_events: 12, match_id: null },
        { gems_id: 9, code: null, name: "Course Without A Code", events: 3, linked_events: 0, match_id: COURSE },
      ],
      instructors: [{ gems_id: 4, code: null, name: "Example Instructor", events: 5, linked_events: 0, match_id: null }],
    });
    // Counted by the database, never by reading the events themselves.
    expect(calls.some((c) => c.table === "gems_training_events")).toBe(false);
    expect(writes(calls)).toEqual([]);
  });

  it("saves a course match under GEMS's course id, with who made it", async () => {
    signIn("manager");
    const { calls } = fakeService({ grants: ["gems.admin"] });
    const res = await put({ kind: "course", gems_id: 9, target_id: COURSE });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind: "course", gems_id: 9, target_id: COURSE });
    expect(writes(calls)).toHaveLength(1);
    expect(writes(calls)[0]).toMatchObject({
      table: "gems_course_matches",
      op: "upsert",
      payload: { gems_course_product_id: 9, course_id: COURSE, updated_by: USER },
    });
    // A match writes nothing to the events: the import applies it.
    expect(calls.some((c) => c.table === "gems_training_events")).toBe(false);
  });

  it("removes a match when the target is null", async () => {
    signIn("manager");
    const { calls } = fakeService({ grants: ["gems.admin"] });
    expect((await put({ kind: "instructor", gems_id: 4, target_id: null })).status).toBe(200);
    expect(writes(calls)).toEqual([
      { table: "gems_instructor_matches", op: "delete", payload: undefined, filters: [["eq", ["gems_instructor_id", 4]]] },
    ]);
  });

  it("matches an instructor only to an active member of staff", async () => {
    signIn("manager");
    let found: unknown = null;
    const { calls } = fakeService({ grants: ["gems.admin"], respond: (c) => (c.table === "users" ? { data: found } : {}) });

    const refused = await put({ kind: "instructor", gems_id: 4, target_id: OTHER });
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toBe("Choose an active member of staff");
    expect(writes(calls)).toEqual([]);
    expect(calls.find((c) => c.table === "users")!.filters).toEqual([
      ["eq", ["id", OTHER]],
      ["eq", ["status", "active"]],
      ["in", ["role", ["instructor", "manager", "admin", "super_admin"]]],
    ]);

    found = { id: OTHER };
    expect((await put({ kind: "instructor", gems_id: 4, target_id: OTHER })).status).toBe(200);
    expect(writes(calls)).toHaveLength(1);
    expect(writes(calls)[0]).toMatchObject({
      table: "gems_instructor_matches",
      op: "upsert",
      payload: { gems_instructor_id: 4, user_id: OTHER, updated_by: USER },
    });
  });

  it("answers 400 for a course that does not exist, and for a request it cannot read", async () => {
    signIn("manager");
    const { calls } = fakeService({
      grants: ["gems.admin"],
      respond: (c) => (c.op === "upsert" ? { error: { code: "23503", message: "violates foreign key constraint" } } : {}),
    });
    expect((await put({ kind: "course", gems_id: 9, target_id: COURSE })).status).toBe(400);

    const before = writes(calls).length;
    for (const bad of [
      { kind: "customer", gems_id: 9, target_id: COURSE },
      { kind: "course", gems_id: 0, target_id: COURSE },
      { kind: "course", gems_id: 1.5, target_id: COURSE },
      { kind: "course", gems_id: "9", target_id: COURSE },
      { kind: "course", gems_id: 9, target_id: "not-an-id" },
      { kind: "course", gems_id: 9 },
      { kind: "course", gems_id: 9, target_id: COURSE, updated_by: OTHER },
    ]) {
      expect((await put(bad)).status).toBe(400);
    }
    expect(writes(calls)).toHaveLength(before);
  });
});
