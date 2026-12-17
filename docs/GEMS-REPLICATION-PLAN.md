# GEMS → LMS Replication: Gap Analysis & Completion Roadmap

**Goal.** Replicate GEMS's data and functionality inside the `lms-platform` (Next.js + Supabase) LMS, **with the intent of replacing GEMS** (decided — see §E): finance is built LMS-owned from day one, and GEMS event ownership migrates to the LMS in a later phase.

**How this was produced.** From (1) the GEMS source — the live `.NET 6` Blazor app + its backend API, and the legacy WinForms "AMCI" app — plus a prior 331 KB GEMS code review; (2) direct reading of the `lms-platform` repo and its Supabase "LMS" project; (3) three focused code surveys of the existing GEMS integration (ingestion/schema, UI/API/permissions, back-office reuse).

**Labels.** **[built]** = verified in LMS code/schema · **[GEMS]** = verified in GEMS source/review · **[inferred]** = my best inference.

**Confidence.** High on the as-built inventory and the GEMS data model. Medium on financial-logic details (GEMS's own formulas are self-contradictory — §G). The financial layer is almost entirely unbuilt, so §E/§G for it is a design proposal, not a port.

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

**Glossary.** AMCI = legacy project/brand name (same system as GGS/GEMS). **VTA Fee = Virtual Technical Assistant fee** (GEMS's `SpecialtyMat` line — a virtual assistant supporting the class, not materials). PSS = Printing + Shipping + Specialty. **CAR = Course Attendance Report**, completed only for VAAA classes — a per-class attendance report the LMS can already produce from its own attendance data (see §G Phase 4).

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

1. **Finance data layer (new).** New `gems_*` finance tables keyed off `gems_training_events`: the **expense grid**, **event financials**, and **instructor pay**. POs, task orders and customer invoices are **not** built here — they belong to `contract-management` (§F); the event instead stores a `project_code` link to its funding line. Extend the importer to promote the **already-mirrored** financial fields — no new GEMS capture needed.
2. **Finance logic (new).** Expense totals, profit, business-day length, instructor fee, event-code generation — implemented **once, server-side, with tests** (unlike GEMS's three disagreeing UI copies). PO available funds is **read from `contract-management`**, not computed here (§F). **Gated on business sign-off of the formulas (§H).**
3. **Finance UI + permissions.** Surface `finance.view`/`finance.edit` (already defined); build the expense grid and event-financials panel, plus a **read-only funding/invoice panel sourced from `contract-management`** (§F). No PO/task-order editors in the LMS.
4. **Reports.** Rebuild the GEMS exports on the LMS's existing report engine (CSV/PDF/XLSX + scheduling rails already exist).
5. **Operational loose ends.** Course/instructor matching backlog; roster source decision; the `project_code` link to `contract-management` funding lines; `customer_divisions` read UI; logistics-manager mapping (needs GEMS clarification on which list the id points to).

**Reuse assessment (what to lean on vs. build fresh):**
- **Reuse:** the **reporting engine** (datasets + CSV/PDF/XLSX + scheduling) is reusable once finance data exists. The **integrations/mirror/import/grant pattern** under `src/lib/integrations/gems/` + `src/lib/gems/` is the template any new GEMS finance work should follow. Customer (AR) invoicing is **not** built on the LMS's QB conveyor — it belongs to `contract-management`'s QuickBooks Web Connector (§F); the LMS's `qb_sync_queue` is retail-only and relevant to GEMS at most for pushing instructor-pay (AP) vendor bills, if that is wanted.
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

## F. The GEMS ↔ contract-management boundary (resolved)

GEMS's "PO/CPO," task orders, and customer invoicing are **not** built in the LMS — they already exist, authoritatively, in the separate **`contract-management`** system (`SwaggerSix/contract-management`; Supabase project `contract-management`), the system of record for contracts, funding and invoicing. The LMS **references** it rather than duplicating it.

**What `contract-management` owns (verified in its schema):**
- `contracts` — prime/sub/buyer contracts; **task orders are child contracts** (`parent_contract_id`, numbered e.g. `C014-001`); `external_number` is the government contract number.
- `funding_lines` — each with a unique **`project_code`**, a **`kind` ∈ `clin`/`slin`/`task_order`/`purchase_order`/`milestone`**, a **`ceiling_cents`** and **`opening_invoiced_cents`**.
- `qb_invoice_versions` / `qb_invoices_current` — customer (AR) invoices synced **read-only from QuickBooks Desktop** via the QuickBooks Web Connector, each tied to a `funding_line_id`.
- A **partner-portal read API** keyed on `funding_line.project_code` that already serves contract/funding data to another app (the gC partner portal) via a shared secret — the integration pattern the LMS should reuse.
- It has **no GEMS integration today**.

**Mapping:**

| GEMS concept | `contract-management` primitive | Join key |
|---|---|---|
| CustomersPO / CPO / task order | `funding_lines` (`kind = purchase_order`/`task_order`) | `project_code` |
| CPO "available funds" | `ceiling_cents − invoiced` (from QuickBooks) | — |
| Customer (AR) invoice + number | `qb_invoices_current` per funding line | `funding_line_id` |
| Contract number | `contracts.external_number` | — |

**The boundary:**
- **`contract-management` owns** the contract vehicle, funding lines/ceilings, PO/task-order identity, available funds, and **customer (AR) invoicing** (via its QuickBooks Web Connector).
- **The LMS/GEMS owns** what `contract-management` does not model: the per-event **expense grid**, **instructor pay** (AP), the **course fee / delivery value**, and the **delivery margin**. A GEMS event stores the **`project_code`** of the funding line it bills against (mapped from its `customerPo`/`contractNo`/`cpoid`) and **reads** funding/invoice status live from `contract-management`. It does **not** store its own PO, task-order, or invoice tables.
- **Integration:** add the LMS as a third consumer of `contract-management`'s `project_code` read API (its own `CONTRACTS_API_SECRET`), mirroring the gC partner-portal pattern. No data is copied; only a link crosses.

**Governance note (for the owner to weigh):** `contract-management`'s own rules are "metadata and links only, never CUI," per-legal-entity RLS, and **no service-role client**. The LMS GEMS mirror does the opposite — it copies customer/billing data with a service-role client. Keeping contract/funding/invoice data as a **reference** (a `project_code` link + a live read), rather than mirroring figures into the LMS, keeps the LMS on the right side of that CUI discipline. Decide deliberately how much agency-billing data the LMS should hold at all — this also bears on the Phase 3a finance snapshot (it currently promotes GEMS's billing figures into LMS tables).

---

## G. Phased completion roadmap — [inferred]

Per the §E decision — **replace GEMS, finance LMS-owned.** Operational cleanup interleaves and does not block finance.

**Phase 3a — Finance data foundation + calculations** *(gated on §H formula sign-off)*
- New finance tables (GEMS sub-pattern); extend importer to promote mirrored financial fields.
- Implement calculations server-side with tests: expense Actual/Variance/totals, Expected/Actual profit, business-day length, instructor fee. (PO available funds is read from `contract-management`, not computed — §F.)
- Promote scores (`instructorScore`/`overallScore`) + student counts from mirror payload into queryable `gems_training_events` columns (also unblocks Past Performance).
- Map each event to its `contract-management` funding line by `project_code` (from `customerPo`/`contractNo`/`cpoid`); provision the read-API link (§F). No CustomerPO table in the LMS.

**Phase 3b — Finance UI + permissions**
- Surface `finance.view`/`finance.edit`; build the expense grid and event-financials panel, plus a read-only funding/invoice panel sourced from `contract-management` (§F).
- Server-side recalculation (improvement over GEMS's snapshotting).

**Phase 3c — contract-management link + instructor pay** *(boundary resolved in §F)*
- Consume `contract-management`'s `project_code` read-API for live funding/invoice status; surface invoice number, invoiced-to-date and available funds on the event (read-only). No AR-invoice store in the LMS. **Spec: `docs/GEMS-CONTRACT-MANAGEMENT-READ-API.md`.**
- Instructor pay (AP) built natively in the LMS. Whether instructor-pay vendor bills are pushed to QuickBooks (and through which pipe) is the one residual decision — see §H item 5.

**Phase 4 — Reports**
- **Past Performance** and the **Course Attendance Report (CAR)** first — both low effort, because the data is already in the LMS (scores on the event; attendance in `ilt_roster_entries` / `gems_event_class_sessions`). CAR is a per-class attendance report scoped to **VAAA classes**. Add each as a dataset to the report registry; ride existing export + scheduling.
- Then accounting/billing reports (Calendar/AR/Expected+Actual Accounting/Instructor Fees/CPO) once finance data exists; rebuild the GEMS Excel exports as LMS reports.

**Phase 5 (if cutover) — GEMS event ownership migration**
- LMS-side event creation + code generation (fix GEMS's race conditions with DB sequences + unique constraints); flip GEMS to read-only; retire it.

**Operational cleanup (interleave):** matching backlog; roster-source decision; `customer_divisions` read UI; logistics-manager mapping; import remaining reference data as needed.

---

## H. Business decisions required before building finance — [GEMS]

These cannot be inferred from code; GEMS is self-contradictory on each:

1. **Canonical expense-total formula.** Legacy has three disagreeing versions over whether Local/75% M&IE and the instructor fee count in totals. Pick one.
2. **Expected-profit formula.** Two formulas depending on a "Travel Billed" flag, with different revenue bases, denominators, and treatment of CC-fee/Adjustment. Pick one.
3. ~~CAR Report~~ — **DECIDED: Course Attendance Report**, completed only for VAAA classes. Buildable now from LMS attendance data (`ilt_roster_entries` / `gems_event_class_sessions`), scoped to VAAA; added to Phase 4.
4. ~~VTA Fee~~ — **DECIDED: Virtual Technical Assistant fee** (a virtual assistant supporting the class). It is the `gems_event_expense_lines.specialty_vta` line; its migration comment still says "Specialty Materials" and should be corrected in the next finance migration.
5. ~~Invoicing/PO model~~ — **MOSTLY DECIDED (§F): POs, task orders, available funds and customer (AR) invoicing are `contract-management`'s; the LMS references them by `project_code`.** Residual: (a) provision the LMS as a consumer of `contract-management`'s read-API (a new secret + a small read route there), and (b) decide whether LMS instructor-pay (AP) vendor bills are pushed to QuickBooks.
6. **Roster source of truth.** Keep SharePoint rosters (works today) or invest in capturing GEMS's unconfirmed roster endpoint?
7. ~~System of record / cutover~~ — **DECIDED: replace GEMS; the LMS takes over event creation + code generation (§E, Phase 5).**
