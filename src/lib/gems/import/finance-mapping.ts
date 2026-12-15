import { gemsDatePart } from "@/lib/integrations/gems/client";
import { getField } from "@/lib/integrations/gems/mirror/plan";

// ─────────────────────────────────────────────────────────────────
// GEMS finance import: turning a mirrored GEMS event into the LMS's
// expense lines and financial snapshot.
//
// Pure functions, so every rule can be tested directly. Field names are
// the live GEMS API's (camelCase of the TrainingEvent model) and are
// matched case-insensitively, as everywhere else in the import.
//
// This records what GEMS holds. It does NOT compute category totals or
// profit: GEMS has three disagreeing total routines and two profit
// formulas, so those await a finance decision and are built once,
// server-side, later. Per-line actual/variance are the two definitions
// GEMS is consistent about, and are generated columns in the database.
// ─────────────────────────────────────────────────────────────────

export type Num = number | null;

/** A GEMS decimal. "not set" is written as null or 0 by GEMS; both come
 *  through here as the number they are (0 stays 0 on an expense line). */
function num(row: unknown, field: string): Num {
  const v = getField(row, field);
  if (typeof v === "number" && Number.isFinite(v)) return Math.round(v * 100) / 100;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Math.round(Number(v) * 100) / 100;
  return null;
}

function str(row: unknown, field: string): string | null {
  const v = getField(row, field);
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/** A positive whole GEMS key, else null (GEMS writes "no link" as 0 or null). */
function key(row: unknown, field: string): number | null {
  const v = getField(row, field);
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
}

// Each expense line and the GEMS field prefix its columns share. The
// suffixes are Rate/Expected/Amex/Upload; flat-rate travel has no rate.
// line_code must match the CHECK in the gems_event_expense_lines table.
interface LineSpec {
  code: string;
  prefix: string;
  hasRate: boolean;
}

export const EXPENSE_LINES: readonly LineSpec[] = [
  { code: "instructor_fee", prefix: "instFee", hasRate: true },
  { code: "flat_rate_travel", prefix: "frtravel", hasRate: false },
  { code: "lodging", prefix: "lodging", hasRate: true },
  { code: "lodging_tax", prefix: "lodgTax", hasRate: true },
  { code: "local_mie", prefix: "lmandIe", hasRate: true },
  { code: "mie_75", prefix: "seven5MandIe", hasRate: true },
  { code: "mie_100", prefix: "hundMandIe", hasRate: true },
  { code: "airfare", prefix: "airFare", hasRate: true },
  { code: "baggage", prefix: "baggage", hasRate: true },
  { code: "airport_parking", prefix: "airPparking", hasRate: true },
  { code: "pov_mileage", prefix: "povmilage", hasRate: true },
  { code: "rental_car", prefix: "rentalCar", hasRate: true },
  { code: "rental_car_fuel", prefix: "rentalCarFuel", hasRate: true },
  { code: "public_transit", prefix: "pubTran", hasRate: true },
  { code: "parking", prefix: "parking", hasRate: true },
  { code: "extra_expense", prefix: "extOdexp", hasRate: true },
  { code: "printing", prefix: "printMat", hasRate: true },
  { code: "shipping", prefix: "shipping", hasRate: true },
  { code: "specialty_vta", prefix: "specialtyMat", hasRate: true },
  { code: "facility_fee", prefix: "facilityFee", hasRate: true },
];

export interface ExpenseLine {
  line_code: string;
  rate: Num;
  expected: Num;
  amex: Num;
  upload: Num;
}

/**
 * The expense lines that carry any data. A line where rate, expected, amex
 * and upload are all null or zero is left out, so empty events do not get
 * twenty blank rows. actual/variance are not returned: the database
 * generates them.
 */
export function mapEventExpenseLines(row: unknown): ExpenseLine[] {
  const out: ExpenseLine[] = [];
  for (const line of EXPENSE_LINES) {
    const rate = line.hasRate ? num(row, `${line.prefix}Rate`) : null;
    const expected = num(row, `${line.prefix}Expected`);
    const amex = num(row, `${line.prefix}Amex`);
    const upload = num(row, `${line.prefix}Upload`);
    if ([rate, expected, amex, upload].some((v) => v !== null && v !== 0)) {
      out.push({ line_code: line.code, rate, expected, amex, upload });
    }
  }
  return out;
}

export type FinancialsValue = string | number | boolean | null;
export type EventFinancials = Record<string, FinancialsValue>;

/**
 * The financial snapshot for an event, or null when the event carries no
 * financial data at all (travel_billed, a plain boolean, does not count as
 * data). Values are GEMS's own; nothing here is recomputed.
 */
export function mapEventFinancials(row: unknown): EventFinancials | null {
  const fin: EventFinancials = {
    course_fee: num(row, "courseFee"),
    adjustment: num(row, "adjustment"),
    cc_fee: num(row, "ccfee"),
    nte_travel: num(row, "nteTravel"),
    actual_travel: num(row, "actualTravel"),
    travel_billed: getField(row, "travelBilled") === true,
    final_invoice_amount: num(row, "finalInvoiceAmount"),
    instructor_fee_rate: num(row, "instFee"),
    instructor_travel_comp: num(row, "instTravelComp"),
    // GEMS stores the profit percentages as formatted strings; kept as text.
    expected_profit: num(row, "expectedProfit"),
    expected_profit_pct_text: str(row, "expectedProfitPer"),
    actual_profit: num(row, "actualProfit"),
    actual_profit_pct_text: str(row, "actualProfitPer"),
    invoice_no: str(row, "invoiceNo"),
    invoice_date: gemsDatePart(getField(row, "invoiceDate")),
    submission_date: gemsDatePart(getField(row, "submissionDate")),
    collection_date: gemsDatePart(getField(row, "collectionDate")),
    due_date: gemsDatePart(getField(row, "dueDate")),
    customer_po: str(row, "customerPo"),
    contract_no: str(row, "contractNo"),
    cpo_id: str(row, "cpoid"),
    gems_sin_id: key(row, "sinNoId"),
  };
  const hasData = Object.entries(fin).some(([k, v]) => k !== "travel_billed" && v !== null);
  return hasData ? fin : null;
}
