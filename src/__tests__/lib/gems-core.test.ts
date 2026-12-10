import { describe, it, expect } from "vitest";
import { GEMS_PERMISSIONS, hasAnyGemsPermission, resolveGemsPermissions } from "@/lib/gems/permissions";
import {
  gemsContactCreateSchema,
  gemsCustomerUpdateSchema,
  gemsEventCreateSchema,
  gemsEventStatusSchema,
  gemsEventUpdateSchema,
  gemsGrantSchema,
  gemsLocationCreateSchema,
} from "@/lib/gems/schemas";
import { dbErrorResponse, likePattern } from "@/lib/gems/http";

// GEMS permissions, request shapes and error mapping. All data is fictional.

describe("resolveGemsPermissions", () => {
  it("gives an LMS admin nothing without a grant", () => {
    expect(resolveGemsPermissions("admin", []).size).toBe(0);
  });

  it("gives super_admin everything without a grant", () => {
    expect([...resolveGemsPermissions("super_admin", [])].sort()).toEqual([...GEMS_PERMISSIONS].sort());
  });

  it("returns exactly what was granted, ignoring unknown strings", () => {
    expect([...resolveGemsPermissions("manager", ["gems.schedule", "gems.everything", "courses.edit"])]).toEqual([
      "gems.schedule",
    ]);
  });

  it("lets finance editors see finance, but not the other way round", () => {
    expect(resolveGemsPermissions("admin", ["gems.finance.edit"]).has("gems.finance.view")).toBe(true);
    expect(resolveGemsPermissions("admin", ["gems.finance.view"]).has("gems.finance.edit")).toBe(false);
  });

  it("does not let gems.admin or gems.schedule see finance", () => {
    const held = resolveGemsPermissions("admin", ["gems.admin", "gems.schedule"]);
    expect(hasAnyGemsPermission(held, ["gems.finance.view", "gems.finance.edit"])).toBe(false);
  });
});

describe("event schemas", () => {
  const ok = { start_date: "2027-03-01", end_date: "2027-03-02" };

  it("accepts a minimal event", () => {
    expect(gemsEventCreateSchema.safeParse(ok).success).toBe(true);
  });

  it("rejects fields the API does not offer", () => {
    for (const extra of [{ event_code: "2027-001" }, { gems_id: 5 }, { created_by: "x" }, { locked: true }]) {
      expect(gemsEventCreateSchema.safeParse({ ...ok, ...extra }).success).toBe(false);
    }
    // Status changes go through the status route, so they are recorded.
    expect(gemsEventUpdateSchema.safeParse({ status_code: "scheduled" }).success).toBe(false);
    expect(gemsEventUpdateSchema.safeParse({ event_code: "2027-009" }).success).toBe(false);
  });

  it("rejects impossible dates and an end before the start", () => {
    expect(gemsEventCreateSchema.safeParse({ ...ok, start_date: "2027-02-30" }).success).toBe(false);
    expect(gemsEventCreateSchema.safeParse({ ...ok, start_date: "03/01/2027" }).success).toBe(false);
    expect(gemsEventCreateSchema.safeParse({ start_date: "2027-03-02", end_date: "2027-03-01" }).success).toBe(false);
    expect(gemsEventUpdateSchema.safeParse({ start_date: "2027-03-02", end_date: "2027-03-01" }).success).toBe(false);
  });

  it("allows clearing optional fields and locking on update, but not an empty update", () => {
    expect(gemsEventUpdateSchema.safeParse({ customer_id: null, course_notes: null }).success).toBe(true);
    expect(gemsEventUpdateSchema.safeParse({ locked: true }).success).toBe(true);
    expect(gemsEventUpdateSchema.safeParse({}).success).toBe(false);
  });

  it("checks times, ids and counts", () => {
    expect(gemsEventCreateSchema.safeParse({ ...ok, start_time: "08:30" }).success).toBe(true);
    expect(gemsEventCreateSchema.safeParse({ ...ok, start_time: "25:00" }).success).toBe(false);
    expect(gemsEventCreateSchema.safeParse({ ...ok, customer_id: "not-a-uuid" }).success).toBe(false);
    expect(gemsEventCreateSchema.safeParse({ ...ok, expected_students: -1 }).success).toBe(false);
  });

  it("needs a status code to change status", () => {
    expect(gemsEventStatusSchema.safeParse({ status_code: "scheduled", reason: "Confirmed" }).success).toBe(true);
    expect(gemsEventStatusSchema.safeParse({ reason: "no status" }).success).toBe(false);
  });
});

describe("other schemas", () => {
  it("needs a known location type and a name", () => {
    expect(gemsLocationCreateSchema.safeParse({ name: "Example Training Room", location_type: "training" }).success).toBe(true);
    expect(gemsLocationCreateSchema.safeParse({ name: "Example", location_type: "warehouse" }).success).toBe(false);
    expect(gemsLocationCreateSchema.safeParse({ name: "  ", location_type: "venue" }).success).toBe(false);
  });

  it("takes the fields GEMS holds for a customer and a location, and nothing unknown", () => {
    // A customer's email is plain text: GEMS holds values there that are not addresses.
    expect(gemsCustomerUpdateSchema.safeParse({ email: "see notes", country: "Exampleland", sponsor: null }).success).toBe(true);
    expect(gemsCustomerUpdateSchema.safeParse({ fax: "555-0100" }).success).toBe(false);
    expect(
      gemsLocationCreateSchema.safeParse({
        name: "Example Annex", location_type: "training", time_zone: "ET", mailing_address_line1: "PO Box 1",
        mailing_city: "Exampleton", mailing_state: "EX", mailing_postal_code: "00002",
      }).success
    ).toBe(true);
    expect(gemsLocationCreateSchema.safeParse({ name: "Example", location_type: "training", mailing_country: "X" }).success).toBe(false);
  });

  it("needs a name or an email for a contact", () => {
    expect(gemsContactCreateSchema.safeParse({ email: "contact@example.test" }).success).toBe(true);
    expect(gemsContactCreateSchema.safeParse({ phone: "555-0100" }).success).toBe(false);
    expect(gemsContactCreateSchema.safeParse({ first_name: "Pat", email: "not-an-email" }).success).toBe(false);
  });

  it("only grants known GEMS permissions", () => {
    const user_id = "11111111-1111-4111-8111-111111111111";
    expect(gemsGrantSchema.safeParse({ user_id, permission: "gems.schedule" }).success).toBe(true);
    expect(gemsGrantSchema.safeParse({ user_id, permission: "courses.edit" }).success).toBe(false);
  });
});

describe("dbErrorResponse", () => {
  const status = (code: string) => dbErrorResponse("test", { code, message: "Event 2027-001 is locked" }).status;

  it("passes on the database's rule refusals and hides everything else", async () => {
    expect(status("23503")).toBe(400);
    expect(status("23505")).toBe(409);
    expect(status("P0002")).toBe(404);
    const locked = dbErrorResponse("test", { code: "P0001", message: "Event 2027-001 is locked" });
    expect(locked.status).toBe(409);
    expect(await locked.json()).toEqual({ error: "Event 2027-001 is locked" });

    const unknown = dbErrorResponse("test", { code: "XX000", message: "relation secret_table does not exist" });
    expect(unknown.status).toBe(500);
    expect(await unknown.json()).toEqual({ error: "Internal server error" });
  });
});

describe("likePattern", () => {
  it("escapes wildcard characters in search text", () => {
    expect(likePattern("50%_a\\b")).toBe("%50\\%\\_a\\\\b%");
  });
});
