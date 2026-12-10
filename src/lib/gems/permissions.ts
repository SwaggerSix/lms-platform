// ─────────────────────────────────────────────────────────────────
// GEMS permissions (client-safe: no server imports).
//
// GEMS access is granted to a person explicitly (gems_access_grants), on
// top of their LMS role. It is deliberately not part of the custom-role
// catalog in src/lib/auth/permissions.ts: that model gives every admin
// every permission by default, and GEMS holds customer billing data that
// most LMS admins must not see. Only super_admin holds every GEMS
// permission without a grant, as with authorize().
// ─────────────────────────────────────────────────────────────────

export const GEMS_PERMISSIONS = [
  "gems.schedule",
  "gems.finance.view",
  "gems.finance.edit",
  "gems.admin",
] as const;

export type GemsPermission = (typeof GEMS_PERMISSIONS)[number];

export const GEMS_PERMISSION_LABELS: Record<GemsPermission, { label: string; description: string }> = {
  "gems.schedule": {
    label: "Schedule events",
    description: "Create and edit training events, customers, locations and statuses. No money.",
  },
  "gems.finance.view": {
    label: "View GEMS finance",
    description: "See money, purchase orders, invoices and GEMS reports.",
  },
  "gems.finance.edit": {
    label: "Edit GEMS finance",
    description: "Enter expenses, invoices and purchase orders. Includes viewing them.",
  },
  "gems.admin": {
    label: "Administer GEMS",
    description: "Manage GEMS reference lists and grant GEMS access to people.",
  },
};

/** Permissions a grant brings with it: editing finance needs seeing it. */
const IMPLIES: Partial<Record<GemsPermission, GemsPermission[]>> = {
  "gems.finance.edit": ["gems.finance.view"],
};

export function isGemsPermission(value: unknown): value is GemsPermission {
  return typeof value === "string" && (GEMS_PERMISSIONS as readonly string[]).includes(value);
}

/**
 * A person's GEMS permissions from their role and their live grants.
 * Unknown permission strings in grants are ignored.
 */
export function resolveGemsPermissions(role: string | null | undefined, granted: readonly string[]): Set<GemsPermission> {
  if (role === "super_admin") return new Set(GEMS_PERMISSIONS);
  const out = new Set<GemsPermission>();
  for (const p of granted) {
    if (!isGemsPermission(p)) continue;
    out.add(p);
    for (const implied of IMPLIES[p] ?? []) out.add(implied);
  }
  return out;
}

/** True when the set holds at least one of `anyOf`. */
export function hasAnyGemsPermission(held: ReadonlySet<GemsPermission>, anyOf: readonly GemsPermission[]): boolean {
  return anyOf.some((p) => held.has(p));
}
