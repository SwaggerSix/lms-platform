import { describe, it, expect } from "vitest";
import { sessionTimes } from "@/components/gems/event-class-sessions";
import { formChanges, formatDate, formatDateRange, personName } from "@/components/gems/format";
import { optionsFor } from "@/components/gems/use-gems-lookups";

// Helpers behind the GEMS screens. All data is fictional.

describe("formChanges", () => {
  it("sends only filled-in fields for a new record", () => {
    expect(formChanges({ name: "Example Agency", city: "", is_active: true }, null)).toEqual({
      name: "Example Agency",
      is_active: true,
    });
  });

  it("sends only what changed on an edit, and null for an emptied field", () => {
    const original = { name: "Example Agency", city: "Springfield", phone: null, is_active: true };
    const form = { name: "Example Agency", city: "", phone: "555-0100", is_active: true };
    expect(formChanges(form, original)).toEqual({ city: null, phone: "555-0100" });
  });

  it("treats empty text and null as the same value", () => {
    expect(formChanges({ notes: "" }, { notes: null })).toEqual({});
    expect(formChanges({ notes: "" }, { notes: "" })).toEqual({});
    expect(formChanges({ notes: "" }, {})).toEqual({});
  });

  it("reports a checkbox that was switched off", () => {
    expect(formChanges({ is_active: false }, { is_active: true })).toEqual({ is_active: false });
  });
});

describe("dates and names", () => {
  it("shows a date as written, not shifted a day by the time zone", () => {
    expect(formatDate("2027-03-01")).toBe("Mar 1, 2027");
    expect(formatDate("2027-12-31")).toBe("Dec 31, 2027");
    expect(formatDate(null)).toBe("");
    expect(formatDate("not a date")).toBe("");
  });

  it("shows one date for a one-day event and a range otherwise", () => {
    expect(formatDateRange("2027-03-01", "2027-03-01")).toBe("Mar 1, 2027");
    expect(formatDateRange("2027-03-01", "2027-03-03")).toBe("Mar 1, 2027 – Mar 3, 2027");
  });

  it("falls back to the email when a person has no name", () => {
    expect(personName({ first_name: "Ada", last_name: "Example" })).toBe("Ada Example");
    expect(personName({ first_name: null, last_name: null, email: "ada@example.test" })).toBe("ada@example.test");
  });
});

describe("optionsFor", () => {
  const rows = [
    { id: "1", name: "Active Customer", is_active: true },
    { id: "2", name: "Old Customer", is_active: false },
  ];

  it("offers active records only", () => {
    expect(optionsFor(rows, (r) => r.name)).toEqual([{ value: "1", label: "Active Customer" }]);
  });

  it("keeps an inactive record that is the current choice, marked", () => {
    expect(optionsFor(rows, (r) => r.name, "2")).toEqual([
      { value: "1", label: "Active Customer" },
      { value: "2", label: "Old Customer (inactive)" },
    ]);
  });
});

describe("class session times", () => {
  it("shows start and end without seconds, then the time zone", () => {
    expect(sessionTimes({ start_time: "09:00:00", end_time: "17:00:00", timezone: "America/New_York" })).toBe(
      "09:00 – 17:00 America/New_York"
    );
  });

  it("shows what there is, and no time zone when there is no time", () => {
    expect(sessionTimes({ start_time: "09:00:00", end_time: null, timezone: "America/Chicago" })).toBe("09:00 America/Chicago");
    expect(sessionTimes({ start_time: null, end_time: null, timezone: "America/Chicago" })).toBe("");
    expect(sessionTimes({ start_time: "13:30:00", end_time: "15:00:00", timezone: null })).toBe("13:30 – 15:00");
  });
});
