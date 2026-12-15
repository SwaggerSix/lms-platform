import { describe, it, expect } from "vitest";
import {
  getField,
  hashPayload,
  planChanges,
  planEventReads,
  readId,
  rowsToRecords,
  scalarize,
  toRecord,
  withoutFields,
  type ExistingRecord,
} from "@/lib/integrations/gems/mirror/plan";

// All data here is fictional.

const existing = (entries: Array<[string, Partial<ExistingRecord>]>) =>
  new Map<string, ExistingRecord>(
    entries.map(([gemsId, r]) => [
      gemsId,
      { id: `row-${gemsId}`, hash: "h", missing: false, eventDate: null, ...r },
    ])
  );

describe("scalarize", () => {
  it("keeps a row's own fields and drops nested objects, arrays and .NET tags", () => {
    expect(
      scalarize({
        $id: "1",
        eventId: 7,
        eventCode: "TEST-0007",
        locked: false,
        dueDate: null,
        customer: { customerId: 1 },
        expenses: [1, 2],
      })
    ).toEqual({ eventId: 7, eventCode: "TEST-0007", locked: false, dueDate: null });
  });

  it("returns an empty payload for non-objects", () => {
    expect(scalarize(null)).toEqual({});
    expect(scalarize([1])).toEqual({});
    expect(scalarize("x")).toEqual({});
  });
});

describe("hashPayload", () => {
  it("ignores field order and changes when a value changes", () => {
    expect(hashPayload({ a: 1, b: "x" })).toBe(hashPayload({ b: "x", a: 1 }));
    expect(hashPayload({ a: 1, b: "x" })).not.toBe(hashPayload({ a: 2, b: "x" }));
  });
});

describe("ids", () => {
  it("matches id fields case-insensitively", () => {
    expect(getField({ cpoId: 4 }, "cpoid")).toBe(4);
    expect(readId({ CPOID: "12 " }, "cpoId")).toBe("12");
  });

  it("treats missing, empty and non-scalar ids as absent", () => {
    expect(readId({}, "eventId")).toBeNull();
    expect(readId({ eventId: "" }, "eventId")).toBeNull();
    expect(readId({ eventId: { x: 1 } }, "eventId")).toBeNull();
    expect(readId({ eventId: Number.NaN }, "eventId")).toBeNull();
  });
});

describe("withoutFields", () => {
  it("drops the named properties whatever their case, and nothing else", () => {
    const row = { eventId: 7, CreateDate: "2031-01-10T12:00:00", modifyDate: "2030-06-01T09:00:00" };
    expect(withoutFields(row, ["createDate"])).toEqual({ eventId: 7, modifyDate: "2030-06-01T09:00:00" });
    expect(row).toHaveProperty("CreateDate"); // the row passed in is left as it was
  });

  it("returns anything that is not a row unchanged", () => {
    expect(withoutFields(null, ["a"])).toBeNull();
    expect(withoutFields("x", ["a"])).toBe("x");
    expect(withoutFields([{ a: 1 }], ["a"])).toEqual([{ a: 1 }]);
  });
});

describe("toRecord", () => {
  it("takes an event's date from the string, and drops .NET's empty date", () => {
    expect(toRecord("TrainingEvent", "1", { startDate: "2026-05-04T00:00:00" }, true).eventDate).toBe("2026-05-04");
    expect(toRecord("TrainingEvent", "1", { startDate: "0001-01-01T00:00:00" }, true).eventDate).toBeNull();
    expect(toRecord("Customer", "1", { startDate: "2026-05-04T00:00:00" }).eventDate).toBeNull();
  });
});

describe("rowsToRecords", () => {
  it("splits child rows into their own entity and counts rows without ids", () => {
    const { records, withoutId } = rowsToRecords(
      "CustomersPo",
      "cpoid",
      [
        { cpoId: 1, cpocode: "PO-A", customersPodetails: [{ cpodetailId: 10 }, { cpodetailId: 11 }, { note: "x" }] },
        { cpocode: "no id" },
      ],
      [{ key: "customersPodetails", entity: "CustomersPodetail", idField: "cpodetailId" }]
    );
    expect(records.get("CustomersPo")!.map((r) => r.gemsId)).toEqual(["1"]);
    expect(records.get("CustomersPo")![0].payload).toEqual({ cpoId: 1, cpocode: "PO-A" });
    expect(records.get("CustomersPodetail")!.map((r) => r.gemsId)).toEqual(["10", "11"]);
    expect(withoutId.get("CustomersPo")).toBe(1);
    expect(withoutId.get("CustomersPodetail")).toBe(1);
  });

  it("reads child rows from the list wrapper GEMS writes, and counts the parents that carried a list", () => {
    const { records, parentsWithList } = rowsToRecords(
      "CustomersPo",
      "cpoid",
      [
        // As the client hands rows on: "$id" tags gone, nested lists still wrapped in "$values".
        { cpoId: 1, customersPoDetails: { $values: [{ cpodetailId: 10, qty: 2 }, { cpodetailId: 11 }] } },
        { cpoId: 2, customersPodetails: { $values: [] } },
        { cpoId: 3, customersPodetails: null },
        { cpoId: 4 },
        { cpoId: 5, customersPodetails: { note: "not a list" } },
      ],
      [{ key: "customersPodetails", entity: "CustomersPodetail", idField: "cpodetailId" }]
    );
    expect(records.get("CustomersPo")!.map((r) => r.gemsId)).toEqual(["1", "2", "3", "4", "5"]);
    expect(records.get("CustomersPodetail")!.map((r) => r.gemsId)).toEqual(["10", "11"]);
    expect(records.get("CustomersPodetail")![0].payload).toEqual({ cpodetailId: 10, qty: 2 });
    // PO 1 (two lines) and PO 2 (an empty list) carried a list; the others did not.
    expect(parentsWithList.get("CustomersPodetail")).toBe(2);
    expect(parentsWithList.has("CustomersPo")).toBe(false);
  });
});

describe("planChanges", () => {
  const rec = (gemsId: string, value: number) => toRecord("Customer", gemsId, { customerId: Number(gemsId), value });

  it("creates new records, rewrites changed ones and only refreshes unchanged ones", () => {
    const same = rec("2", 1);
    const plan = planChanges(
      existing([
        ["2", { hash: same.hash }],
        ["3", { hash: "old" }],
      ]),
      [rec("1", 1), same, rec("3", 9)],
      { complete: false }
    );
    expect(plan.upserts.map((r) => r.gemsId).sort()).toEqual(["1", "3"]);
    expect(plan.seen).toEqual(["row-2"]);
    expect(plan.stats).toEqual({ created: 1, changed: 1, unchanged: 1, missing: 0 });
  });

  it("marks records missing from a complete list, but not from a partial read", () => {
    const prior = existing([["5", {}], ["6", { missing: true }]]);
    expect(planChanges(prior, [], { complete: true }).markMissing).toEqual(["row-5"]);
    expect(planChanges(prior, [], { complete: false }).markMissing).toEqual([]);
    // A 404 by id marks one missing even in a partial read; already-missing stays as is.
    expect(planChanges(prior, [], { complete: false, goneIds: ["5", "6"] }).markMissing).toEqual(["row-5"]);
  });

  it("refreshes a record that comes back after going missing", () => {
    const back = rec("5", 1);
    const plan = planChanges(existing([["5", { hash: back.hash, missing: true }]]), [back], { complete: true });
    expect(plan.seen).toEqual(["row-5"]);
    expect(plan.upserts).toEqual([]);
  });

  it("keeps the last row when GEMS repeats an id", () => {
    const plan = planChanges(new Map(), [rec("1", 1), rec("1", 2)], { complete: true });
    expect(plan.upserts).toHaveLength(1);
    expect(plan.upserts[0].payload.value).toBe(2);
  });
});

describe("planEventReads", () => {
  const base = { upcomingIds: new Set<string>(), recentSince: "2026-06-01", prevCursor: null, budget: 10 };

  it("re-reads recent past events newest first, skipping upcoming and missing ones", () => {
    const plan = planEventReads({
      ...base,
      budget: 3,
      upcomingIds: new Set(["4"]),
      existing: existing([
        ["1", { eventDate: "2026-07-01" }],
        ["2", { eventDate: "2026-09-01" }],
        ["3", { eventDate: "2025-01-01" }], // too old
        ["4", { eventDate: "2026-12-20" }], // in the search already
        ["5", { eventDate: "2026-08-01", missing: true }],
      ]),
    });
    expect(plan.recent).toEqual(["2", "1"]);
    expect(plan.sweep).toEqual(["3"]); // the one slot left goes to the sweep
  });

  it("sweeps upward from the cursor and wraps past the highest known id", () => {
    const plan = planEventReads({
      ...base,
      budget: 4,
      prevCursor: 4,
      existing: existing([["6", {}]]),
    });
    expect(plan.sweep).toEqual(["5", "6", "1", "2"]);
    expect(plan.sweepCursor).toBe(2);
  });

  it("includes ids the LMS has never seen, so new past events are found", () => {
    const plan = planEventReads({ ...base, existing: existing([["3", {}]]), upcomingIds: new Set(["5"]) });
    expect(plan.sweep).toEqual(["1", "2", "3", "4"]);
  });

  it("restarts at 1 when the cursor is past every known id", () => {
    const plan = planEventReads({ ...base, budget: 1, prevCursor: 99, existing: existing([["3", {}]]) });
    expect(plan.sweep).toEqual(["1"]);
  });

  it("stops after one full cycle when everything is skipped, and reads nothing with no ids", () => {
    const allUpcoming = planEventReads({ ...base, upcomingIds: new Set(["1", "2"]), existing: new Map() });
    expect(allUpcoming.sweep).toEqual([]);
    const none = planEventReads({ ...base, existing: new Map() });
    expect(none).toEqual({ recent: [], sweep: [], sweepCursor: null });
  });

  describe("when recent events alone would fill the budget", () => {
    // Nine recent events (ids 1-9, the higher the newer) and one old one (12).
    const crowded = existing([
      ...Array.from({ length: 9 }, (_, i): [string, Partial<ExistingRecord>] => [String(i + 1), { eventDate: `2026-09-0${i + 1}` }]),
      ["12", { eventDate: "2025-01-01" }],
    ]);

    it("keeps a third of it for the sweep, so the sweep still moves on", () => {
      const plan = planEventReads({ ...base, budget: 6, prevCursor: 9, existing: crowded });
      expect(plan.recent).toEqual(["9", "8", "7", "6"]);
      expect(plan.sweep).toEqual(["10", "11"]);
      expect(plan.sweepCursor).toBe(11);
    });

    it("reads every other id within one cycle of the sweep: unseen ones and the recent events it had no room for", () => {
      const read = new Set<string>();
      let cursor: number | null = 9;
      for (let run = 0; run < 4; run++) {
        const plan = planEventReads({ ...base, budget: 6, prevCursor: cursor, existing: crowded });
        plan.sweep.forEach((id) => read.add(id));
        cursor = plan.sweepCursor;
      }
      expect([...read].sort((a, b) => Number(a) - Number(b))).toEqual(["1", "2", "3", "4", "5", "10", "11", "12"]);
    });

    it("leaves the sweep 50 of the default 150 reads", () => {
      const many = existing(
        Array.from({ length: 150 }, (_, i): [string, Partial<ExistingRecord>] => [String(i + 1), { eventDate: "2026-11-21" }])
      );
      const plan = planEventReads({ ...base, budget: 150, prevCursor: 150, existing: new Map([...many, ...existing([["500", {}]])]) });
      expect(plan.recent).toHaveLength(100);
      expect(plan.sweep).toHaveLength(50);
      expect(plan.sweepCursor).toBe(200);
    });
  });

  it("treats a zero or negative budget as no reads", () => {
    const plan = planEventReads({ ...base, budget: -5, existing: existing([["1", { eventDate: "2026-07-01" }]]) });
    expect(plan.recent).toEqual([]);
    expect(plan.sweep).toEqual([]);
  });
});
