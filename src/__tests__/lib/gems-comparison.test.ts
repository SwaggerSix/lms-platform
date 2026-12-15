import { describe, it, expect } from "vitest";
import { fieldLabel, freshnessWarnings } from "@/components/gems/comparison";
import type { Freshness } from "@/lib/gems/import/compare";

// What the Compare screen says about the copy of GEMS it compares with.

const NOW = new Date("2031-01-10T13:00:00Z");
const run = (startedAt: string, status = "completed") => ({ started_at: startedAt, completed_at: null, status });

/** A copy of GEMS that is being kept up to date. */
const fresh = (over: Partial<Freshness> = {}): Freshness => ({
  last_mirror_run: run("2031-01-10T12:45:00Z"),
  last_import_run: run("2031-01-10T12:55:00Z"),
  oldest_event_read_at: "2031-01-02T09:45:00Z",
  catch_up_position: 400,
  catch_up_stalled: false,
  ...over,
});

describe("freshnessWarnings", () => {
  it("says nothing while GEMS is read and imported every hour", () => {
    expect(freshnessWarnings(fresh(), NOW)).toEqual([]);
    // A run or two missed is not yet a fault, and a run in progress is not a failure.
    expect(freshnessWarnings(fresh({ last_mirror_run: run("2031-01-10T10:45:00Z", "running") }), NOW)).toEqual([]);
  });

  it("says when GEMS or the import has never run", () => {
    expect(freshnessWarnings(fresh({ last_mirror_run: null, last_import_run: null, oldest_event_read_at: null }), NOW)).toEqual([
      "GEMS has not been read yet, so there is nothing to compare with.",
      "The import has not run yet.",
    ]);
  });

  it("says when GEMS has not been read, or the import has not run, for three hours", () => {
    expect(freshnessWarnings(fresh({ last_mirror_run: run("2031-01-10T07:45:00Z") }), NOW)).toEqual([
      "GEMS was last read 5 hours ago. It should be read every hour.",
    ]);
    expect(freshnessWarnings(fresh({ last_import_run: run("2031-01-10T09:55:00Z") }), NOW)).toEqual([
      "The import last ran 3 hours ago. Check that the hourly import is turned on.",
    ]);
  });

  it("says when the last read of GEMS did not finish cleanly", () => {
    expect(freshnessWarnings(fresh({ last_mirror_run: run("2031-01-10T12:45:00Z", "partial") }), NOW)).toEqual([
      "The last read of GEMS did not finish cleanly (partial).",
    ]);
  });

  it("says where the catch-up through past events has stopped", () => {
    expect(freshnessWarnings(fresh({ catch_up_stalled: true, catch_up_position: 9111 }), NOW)).toEqual([
      "The catch-up through past events has stopped at GEMS event id 9111. Past events after it are not being read.",
    ]);
  });

  it("says when some events have gone three weeks without being read", () => {
    expect(freshnessWarnings(fresh({ oldest_event_read_at: "2030-12-21T12:00:00Z" }), NOW)).toEqual([]);
    expect(freshnessWarnings(fresh({ oldest_event_read_at: "2030-12-11T12:00:00Z" }), NOW)).toEqual([
      "Some GEMS events have not been read again for 30 days.",
    ]);
  });
});

describe("fieldLabel", () => {
  it("puts a column name into words", () => {
    expect(fieldLabel("city")).toBe("city");
    expect(fieldLabel("address_line1")).toBe("address line1");
    expect(fieldLabel("training_location_id")).toBe("training location");
  });
});
