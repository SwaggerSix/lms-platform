# GEMS → LMS Replication: Gap Analysis & Completion Roadmap

**Goal.** Replicate GEMS's data and functionality inside the `lms-platform` (Next.js + Supabase) LMS, **with the intent of replacing GEMS** (decided — see §E): finance is built LMS-owned from day one, and GEMS event ownership migrates to the LMS in a later phase.

**How this was produced.** From (1) the GEMS source — the live `.NET 6` Blazor app + its backend API, and the legacy WinForms "AMCI" app — plus a prior 331 KB GEMS code review; (2) direct reading of the `lms-platform` repo and its Supabase "LMS" project; (3) three focused code surveys of the existing GEMS integration (ingestion/schema, UI/API/permissions, back-office reuse).

**Labels.** **[built]** = verified in LMS code/schema · **[GEMS]** = verified in GEMS source/review · **[inferred]** = my best inference.

**Confidence.** High on the as-built inventory and the GEMS data model. Medium on financial-logic details (GEMS's own formulas are self-contradictory — §G). The financial layer is almost entirely unbuilt, so §E/§F for it is a design proposal, not a port.

**Headline.** Data replication is largely done; functionality replication ≈ the unbuilt "Phase 3" (finance). The operational layer (events, customers, locations, contacts, instructors, calendar, status workflow, rosters, hourly mirror+import) is production-shaped and live. Every financial feature (expenses, invoicing, task orders, instructor pay, margins, accounting reports) is **not built** — but its raw source data is already being mirrored, and the permission tier for it is already wired. The main blocker is not code; it's that GEMS's money formulas disagree with each other and must be settled by the business first.

---

## A. What GEMS actually is — [GEMS]

A **back-office operations system for delivering instructor-led training (ILT) to government agencies.** Two codebases: a legacy WinForms app ("AMCI"/GGS) that holds *all* the business logic, and a newer `.NET 6` Blazor app (the live GEMS, which the LMS reads) that is an early, partial, buggy port with almost no logic. The REST API exposes only event + reference data; every calculation and workflow lives in the legacy app and has **no API.**

Functional surface, by weight:

1. **Training event** (`TrainingEvent`/`Calendar`, ~200 cols) — the spine: scheduling (dates/times, business-day length), course product, customer/agency + division + GSA SIN, instructor, location (virtual/physical), program & logistics managers, notes, post-course document checklist.
2. **Expense model** — a 23-row grid per event (Instructor Fee; travel: flat-rate, lodging, lodging tax, local/75%/100% M&IE, airfare, baggage, airport parking, POV mileage, rental car + fuel, public transit, parking, extra; printing; shipping; VTA/Specialty; facility fee). Each row: Rate / Expected / Amex / Upload / Actual / Variance. Rules: `Actual = Amex + Upload`; `Variance = Expected − Actual`; `Instructor Fee Expected = daily rate × business-day length`. Rates are informational; Expected amounts are typed by hand.
3. **Financials** — final invoice amount, course fee, adjustments, CC fee, actual/NTE travel, Expected/Actual Profit (+ %). Computed in the UI and snapshotted; never recalculated server-side.
4. **Billing & task orders** — customer invoicing (receivable) via CPO invoices; instructor task orders (payable); `CustomersPO` with available-funds tracking; an `InvoiceTracker` billing checklist (PO received → … → invoice sent → payment received), modelled but never built.
5. **Code generation** — `EventCode` = `YYYY-NNN`; CPO code = `YY-NNN`; CPO invoice = `IN`+event code; task order keyed by event. (All race-prone/buggy in GEMS.)
6. **Reports** — 7 DevExpress grid→Excel exports (Calendar, Print Orders, Post Documents, Task Order Info, Past Performance, Events-with-Times, CPO Reporting) + a ~200-column "Detail Export." No Crystal/SSRS.
7. **Reference data** — Customer, CustomerDivision, Division (FED/FC), SIN (GSA schedule), Instructor, CourseProduct, CourseLocation, Airport, ProgramManager, LogisticsManager, AccountsPayableManager, SubmissionMethods (WAWF, IPP, Tungsten, VCSS…).

**GEMS does *not* have** (so these are net-new, not ports): QuickBooks, email, scheduled jobs, enforced roles, a per-attendee roster API, server-side money recalculation.

**Glossary.** AMCI = legacy project/brand name (same system as GGS/GEMS). VTA Fee = the Specialty Materials cost row. PSS = Printing + Shipping + Specialty. **"CAR Report" is undefined anywhere in GEMS code** — business shorthand, likely the Calendar Report; confirm (§G).

---

## B. What the LMS has already built — [built]

### B.1 Ingestion (data replication) — largely done
Two one-way, read-only pipelines (GEMS is never written back to), both Azure AD-authenticated:
- **Path A — event sync → `ilt_sessions`/`ilt_attendance`** (cron 6h). GEMS events become learner-facing ILT sessions; courses/instructors resolved or auto-created. GEMS's own roster API is a **stub** (never captured); attendance comes from **SharePoint** into `ilt_roster_entries` (388 rows) via a full, tested sync.
- **Path B — Mirror → Import → `gems_*` tables** (phased, flag-gated):
  - **Mirror** (hourly, `mirror_enabled`): copies the **full raw payload of every GEMS entity** into `gems_mirror_records` (2,702 rows) with versioned change-detection. *All financial/PO fields are already captured here* — just not promoted downstream.
  - **Import** (hourly, `import_schedule_enabled`): mirror → normalized `gems_*` business tables with a snapshot-based 3-way merge that preserves LMS-side edits. **Operational fields only**; money/PO/task-order fields explicitly skipped (`mapping.ts:11` "money and PO fields (Phase 3)").

Live data: `gems_training_events` 767, `gems_customers` 51, `gems_customer_divisions` 41, `gems_divisions` 3, `gems_locations` 75, `gems_contacts` 84, `gems_event_sessions` 95, status history 767.

### B.2 Application surface — operational layer done, finance absent
- **UI** `/gems` (grant-gated): events (list, detail w/ tabs, calendar), customers/locations/contacts CRUD (local), matching, import (dry-run + run), access. Integration config under `/admin/settings/integrations/gems/course-mapping`.
- **API** `/api/gems/*` — Supabase-only (no write-back to GEMS), Zod-validated, **no deletes** (deactivate/archive).
- **Status workflow** — real lookup + transitions via an RPC that records who/when/why in history; lock/unlock + archive/restore enforced in the DB. *Better than GEMS* (which had free-text status, no workflow).
- **Matching** — admin maps GEMS course→LMS course and instructor→LMS user; hand matches win over inference, applied on next import. Currently 0 matches (most GEMS course products lack codes → manual matching needed).

### B.3 Permissions — finance tier pre-wired, unused
Four GEMS permissions, separate from LMS roles because GEMS holds customer billing data: `gems.schedule`, `gems.finance.view`, `gems.finance.edit` (implies view), `gems.admin`. `super_admin` holds all implicitly. **`finance.*` is defined but gates no data/screen yet.** `gems_access_grants` is empty → today **only super_admins can use GEMS**; grants are revoke-only (double as audit).

---

## C. Data-model mapping — [built]/[GEMS]

| GEMS entity | LMS table | Status |
|---|---|---|
| TrainingEvent (operational fields) | `gems_training_events` | **Imported** |
| TrainingEvent (finance/PO/expense/invoice/task-order/scores) | *(mirror only)* | **Not imported — Phase 3** (raw data present in `gems_mirror_records`) |
| TrainingEvent ↔ delivery days | `gems_event_sessions` → `ilt_sessions` | Built |
| CourseStatus (free text) | `gems_event_statuses` + history | Built (improved to a workflow) |
| Customer / CustomerDivision / Division | `gems_customers` / `gems_customer_divisions` / `gems_divisions` | Imported |
| CourseLocation / CourseLocationPoc | `gems_locations` / `gems_contacts` | Imported |
| CourseProduct / Instructor / ProgramManager | *(resolution + `gems_course_matches` / `gems_instructor_matches` / email)* | Mirrored; matched/resolved |
| **SIN / Airport** | — | **Mirror only, not imported** |
| **CustomerPO + PO detail** | — | **Mirror only — Phase 3** |
| Attendees/roster | `ilt_roster_entries` (SharePoint) | Separate pipeline; GEMS-API roster is a stub |
| Expense grid / CPO invoice / Task order / InvoiceTracker | — | **Not present — Phase 3** |

**Takeaway:** the *operational* data model is faithfully represented; the *financial* data model does not exist in business tables yet, though its raw source is already mirrored.

---

## D. The gap, with reuse assessment — [built]

What remains to "replicate GEMS data **and** functionality":

1. **Finance data layer (new).** New `gems_*` finance tables keyed off `gems_training_events`: expense grid, event financials, `gems_customer_pos` + lines, `gems_task_orders`, `gems_invoices` + lines, `gems_instructor_pay`, invoice-tracker checklist. Extend the importer to promote the **already-mirrored** financial fields — no new GEMS capture needed.
2. **Finance logic (new).** Expense totals, profit, business-day length, instructor fee, PO available funds, code generation — implemented **once, server-side, with tests** (unlike GEMS's three disagreeing UI copies). **Gated on business sign-off of the formulas (§G).**
3. **Finance UI + permissions.** Surface `finance.view`/`finance.edit` (already defined); build expense grid, financials/invoice panels, PO and task-order screens, invoice-tracker.
4. **Reports.** Rebuild the GEMS exports on the LMS's existing report engine (CSV/PDF/XLSX + scheduling rails already exist).
5. **Operational loose ends.** Course/instructor matching backlog; roster source decision; import SIN/Airport/PO as needed; `customer_divisions` read UI; logistics-manager mapping (needs GEMS clarification on which list the id points to).

**Reuse assessment (what to lean on vs. build fresh):**
- **Reuse:** the QuickBooks **queue conveyor** (`qb_sync_queue` + `qb_entity_map` + the external QB-Bridge pull/ack pattern) is a solid, idempotent outbound-to-QuickBooks pipe — a new GEMS invoicing/AP producer can enqueue onto it (add `invoice`/`vendor_bill` event types). The **reporting engine** (datasets + CSV/PDF/XLSX + scheduling) is reusable once finance data exists. The **integrations/mirror/import/grant pattern** under `src/lib/integrations/gems/` + `src/lib/gems/` is the template any new GEMS finance work should follow.
- **Do NOT reuse:** the **retail commerce stack** (`orders`/Stripe/`instructor_payouts`). It models card-paid retail checkout; GEMS invoices government agencies against POs/task orders (net-30 AR, contract/SIN line items, QB *Invoices* not *SalesReceipts*). `instructor_payouts` assumes a 70% commission on a required retail `order_id` and is **dead code** (nothing inserts rows). Treat GEMS finance as a **new domain**, borrowing only the QB conveyor, not the retail schema.

---

## E. Direction: replace GEMS (decided)

The decision is to **replace GEMS, not extend it.** Finance is therefore planned as **LMS-owned from day one** — the LMS is the system of record for all money, and none of it is expected to sync back from GEMS. This is also the only workable option: GEMS's finance data (expense grid, invoices, task orders, pay) lives only in the legacy WinForms app and has **no API to mirror**, so the instant the finance layer exists, the LMS necessarily owns it.

What this commits us to:
- **Finance is built natively in the LMS**, keyed off `gems_training_events`, with its own write path and server-side calculations — never a mirror of GEMS.
- **The current one-way read-only mirror is a transition mechanism, not the end state.** It keeps events flowing while GEMS is still the event system of record; once the LMS takes over event *creation* (write path + code generation — Phase 5), GEMS flips to read-only and is retired.
- **Code generation moves to the LMS.** GEMS's `YYYY-NNN` event codes, CPO codes and invoice numbers are race-prone in the original; the LMS will own them with DB sequences + unique constraints (`gems_code_counters` already exists for this).

Sequencing: finance (Phase 3) proceeds over mirrored events immediately; event-ownership cutover (Phase 5) is the last step, scheduled once finance is proven.

---

## F. Phased completion roadmap — [inferred]

Per the §E decision — **replace GEMS, finance LMS-owned.** Operational cleanup interleaves and does not block finance.

**Phase 3a — Finance data foundation + calculations** *(gated on §G formula sign-off)*
- New finance tables (GEMS sub-pattern); extend importer to promote mirrored financial fields.
- Implement calculations server-side with tests: expense Actual/Variance/totals, Expected/Actual profit, business-day length, instructor fee, PO available funds.
- Promote scores (`instructorScore`/`overallScore`) + student counts from mirror payload into queryable `gems_training_events` columns (also unblocks Past Performance).
- Import SIN + CustomerPO (needed for invoicing).

**Phase 3b — Finance UI + permissions**
- Surface `finance.view`/`finance.edit`; build the expense grid, event financials panel, PO/CPO screens, task-order screen, invoice-tracker checklist.
- Server-side recalculation (improvement over GEMS's snapshotting).

**Phase 3c — Invoicing, instructor pay, QuickBooks** *(gated on §G invoicing decision)*
- Government PO invoicing model (QB Customers:Jobs/POs, AR Invoices); enqueue onto the existing QB conveyor.
- Instructor pay as AP vendor bills (reuse the `vendor_bill` shape; drop the retail `order_id` dependency).

**Phase 4 — Reports**
- **Past Performance first** (low effort — data mostly present once scores are promoted): add a dataset to the report registry; ride existing export + scheduling.
- Then accounting/billing reports (Calendar/AR/Expected+Actual Accounting/Instructor Fees/CPO) once finance data exists; rebuild the GEMS Excel exports as LMS reports.

**Phase 5 (if cutover) — GEMS event ownership migration**
- LMS-side event creation + code generation (fix GEMS's race conditions with DB sequences + unique constraints); flip GEMS to read-only; retire it.

**Operational cleanup (interleave):** matching backlog; roster-source decision; `customer_divisions` read UI; logistics-manager mapping; import remaining reference data as needed.

---

## G. Business decisions required before building finance — [GEMS]

These cannot be inferred from code; GEMS is self-contradictory on each:

1. **Canonical expense-total formula.** Legacy has three disagreeing versions over whether Local/75% M&IE and the instructor fee count in totals. Pick one.
2. **Expected-profit formula.** Two formulas depending on a "Travel Billed" flag, with different revenue bases, denominators, and treatment of CC-fee/Adjustment. Pick one.
3. **"CAR Report."** Undefined in code. What is it? (Likely the Calendar Report.)
4. **VTA Fee.** Code says "I don't know what a VTA fee is." Confirm it = Specialty Materials and define it.
5. **Invoicing/pay model & QuickBooks.** GEMS has no QB; decide whether invoicing drives QuickBooks (net-new), how PO available-funds behaves, and the AR-invoice vs. SalesReceipt treatment.
6. **Roster source of truth.** Keep SharePoint rosters (works today) or invest in capturing GEMS's unconfirmed roster endpoint?
7. ~~System of record / cutover~~ — **DECIDED: replace GEMS; the LMS takes over event creation + code generation (§E, Phase 5).**
