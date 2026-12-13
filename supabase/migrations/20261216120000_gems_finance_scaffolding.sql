-- ============================================================
-- GEMS finance scaffolding (Phase 3a)
-- ============================================================
-- The data foundation for GEMS's money: per-event expense lines, a
-- financial snapshot, and event scores. This migration is DATA MODEL
-- ONLY. It stores the figures GEMS already holds; it does NOT compute
-- anything that GEMS is inconsistent about:
--
--   * Category totals (Total Travel, Total PSS, Total Expense) and
--     expected/actual profit are NOT stored or computed here. GEMS has
--     three disagreeing total routines and two profit formulas, so the
--     canonical formula for each must be agreed by finance before any
--     total is computed once, server-side, in a later migration.
--
--   * Purchase orders, CPO/customer invoices, task orders and instructor
--     pay are NOT in this migration. Those cross the boundary with the
--     separate contract-management system, which must be decided before
--     their data model is fixed. Only the invoice identifiers GEMS keeps
--     ON the event (invoice_no, customer_po, contract_no, cpo_id) are
--     captured here, as plain text, for reference.
--
-- Access: service-role only (RLS on, no policies, grants revoked), like
-- the rest of the GEMS tables. At the app layer these are money, so routes
-- must gate them behind gems.finance.view / gems.finance.edit (the
-- permissions already exist in gems_access_grants).
-- ============================================================

-- ─── Scores on the event (operational, not money) ────────────
-- Promoted out of the raw mirror so Past Performance and the event detail
-- can read them. Scores are not billing data, so they ride the normal
-- event columns rather than the finance gate.
ALTER TABLE gems_training_events
  ADD COLUMN instructor_score NUMERIC(6, 2) CHECK (instructor_score >= 0),
  ADD COLUMN overall_score    NUMERIC(6, 2) CHECK (overall_score >= 0),
  ADD COLUMN score_base       NUMERIC(6, 2) CHECK (score_base > 0);

COMMENT ON COLUMN gems_training_events.instructor_score IS 'GEMS InstructorScore; 0/absent in GEMS is imported as null.';
COMMENT ON COLUMN gems_training_events.overall_score IS 'GEMS OverallScore; 0/absent in GEMS is imported as null.';
COMMENT ON COLUMN gems_training_events.score_base IS 'GEMS ScoreBase (the scale scores are out of); GEMS default is 5.';

-- ─── Expense lines ───────────────────────────────────────────
-- One row per event per cost line (GEMS stores these as wide columns on
-- the event; the LMS normalises them). rate/expected/amex/upload are
-- stored as GEMS holds them. actual and variance are the two per-line
-- definitions GEMS is NOT inconsistent about, so they are generated:
--   actual   = amex + upload
--   variance = expected - actual
-- Category totals are deliberately absent (see header).
CREATE TABLE gems_event_expense_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES gems_training_events(id) ON DELETE CASCADE,
  line_code TEXT NOT NULL CHECK (line_code IN (
    'instructor_fee', 'flat_rate_travel', 'lodging', 'lodging_tax', 'local_mie',
    'mie_75', 'mie_100', 'airfare', 'baggage', 'airport_parking', 'pov_mileage',
    'rental_car', 'rental_car_fuel', 'public_transit', 'parking', 'extra_expense',
    'printing', 'shipping', 'specialty_vta', 'facility_fee'
  )),
  rate NUMERIC(12, 2),
  expected NUMERIC(12, 2),
  amex NUMERIC(12, 2),
  upload NUMERIC(12, 2),
  actual NUMERIC(12, 2) GENERATED ALWAYS AS (COALESCE(amex, 0) + COALESCE(upload, 0)) STORED,
  variance NUMERIC(12, 2) GENERATED ALWAYS AS (COALESCE(expected, 0) - (COALESCE(amex, 0) + COALESCE(upload, 0))) STORED,
  -- Where the row came from: imported from GEMS, or entered in the LMS.
  source TEXT NOT NULL DEFAULT 'gems' CHECK (source IN ('gems', 'lms')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (event_id, line_code)
);

CREATE INDEX idx_gems_event_expense_lines_event ON gems_event_expense_lines(event_id);

COMMENT ON TABLE gems_event_expense_lines IS 'Per-event expense grid lines from GEMS. actual/variance are generated; category totals and profit are NOT here (await finance formula sign-off). specialty_vta is GEMS''s "VTA Fee" / Specialty Materials row.';

-- ─── Event financial snapshot ────────────────────────────────
-- The money figures GEMS carries on the event, stored verbatim as a
-- SNAPSHOT of what GEMS computed. The LMS does not recompute them here;
-- when finance has agreed the formulas, LMS-computed values will be added
-- alongside (not overwriting) these source figures. Profit percentages are
-- kept as GEMS stored them (a formatted string), not parsed.
CREATE TABLE gems_event_financials (
  event_id UUID PRIMARY KEY REFERENCES gems_training_events(id) ON DELETE CASCADE,
  course_fee NUMERIC(12, 2),
  adjustment NUMERIC(12, 2),
  cc_fee NUMERIC(12, 2),
  nte_travel NUMERIC(12, 2),
  actual_travel NUMERIC(12, 2),
  travel_billed BOOLEAN NOT NULL DEFAULT false,
  final_invoice_amount NUMERIC(12, 2),
  instructor_fee_rate NUMERIC(12, 2),
  instructor_travel_comp NUMERIC(12, 2),
  -- GEMS-computed profit (a snapshot). The LMS recompute comes later.
  expected_profit NUMERIC(12, 2),
  expected_profit_pct_text TEXT,
  actual_profit NUMERIC(12, 2),
  actual_profit_pct_text TEXT,
  -- Invoice identifiers GEMS keeps on the event (text, for reference; the
  -- invoicing workflow and PO linkage come with the contract-management
  -- boundary decision).
  invoice_no TEXT,
  invoice_date DATE,
  submission_date DATE,
  collection_date DATE,
  due_date DATE,
  customer_po TEXT,
  contract_no TEXT,
  cpo_id TEXT,
  -- GEMS SIN (GSA schedule) id, kept raw until the SIN reference list is imported.
  gems_sin_id INTEGER,
  source TEXT NOT NULL DEFAULT 'gems' CHECK (source IN ('gems', 'lms')),
  imported_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE gems_event_financials IS 'Per-event financial snapshot of GEMS-computed figures. Not recomputed by the LMS; profit % kept as GEMS''s formatted text. Invoice/PO identifiers are reference text only, pending the contract-management boundary decision.';

-- ─── updated_at ──────────────────────────────────────────────

CREATE TRIGGER gems_event_expense_lines_updated_at BEFORE UPDATE ON gems_event_expense_lines
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER gems_event_financials_updated_at BEFORE UPDATE ON gems_event_financials
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ─── Access: service role only ───────────────────────────────

ALTER TABLE gems_event_expense_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE gems_event_financials ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON gems_event_expense_lines, gems_event_financials FROM anon, authenticated;
