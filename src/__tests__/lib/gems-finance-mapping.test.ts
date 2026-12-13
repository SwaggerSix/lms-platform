import { describe, it, expect } from "vitest";

import { mapEventExpenseLines, mapEventFinancials, EXPENSE_LINES } from "@/lib/gems/import/finance-mapping";

// The GEMS finance mapping: turning a mirrored event's money fields into
// expense lines and a financial snapshot. Pure, so no database is needed.
// All data is fictional. Field names are the live GEMS API's camelCase and
// are matched case-insensitively.

describe("GEMS finance mapping", () => {
  it("maps only the expense lines that carry data, and leaves actual/variance to the database", () => {
    const lines = mapEventExpenseLines({
      // A line with amex and an uploaded amount.
      lodgingRate: 150, lodgingExpected: 300, lodgingAmex: 280, lodgingUpload: 20,
      // Flat-rate travel has no rate column.
      frtravelExpected: 500, frtravelAmex: 500,
      // Local M&IE (GEMS's odd casing: lmandIe*).
      lmandIeexpected: 120,
      // An all-zero line is left out.
      parkingRate: 0, parkingExpected: 0, parkingAmex: 0, parkingUpload: 0,
      // An absent line is left out.
    });

    expect(lines).toContainEqual({ line_code: "lodging", rate: 150, expected: 300, amex: 280, upload: 20 });
    expect(lines).toContainEqual({ line_code: "flat_rate_travel", rate: null, expected: 500, amex: 500, upload: null });
    expect(lines).toContainEqual({ line_code: "local_mie", rate: null, expected: 120, amex: null, upload: null });
    expect(lines.map((l) => l.line_code)).not.toContain("parking");
    expect(lines.map((l) => l.line_code)).not.toContain("facility_fee");
    // No actual/variance: those are generated columns.
    expect(Object.keys(lines[0])).toEqual(["line_code", "rate", "expected", "amex", "upload"]);
  });

  it("matches GEMS field names case-insensitively", () => {
    const lines = mapEventExpenseLines({ SPECIALTYMATEXPECTED: 75, specialtymatamex: 75 });
    expect(lines).toContainEqual({ line_code: "specialty_vta", rate: null, expected: 75, amex: 75, upload: null });
  });

  it("covers all twenty GEMS expense lines, instructor fee first", () => {
    expect(EXPENSE_LINES).toHaveLength(20);
    expect(EXPENSE_LINES[0].code).toBe("instructor_fee");
    expect(EXPENSE_LINES.find((l) => !l.hasRate)?.code).toBe("flat_rate_travel");
  });

  it("maps the financial snapshot, keeping profit percentages as GEMS's text", () => {
    const fin = mapEventFinancials({
      courseFee: 10000, adjustment: null, ccfee: 300, nteTravel: 2000, actualTravel: 1850,
      travelBilled: true, finalInvoiceAmount: 12150, instFee: 1200, instTravelComp: 0,
      expectedProfit: 4000, expectedProfitPer: "40.0 %", actualProfit: 3800, actualProfitPer: "38.0 %",
      invoiceNo: "IN2026049", invoiceDate: "2026-05-01T00:00:00", submissionDate: "0001-01-01T00:00:00",
      customerPo: "PO-123", contractNo: "GS-00F-123", cpoid: "26-019", sinNoId: 9,
    });

    expect(fin).not.toBeNull();
    expect(fin).toMatchObject({
      course_fee: 10000, cc_fee: 300, travel_billed: true, final_invoice_amount: 12150,
      expected_profit: 4000, expected_profit_pct_text: "40.0 %",
      actual_profit: 3800, actual_profit_pct_text: "38.0 %",
      invoice_no: "IN2026049", invoice_date: "2026-05-01", customer_po: "PO-123",
      contract_no: "GS-00F-123", cpo_id: "26-019", gems_sin_id: 9,
    });
    // The .NET DateTime.MinValue sentinel becomes null, not a date.
    expect(fin?.submission_date).toBeNull();
    // instTravelComp of 0 is kept as the number 0, not dropped.
    expect(fin?.instructor_travel_comp).toBe(0);
  });

  it("returns null when an event has no financial data (a bare travel_billed flag does not count)", () => {
    expect(mapEventFinancials({ travelBilled: false })).toBeNull();
    expect(mapEventFinancials({})).toBeNull();
    expect(mapEventFinancials({ courseFee: 0, finalInvoiceAmount: null })).not.toBeNull();
  });
});
