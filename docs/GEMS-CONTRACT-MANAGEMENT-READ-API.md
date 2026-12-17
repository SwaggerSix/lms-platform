# LMS → contract-management read-API spec

**Purpose.** Define how the LMS reads live funding and invoice status for a GEMS training event from the **`contract-management`** system, by funding-line `project_code`, without duplicating contract/PO/invoice data into the LMS. This is the integration that implements the §F boundary in `GEMS-REPLICATION-PLAN.md` (GEMS = delivery-level finance; contract-management = contract vehicle, funding, and customer AR invoicing).

**Status.** Spec / proposal. **Tier 1 works against what `contract-management` already exposes.** **Tier 2 requires a new read route on the `contract-management` side and the owner's decision** (it widens what crosses the boundary; that repo's rule is "never widen the partner-portal surface without the owner's decision").

---

## 1. Background — what `contract-management` exposes today

`contract-management` already serves a project-code lookup for the gC partner portal, and the LMS should follow the same pattern:

- **Route:** `GET /api/partner-portal/contract?code=<project_code>` on `gothamcontracts.com`.
- **Auth:** `Authorization: Bearer <secret>` — there is no signed-in user; the secret is the only identity check, verified both at the route and inside the DB function. Consumers hold the secret as `CONTRACTS_API_SECRET`.
- **Backed by:** `public.partner_portal_contract(p_token, p_project_code)` — executable by `anon` only, token-checked, read-only.
- **Returns** (`src/lib/partner-portal/summary.ts`): contract number/title/company/client, periods of performance, and **per funding line: `project_code`, `description`, `ceiling_cents`, and funded total** (from ceiling changes + funding actions), plus live document links. A withdrawn contract answers `410`.
- **Does NOT return:** invoiced-to-date, available funds, invoice numbers, or any other QuickBooks figures — these are deliberately withheld.

**Primitives (verified in `contract-management` schema):**
- `contracts` — `external_number` (government contract no.); task orders are child contracts (`C014-001`).
- `funding_lines` — unique **`project_code`**; `kind ∈ clin|slin|task_order|purchase_order|milestone|other`; `ceiling_cents`; `opening_invoiced_cents`.
- `qb_invoices_current` — latest version of each QuickBooks invoice, each tied to a `funding_line_id`, with `ref_number`, `txn_date`, `invoiced_cents`, `balance_cents`.

---

## 2. The join key: GEMS identifiers → `project_code`

A GEMS event carries `customerPo`, `contractNo`, and `cpoid` (free text). `contract-management` keys everything on `funding_lines.project_code` (e.g. `EXA.C014.T002.GGS`). These are **not the same string**, so a reconciliation step is needed — analogous to the existing GEMS course/instructor matching:

- **Preferred:** add an explicit mapping, `gems_training_events.project_code` (nullable text), populated by matching an event's PO/contract identifiers to a `contract-management` project code — admin-assisted at first, like `gems_course_matches`.
- The LMS stores **only the `project_code` string** as the link. It does not copy contract, funding, or invoice figures (see §6).

---

## 3. Tier 1 — available today (no `contract-management` change)

Use the **existing** `partner_portal_contract` route to confirm the vehicle and show the ceiling for an event's funding line.

**Request**
```
GET https://gothamcontracts.com/api/partner-portal/contract?code=<project_code>
Authorization: Bearer <CONTRACTS_API_SECRET>
```

**Response (200), relevant subset**
```jsonc
{
  "contract": { "number": "EXA.C014", "title": "...", "company": "GGS", "clientName": "..." },
  "lines": [
    { "projectCode": "EXA.C014.T002.GGS", "description": "...", /* ceiling + funded totals */ }
  ]
}
```
- `404` — no funding line has that project code. `410` — contract withdrawn. `401` — bad/missing secret.

**What the LMS can show from Tier 1:** the contract number, the funding line's description, and its ceiling/funded total — enough for a read-only "billed against" reference on the event. **Not** available funds or invoice status.

---

## 4. Tier 2 — proposed new route for funding + invoice status *(needs owner decision)*

To show **available funds** and **invoice number/status** on an event, `contract-management` must expose invoiced figures per funding line. Proposed, following the same pattern (anon-only, secret-checked, minimal fields):

**New DB function (in `contract-management`):** `public.delivery_funding_status(p_token text, p_project_code text)`, `anon`-only, token-checked, read-only. Computes per funding line, from `funding_lines` + `qb_invoices_current`:
- `ceiling_cents`
- `invoiced_cents` = `opening_invoiced_cents` + Σ current QuickBooks invoices on the line
- `available_cents` = `ceiling_cents − invoiced_cents`
- a minimal invoice list: `[{ ref_number, txn_date, invoiced_cents, balance_cents }]` (header fields only — no memos or line descriptions, matching that repo's existing QuickBooks discipline)

**New route (in `contract-management`):** `GET /api/partner-portal/delivery-funding?code=<project_code>` with the same Bearer secret.

**Response (200)**
```jsonc
{
  "projectCode": "EXA.C014.T002.GGS",
  "contractNumber": "EXA.C014",
  "kind": "task_order",
  "ceilingCents": 50000000,
  "invoicedCents": 31250000,
  "availableCents": 18750000,
  "invoices": [
    { "refNumber": "INV-1042", "txnDate": "2026-05-01", "invoicedCents": 12500000, "balanceCents": 0 }
  ]
}
```

This is the one piece that **widens the boundary** (it exposes QuickBooks figures the partner-portal route withholds). Because the owner of `contract-management` is the same owner, this is a decision they can make directly; it should be recorded there the way that repo records such decisions.

---

## 5. LMS consumer implementation

- **Client:** a server-side module `src/lib/integrations/contracts/client.ts` that calls the route(s) with `CONTRACTS_API_SECRET` (server env var; never shipped to the browser). All calls are server-to-server, read-only.
- **Secret:** stored in the LMS's Vercel env as `CONTRACTS_API_SECRET`; the matching hash is set on the `contract-management` side (its `private.job_credentials`, row e.g. `lms_gems`), exactly as the partner portal's is provisioned.
- **Surfacing:** on the event finance panel (gated behind `gems.finance.view`), show contract number, funding line, and — once Tier 2 exists — ceiling / invoiced / available and invoice headers, all **read-only**. No LMS table stores these; they are fetched per view (short cache, e.g. 5 min, keyed on `project_code`).
- **Failure modes:** a `404`/missing project code shows "not linked to a contract yet" (prompt to map it); a transport error shows "funding status unavailable," never a stale/guessed figure.

---

## 6. Security & governance

- **Reference, don't copy.** The LMS persists only the `project_code` link on the event. Contract, funding, and invoice figures are read live and not stored — keeping the LMS consistent with `contract-management`'s "metadata and links only, never CUI" rule, and avoiding a second source of truth for federal billing data.
- **Least privilege.** Server-to-server only; a single scoped secret; anon-only DB functions that return the minimal fields listed; invoice **headers only**, never memos or line descriptions.
- **Owner decision (Tier 2).** Exposing invoiced/available figures is a deliberate widening of the cross-system surface; it is made and recorded on the `contract-management` side before the LMS consumes it.

---

## 7. What `contract-management` must provide

| Item | Tier | Owner action |
|---|---|---|
| Issue the LMS a `CONTRACTS_API_SECRET` (hash in `private.job_credentials`) | 1 | Provision secret |
| LMS consumes existing `partner_portal_contract` by `project_code` | 1 | None (works today) |
| New `public.delivery_funding_status` function + `/api/partner-portal/delivery-funding` route (ceiling/invoiced/available + invoice headers) | 2 | Decision + build in `contract-management` |

**LMS-side, independent of the above:** add `gems_training_events.project_code` + an admin mapping screen to reconcile GEMS PO/contract identifiers to contract-management project codes (§2). That can proceed now; the live reads light up as each tier lands.
