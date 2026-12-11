import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/integrations/gems/auth", () => ({ getAccessToken: vi.fn(async () => "test-token") }));

import { createServiceClient } from "@/lib/supabase/service";
import { mirrorGems } from "@/lib/integrations/gems/mirror/sync";

// A whole mirror run against a fake database and a fake GEMS. All data is fictional.

const INTEGRATION = "11111111-1111-4111-8111-111111111111";
const RUN = "22222222-2222-4222-8222-222222222222";

interface Call {
  table: string;
  op: string;
  args: unknown[];
  filters: Array<[string, unknown[]]>;
}

/**
 * A stand-in for the Supabase client: each query is recorded, and answered
 * by `respond(call)` when awaited or ended with single()/maybeSingle().
 */
function fakeService(respond: (call: Call) => { data: unknown; error: unknown }) {
  const calls: Call[] = [];
  const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const from = (table: string) => {
    const call: Call = { table, op: "select", args: [], filters: [] };
    calls.push(call);
    const builder: Record<string, unknown> = {};
    for (const op of ["select", "insert", "update"]) {
      builder[op] = (...args: unknown[]) => {
        if (op !== "select" || call.op === "select") {
          call.op = op;
          call.args = args;
        }
        return builder;
      };
    }
    for (const f of ["eq", "in", "gte", "order", "limit", "range"]) {
      builder[f] = (...args: unknown[]) => {
        call.filters.push([f, args]);
        return builder;
      };
    }
    builder.single = async () => respond(call);
    builder.maybeSingle = async () => respond(call);
    builder.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
      Promise.resolve(respond(call)).then(ok, bad);
    return builder;
  };
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    rpcs.push({ fn, args });
    return { data: 0, error: null };
  };
  return { client: { from, rpc }, calls, rpcs };
}

function gemsFetch(routes: Record<string, unknown>) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/api/TrainingEvent" && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      const year = String(body.earliestDate).slice(0, 4);
      const events = (routes[`search:${year}`] as unknown[]) ?? [];
      return new Response(JSON.stringify({ queryResults: { $values: events }, totalCount: events.length }));
    }
    if (path in routes) return new Response(JSON.stringify(routes[path]));
    return new Response("", { status: 404, statusText: "Not Found" });
  });
}

const enabledIntegration = {
  id: INTEGRATION,
  provider: "gems",
  is_active: true,
  config: { api_base: "https://gems.example.test", mirror_enabled: true, mirror_event_reads_per_run: 5 },
};

function standardResponder(integration = enabledIntegration) {
  return (call: Call) => {
    if (call.table === "external_integrations") return { data: integration, error: null };
    if (call.table === "gems_mirror_runs" && call.op === "insert") return { data: { id: RUN }, error: null };
    // No run in progress, no earlier run, nothing mirrored yet; updates succeed.
    return { data: call.op === "select" ? [] : null, error: null };
  };
}

describe("mirrorGems", () => {
  beforeEach(() => vi.mocked(createServiceClient).mockReset());
  afterEach(() => vi.unstubAllGlobals());

  it("does nothing, and never calls GEMS, unless the mirror is enabled", async () => {
    const fake = fakeService(
      standardResponder({ ...enabledIntegration, config: { api_base: "https://gems.example.test" } } as never)
    );
    vi.mocked(createServiceClient).mockReturnValue(fake.client as never);
    const fetchMock = gemsFetch({});
    vi.stubGlobal("fetch", fetchMock);

    const result = await mirrorGems(INTEGRATION);

    expect(result.status).toBe("skipped");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fake.calls.some((c) => c.table === "gems_mirror_runs")).toBe(false);
  });

  it("skips when another run is in progress", async () => {
    const fake = fakeService((call) =>
      call.table === "gems_mirror_runs" && call.op === "select"
        ? { data: [{ id: "other-run" }], error: null }
        : standardResponder()(call)
    );
    vi.mocked(createServiceClient).mockReturnValue(fake.client as never);
    vi.stubGlobal("fetch", gemsFetch({}));

    const result = await mirrorGems(INTEGRATION);

    expect(result).toMatchObject({ status: "skipped", reason: expect.stringContaining("in progress") });
  });

  it("mirrors purchase order lines from GEMS's own JSON, and says how many POs carried a list", async () => {
    const fake = fakeService(standardResponder());
    vi.mocked(createServiceClient).mockReturnValue(fake.client as never);
    // Exactly as .NET writes it: every object tagged "$id", every list wrapped in "$values".
    const poList = (pos: unknown[]) => ({ $id: "1", $values: pos });
    vi.stubGlobal(
      "fetch",
      gemsFetch({
        "/api/CustomerPO": poList([
          {
            $id: "2", cpoId: 1, cpocode: "PO-A",
            customersPodetails: { $id: "3", $values: [{ $id: "4", cpodetailId: 10, qty: 2 }, { $id: "5", cpodetailId: 11, qty: 1 }] },
          },
          { $id: "6", cpoId: 2, cpocode: "PO-B", customersPodetails: { $id: "7", $values: [] } },
        ]),
      })
    );

    const result = await mirrorGems(INTEGRATION, { now: new Date("2026-12-10T12:00:00Z") });

    expect(result.errors).toEqual([]);
    expect(result.stats.CustomersPo).toMatchObject({ fetched: 2, created: 2 });
    expect(result.stats.CustomersPo).not.toHaveProperty("parents_with_list");
    expect(result.stats.CustomersPodetail).toMatchObject({ fetched: 2, created: 2, parents_with_list: 2 });
    const written = fake.rpcs.flatMap((r) => r.args.p_records as Array<Record<string, unknown>>);
    const lines = written.filter((r) => r.entity === "CustomersPodetail");
    expect(lines.map((l) => l.gems_id).sort()).toEqual(["10", "11"]);
    expect(lines.find((l) => l.gems_id === "10")!.payload).toEqual({ cpodetailId: 10, qty: 2 });
  });

  it("reports a purchase order list that carries no line lists at all", async () => {
    const fake = fakeService(standardResponder());
    vi.mocked(createServiceClient).mockReturnValue(fake.client as never);
    vi.stubGlobal("fetch", gemsFetch({ "/api/CustomerPO": { $id: "1", $values: [{ $id: "2", cpoId: 1 }, { $id: "3", cpoId: 2 }] } }));

    const result = await mirrorGems(INTEGRATION, { now: new Date("2026-12-10T12:00:00Z") });

    expect(result.stats.CustomersPo).toMatchObject({ fetched: 2 });
    expect(result.stats.CustomersPodetail).toMatchObject({ fetched: 0, parents_with_list: 0 });
  });

  it("mirrors lists, upcoming events and past events, and records the run", async () => {
    const fake = fakeService(standardResponder());
    vi.mocked(createServiceClient).mockReturnValue(fake.client as never);
    vi.stubGlobal(
      "fetch",
      gemsFetch({
        "/api/Customer/": { $values: [{ customerId: 1, customerName: "Example Agency A" }, { customerId: 2 }] },
        "search:2027": [{ eventId: 3, eventCode: "TEST-0003", startDate: "2027-02-01T00:00:00", customer: { customerId: 1 } }],
        "/api/TrainingEvent/3": { eventId: 3, eventCode: "TEST-0003", startDate: "2027-02-01T00:00:00", customer: { customerId: 1 } },
        "/api/TrainingEvent/1": { eventId: 1, eventCode: "TEST-0001", startDate: "2026-03-01T00:00:00" },
        // /api/TrainingEvent/2 answers 404: never existed here, so nothing is marked missing.
      })
    );

    const result = await mirrorGems(INTEGRATION, { now: new Date("2026-12-10T12:00:00Z") });

    expect(result.status).toBe("completed");
    expect(result.errors).toEqual([]);
    expect(result.stats.Customer).toMatchObject({ fetched: 2, created: 2 });
    expect(result.stats.Division).toMatchObject({ unavailable: true });
    expect(result.stats.TrainingEvent).toMatchObject({ fetched: 2, created: 2, missing: 0 });

    const written = fake.rpcs.flatMap((r) => r.args.p_records as Array<Record<string, unknown>>);
    expect(fake.rpcs.every((r) => r.fn === "gems_mirror_upsert" && r.args.p_run_id === RUN)).toBe(true);
    const events = written.filter((r) => r.entity === "TrainingEvent");
    expect(events.map((e) => e.gems_id).sort()).toEqual(["1", "3"]);
    expect(events.find((e) => e.gems_id === "3")).toMatchObject({ event_date: "2027-02-01" });
    // Nested objects are mirrored as their own entities, not inside the event.
    expect(events.find((e) => e.gems_id === "3")!.payload).not.toHaveProperty("customer");

    const finish = fake.calls.find((c) => c.table === "gems_mirror_runs" && c.op === "update")!;
    expect(finish.args[0]).toMatchObject({ status: "completed", sweep_cursor: 2 });
  });

  it("stores an upcoming event as read by id, with the course and instructor GEMS's search leaves blank", async () => {
    // The search sends the ids blank and stamps createDate with the time of the read.
    const searched = { eventId: 3, eventCode: "TEST-0003", startDate: "2027-02-01T00:00:00", courseProductId: null, instructorId: null, trainingPocId: null };
    const event = { ...searched, courseProductId: 7, instructorId: 4, trainingPocId: 12, createDate: "2026-11-01T09:00:00" };
    const past = { eventId: 1, eventCode: "TEST-0001", startDate: "2026-03-01T00:00:00", createDate: "2024-05-06T07:08:09" };
    // What the first run stored for the two events, as the second run finds it.
    let stored: Array<Record<string, unknown>> = [];
    const responder = (call: Call) =>
      call.table === "gems_mirror_records" && call.op === "select" && call.filters.some(([f, a]) => f === "eq" && a[1] === "TrainingEvent")
        ? { data: stored, error: null }
        : standardResponder()(call);
    const runAt = async (readTime: string) => {
      const fake = fakeService(responder);
      vi.mocked(createServiceClient).mockReturnValue(fake.client as never);
      vi.stubGlobal(
        "fetch",
        gemsFetch({ "search:2027": [{ ...searched, createDate: readTime }], "/api/TrainingEvent/3": event, "/api/TrainingEvent/1": past })
      );
      const result = await mirrorGems(INTEGRATION, { now: new Date("2026-12-10T12:00:00Z") });
      const written = fake.rpcs
        .flatMap((r) => r.args.p_records as Array<Record<string, unknown>>)
        .filter((r) => r.entity === "TrainingEvent");
      return { result, written };
    };

    const first = await runAt("2026-12-10T12:00:01");
    expect(first.result.stats.TrainingEvent).toMatchObject({ fetched: 2, created: 2 });
    const byId = (id: string) => first.written.find((r) => r.gems_id === id)!;
    // Each event is stored as its read by id returned it: the upcoming one
    // with its course, instructor and contact, and its real creation date.
    expect(byId("3").payload).toEqual(event);
    expect(byId("1").payload).toEqual(past);

    stored = first.written.map((r) => ({
      id: `rec-${r.gems_id}`, gems_id: r.gems_id, payload_hash: r.payload_hash, missing_since: null, event_date: r.event_date,
    }));
    const second = await runAt("2026-12-10T13:00:01");
    // An hour later the search has restamped createDate; nothing counts as changed.
    expect(second.result.stats.TrainingEvent).toMatchObject({ fetched: 2, created: 0, changed: 0, unchanged: 2 });
    expect(second.written).toEqual([]);
  });

  describe("an upcoming event that cannot be read by id", () => {
    const searched = { eventId: 3, eventCode: "TEST-0003", startDate: "2027-02-01T00:00:00", courseProductId: null };
    const eventRecords = (stored: unknown[]) => (call: Call) =>
      call.table === "gems_mirror_records" && call.op === "select" && call.filters.some(([f, a]) => f === "eq" && a[1] === "TrainingEvent")
        ? { data: stored, error: null }
        : standardResponder()(call);
    /** GEMS with event 3 in the search and its read by id failing with `status`. */
    const run = async (stored: unknown[], status: number) => {
      const fake = fakeService(eventRecords(stored));
      vi.mocked(createServiceClient).mockReturnValue(fake.client as never);
      const base = gemsFetch({ "search:2027": [{ ...searched, createDate: "2026-12-10T12:00:01" }] });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: RequestInit) =>
          new URL(url).pathname === "/api/TrainingEvent/3" ? new Response("", { status, statusText: "Failed" }) : base(url, init)
        )
      );
      const result = await mirrorGems(INTEGRATION, { now: new Date("2026-12-10T12:00:00Z") });
      const written = fake.rpcs
        .flatMap((r) => r.args.p_records as Array<Record<string, unknown>>)
        .filter((r) => r.entity === "TrainingEvent");
      return { result, written, fake };
    };

    it("is stored from the search when the mirror has never held it, and the failure is reported", async () => {
      const { result, written } = await run([], 500);
      expect(result.status).toBe("partial");
      expect(result.errors).toEqual([expect.stringContaining("Event 3")]);
      expect(result.stats.TrainingEvent).toMatchObject({ fetched: 1, created: 1 });
      // Without the search's read time, so the next read does not differ by it alone.
      expect(written.map((r) => r.payload)).toEqual([searched]);
    });

    it.each([500, 404])("is left as the mirror holds it, and not marked missing, when the read answers %i", async (status) => {
      const held = [{ id: "rec-3", gems_id: "3", payload_hash: "hash-of-the-full-event", missing_since: null, event_date: "2027-02-01" }];
      const { result, written, fake } = await run(held, status);
      expect(result.errors).toEqual([expect.stringContaining("Event 3")]);
      // Not overwritten with the search's blank course, and not counted as read.
      expect(written).toEqual([]);
      expect(result.stats.TrainingEvent).toMatchObject({ fetched: 0, changed: 0, missing: 0 });
      expect(fake.calls.filter((c) => c.table === "gems_mirror_records" && c.op === "update")).toEqual([]);
    });
  });

  it("reads every upcoming event by id without spending the budget for past events", async () => {
    const fake = fakeService(
      standardResponder({ ...enabledIntegration, config: { ...enabledIntegration.config, mirror_event_reads_per_run: 1 } })
    );
    vi.mocked(createServiceClient).mockReturnValue(fake.client as never);
    const event = (id: number) => ({ eventId: id, eventCode: `TEST-000${id}`, startDate: "2027-02-01T00:00:00" });
    const fetchMock = gemsFetch({
      "search:2027": [event(3), event(4)],
      "/api/TrainingEvent/3": event(3),
      "/api/TrainingEvent/4": event(4),
      "/api/TrainingEvent/1": { ...event(1), startDate: "2024-02-01T00:00:00" },
      "/api/TrainingEvent/2": { ...event(2), startDate: "2024-03-01T00:00:00" },
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await mirrorGems(INTEGRATION, { now: new Date("2026-12-10T12:00:00Z") });

    const readById = fetchMock.mock.calls.map((c) => new URL(c[0]).pathname).filter((path) => path.startsWith("/api/TrainingEvent/"));
    // Both upcoming events first, then the one past event the budget allows.
    expect(readById).toEqual(["/api/TrainingEvent/3", "/api/TrainingEvent/4", "/api/TrainingEvent/1"]);
    expect(result.status).toBe("completed");
    expect(result.stats.TrainingEvent).toMatchObject({ fetched: 3, created: 3 });
  });

  it("reports a failing endpoint on a partial run and carries on", async () => {
    const fake = fakeService(standardResponder());
    vi.mocked(createServiceClient).mockReturnValue(fake.client as never);
    const base = gemsFetch({ "/api/Customer/": { $values: [{ customerId: 1 }] } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) =>
        new URL(url).pathname === "/api/Instructor"
          ? new Response("", { status: 500, statusText: "Server Error" })
          : base(url, init)
      )
    );

    const result = await mirrorGems(INTEGRATION, { now: new Date("2026-12-10T12:00:00Z") });

    expect(result.status).toBe("partial");
    expect(result.errors).toEqual([expect.stringContaining("Instructor")]);
    expect(result.stats.Customer).toMatchObject({ fetched: 1, created: 1 });
  });

  describe("a list GEMS answers with something other than JSON", () => {
    // What the live GEMS serves, with status 200, for an /api path it does not have.
    const APP_PAGE = "<!DOCTYPE html><html><body>Example app page</body></html>";

    /** A fake GEMS with one customer, where /api/Instructor answers 200 with `body`. */
    function fetchWithInstructorBody(body: string) {
      const base = gemsFetch({ "/api/Customer/": { $values: [{ customerId: 1 }] } });
      return vi.fn(async (url: string, init?: RequestInit) =>
        new URL(url).pathname === "/api/Instructor" ? new Response(body) : base(url, init)
      );
    }

    /** Like standardResponder, with `stored` instructors already in the mirror. */
    function responderWithInstructors(stored: number) {
      const standard = standardResponder();
      return (call: Call) => {
        const isInstructors =
          call.table === "gems_mirror_records" &&
          call.op === "select" &&
          call.filters.some(([f, args]) => f === "eq" && args[0] === "entity" && args[1] === "Instructor");
        if (!isInstructors) return standard(call);
        return { data: Array.from({ length: stored }, (_, i) => ({ id: `stored-${i}` })), error: null };
      };
    }

    it("reports a web page as unavailable when the list has never returned records", async () => {
      const fake = fakeService(responderWithInstructors(0));
      vi.mocked(createServiceClient).mockReturnValue(fake.client as never);
      vi.stubGlobal("fetch", fetchWithInstructorBody(APP_PAGE));

      const result = await mirrorGems(INTEGRATION, { now: new Date("2026-12-10T12:00:00Z") });

      expect(result.status).toBe("completed");
      expect(result.errors).toEqual([]);
      expect(result.stats.Instructor).toEqual({
        fetched: 0, created: 0, changed: 0, unchanged: 0, missing: 0, unavailable: true,
      });
      expect(result.stats.Customer).toMatchObject({ fetched: 1, created: 1 });
    });

    it("keeps a web page as an error when the list has returned records before", async () => {
      const fake = fakeService(responderWithInstructors(1));
      vi.mocked(createServiceClient).mockReturnValue(fake.client as never);
      vi.stubGlobal("fetch", fetchWithInstructorBody(APP_PAGE));

      const result = await mirrorGems(INTEGRATION, { now: new Date("2026-12-10T12:00:00Z") });

      expect(result.status).toBe("partial");
      expect(result.errors).toEqual(["Instructor: GEMS API GET /api/Instructor answered with a web page instead of data"]);
      expect(result.stats.Instructor).toBeUndefined();
      // The stored instructors are left alone: nothing is marked missing.
      expect(fake.calls.some((c) => c.table === "gems_mirror_records" && c.op === "update")).toBe(false);
    });

    it("keeps a web page as an error when the mirror cannot be checked", async () => {
      const standard = standardResponder();
      const fake = fakeService((call) =>
        call.table === "gems_mirror_records" && call.filters.some(([f]) => f === "limit")
          ? { data: null, error: { message: "database unreachable" } }
          : standard(call)
      );
      vi.mocked(createServiceClient).mockReturnValue(fake.client as never);
      vi.stubGlobal("fetch", fetchWithInstructorBody(APP_PAGE));

      const result = await mirrorGems(INTEGRATION, { now: new Date("2026-12-10T12:00:00Z") });

      expect(result.status).toBe("partial");
      expect(result.errors).toEqual([expect.stringContaining("Instructor")]);
    });

    it("keeps any other unreadable body as an error, without quoting it", async () => {
      const fake = fakeService(responderWithInstructors(0));
      vi.mocked(createServiceClient).mockReturnValue(fake.client as never);
      vi.stubGlobal("fetch", fetchWithInstructorBody("Example private text"));

      const result = await mirrorGems(INTEGRATION, { now: new Date("2026-12-10T12:00:00Z") });

      expect(result.status).toBe("partial");
      expect(result.errors).toEqual([
        "Instructor: GEMS API GET /api/Instructor answered with something that is not JSON",
      ]);
    });
  });
});
