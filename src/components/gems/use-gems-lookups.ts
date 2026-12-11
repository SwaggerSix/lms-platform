"use client";

import { useEffect, useMemo, useState } from "react";
import type { SelectOption } from "@/components/ui/select";
import { errorMessage, gemsFetch } from "@/lib/gems/client";
import { personName } from "./format";

// The pick lists the GEMS screens share: statuses, divisions, courses,
// customers, locations, contacts and staff. A screen names the ones it
// needs and gets them loaded once, in parallel.

export type LookupName = "reference" | "customers" | "locations" | "contacts" | "people";

export interface Status { code: string; label: string; is_active: boolean }
export interface Division { id: string; name: string; is_active: boolean }
export interface Course { id: string; title: string; status: string; slug: string; gems_course_code: string | null }
export interface Customer { id: string; name: string; is_active: boolean }
export interface Location { id: string; name: string; location_type: string; customer_id: string | null; city: string | null; is_active: boolean }
export interface Contact { id: string; first_name: string | null; last_name: string | null; email: string | null; contact_type: string; customer_id: string | null; is_active: boolean }
export interface Person { id: string; first_name: string | null; last_name: string | null; email: string; role: string }

export interface GemsLookups {
  loading: boolean;
  error: string | null;
  statuses: Status[];
  divisions: Division[];
  courses: Course[];
  customers: Customer[];
  locations: Location[];
  contacts: Contact[];
  people: Person[];
}

const EMPTY: Omit<GemsLookups, "loading" | "error"> = {
  statuses: [], divisions: [], courses: [], customers: [], locations: [], contacts: [], people: [],
};

// Inactive records are loaded too, so an old event still shows the name of
// a customer or location that has since been deactivated.
const WHOLE_LIST = "limit=1000&include_inactive=true";

export function useGemsLookups(needs: readonly LookupName[]): GemsLookups {
  const [data, setData] = useState(EMPTY);
  const [loading, setLoading] = useState(needs.length > 0);
  const [error, setError] = useState<string | null>(null);
  const key = needs.join(",");

  useEffect(() => {
    if (!key) return;
    let live = true;
    const want = (name: LookupName) => key.split(",").includes(name);
    type Items<T> = { items: T[] };
    Promise.all([
      want("reference")
        ? gemsFetch<{ statuses: Status[]; divisions: Division[]; courses: Course[] }>("/api/gems/reference")
        : null,
      want("customers") ? gemsFetch<Items<Customer>>(`/api/gems/customers?${WHOLE_LIST}`) : null,
      want("locations") ? gemsFetch<Items<Location>>(`/api/gems/locations?${WHOLE_LIST}`) : null,
      want("contacts") ? gemsFetch<Items<Contact>>(`/api/gems/contacts?${WHOLE_LIST}`) : null,
      want("people") ? gemsFetch<{ people: Person[] }>("/api/gems/people") : null,
    ])
      .then(([reference, customers, locations, contacts, people]) => {
        if (!live) return;
        setData({
          statuses: reference?.statuses ?? [],
          divisions: reference?.divisions ?? [],
          courses: reference?.courses ?? [],
          customers: customers?.items ?? [],
          locations: locations?.items ?? [],
          contacts: contacts?.items ?? [],
          people: people?.people ?? [],
        });
        setError(null);
      })
      .catch((err) => live && setError(errorMessage(err)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [key]);

  return useMemo(() => ({ ...data, loading, error }), [data, loading, error]);
}

// ── Turning lookups into dropdown options and display names ───────

/**
 * Options for a dropdown: active records, plus the currently selected one
 * even if it has been deactivated (marked), so saving does not drop it.
 */
export function optionsFor<T extends { id: string; is_active?: boolean }>(
  rows: readonly T[],
  label: (row: T) => string,
  selectedId?: string
): SelectOption[] {
  return rows
    .filter((r) => r.is_active !== false || r.id === selectedId)
    .map((r) => ({ value: r.id, label: r.is_active === false ? `${label(r)} (inactive)` : label(r) }));
}

export const locationLabel = (l: Location) => (l.city ? `${l.name} (${l.city})` : l.name);
export const contactLabel = (c: Contact) => personName(c);
export const courseLabel = (c: Course) => (c.gems_course_code ? `${c.title} (${c.gems_course_code})` : c.title);

/** id → display name, for table cells. */
export function nameMap<T extends { id: string }>(rows: readonly T[], label: (row: T) => string): Map<string, string> {
  return new Map(rows.map((r) => [r.id, label(r)]));
}
