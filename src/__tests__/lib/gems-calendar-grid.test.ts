import { describe, it, expect } from "vitest";
import { eventsByDay, isMonth, monthTitle, monthWeeks, shiftMonth } from "@/components/gems/calendar-grid";

// Date arithmetic for the GEMS calendar. All data is fictional.

describe("GEMS calendar months", () => {
  it("accepts only a real month written YYYY-MM", () => {
    expect(isMonth("2027-03")).toBe(true);
    for (const bad of ["2027-13", "2027-00", "2027-3", "March 2027", "2027-03-01", "", null, undefined, ["2027-03"]]) {
      expect(isMonth(bad)).toBe(false);
    }
  });

  it("moves by months and years across a year's end", () => {
    expect(shiftMonth("2027-03", 1)).toBe("2027-04");
    expect(shiftMonth("2027-12", 1)).toBe("2028-01");
    expect(shiftMonth("2027-01", -1)).toBe("2026-12");
    expect(shiftMonth("2027-03", -12)).toBe("2026-03");
    expect(shiftMonth("2027-03", 12)).toBe("2028-03");
  });

  it("names a month", () => {
    expect(monthTitle("2027-03")).toBe("March 2027");
    expect(monthTitle("2026-12")).toBe("December 2026");
  });
});

describe("monthWeeks", () => {
  it("fills the first and last weeks from the neighbouring months", () => {
    // 1 March 2027 is a Monday; the month ends on a Wednesday.
    const weeks = monthWeeks("2027-03");
    expect(weeks).toHaveLength(5);
    expect(weeks[0]).toEqual(["2027-02-28", "2027-03-01", "2027-03-02", "2027-03-03", "2027-03-04", "2027-03-05", "2027-03-06"]);
    expect(weeks[4]).toEqual(["2027-03-28", "2027-03-29", "2027-03-30", "2027-03-31", "2027-04-01", "2027-04-02", "2027-04-03"]);
  });

  it("uses four rows for a February that starts on a Sunday, and six for a long month that starts late in the week", () => {
    const february = monthWeeks("2026-02");
    expect(february).toHaveLength(4);
    expect(february[0][0]).toBe("2026-02-01");
    expect(february[3][6]).toBe("2026-02-28");

    const may = monthWeeks("2026-05"); // 1 May 2026 is a Friday
    expect(may).toHaveLength(6);
    expect(may[0][0]).toBe("2026-04-26");
    expect(may[5][6]).toBe("2026-06-06");
  });

  it("gives every day of the month once, in order, across a leap day and a clock change", () => {
    for (const [month, count] of [["2028-02", 29], ["2027-03", 31], ["2027-11", 30]] as const) {
      const inMonth = monthWeeks(month).flat().filter((d) => d.startsWith(month));
      expect(inMonth).toHaveLength(count);
      expect(inMonth).toEqual([...inMonth].sort());
      expect(new Set(inMonth).size).toBe(count);
    }
    expect(monthWeeks("2028-02").every((week) => week.length === 7)).toBe(true);
  });
});

describe("eventsByDay", () => {
  const event = (code: string, start_date: string, end_date: string) => ({ code, start_date, end_date });

  it("puts an event on every day from its start to its end, and nowhere else", () => {
    const days = monthWeeks("2027-03").flat();
    const byDay = eventsByDay(
      [
        event("A", "2027-03-01", "2027-03-03"),
        event("B", "2027-03-03", "2027-03-03"),
        event("C", "2027-02-25", "2027-03-01"), // started before the calendar's first day
        event("D", "2027-04-03", "2027-04-09"), // ends after its last day
        event("E", "2027-05-01", "2027-05-02"), // not on this calendar at all
      ],
      days
    );
    const codes = (day: string) => byDay.get(day)!.map((e) => e.code);
    expect(codes("2027-02-28")).toEqual(["C"]);
    expect(codes("2027-03-01")).toEqual(["A", "C"]);
    expect(codes("2027-03-02")).toEqual(["A"]);
    expect(codes("2027-03-03")).toEqual(["A", "B"]);
    expect(codes("2027-03-04")).toEqual([]);
    expect(codes("2027-04-03")).toEqual(["D"]);
    expect([...byDay.keys()]).toEqual(days);
    expect([...byDay.values()].flat().some((e) => e.code === "E")).toBe(false);
  });
});
