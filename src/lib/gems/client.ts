"use client";

import { useEffect, useState } from "react";
import type { GemsPermission } from "./permissions";

// Browser-side helpers for the GEMS screens.

/**
 * Call a GEMS API route and return its JSON. Throws an Error carrying the
 * server's own message (for example "Event 2027-001 is locked"), so screens
 * can show it as is.
 */
export async function gemsFetch<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? "GET",
    ...(init?.body === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error((data as { error?: string } | null)?.error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong";
}

// One request per page load, shared by the sidebar and the GEMS tab bar.
let ownPermissions: Promise<GemsPermission[]> | null = null;

/** The signed-in user's GEMS permissions; null while loading, [] when none. */
export function useGemsPermissions(): GemsPermission[] | null {
  const [permissions, setPermissions] = useState<GemsPermission[] | null>(null);
  useEffect(() => {
    let live = true;
    ownPermissions ??= gemsFetch<{ permissions: GemsPermission[] }>("/api/gems/me")
      .then((r) => r.permissions)
      .catch(() => {
        ownPermissions = null; // let a later mount try again
        return [];
      });
    ownPermissions.then((p) => {
      if (live) setPermissions(p);
    });
    return () => {
      live = false;
    };
  }, []);
  return permissions;
}
