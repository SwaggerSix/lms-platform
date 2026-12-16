import { gemsDatePart, gemsTimePart } from "@/lib/integrations/gems/client";
import { getField } from "@/lib/integrations/gems/mirror/plan";

// ─────────────────────────────────────────────────────────────────
// GEMS import: turning a mirrored GEMS record into an LMS row.
//
// Pure functions, one per record type, so every mapping rule can be
// tested directly. Field names are the live GEMS API's (read from the
// mirror) and are matched case-insensitively, as in the mirror.
//
// Not imported, and still in the mirror: money and PO fields (Phase 3),
// fax numbers, GEMS's own audit stamps, and an event's logistics manager
// (GEMS has set none, and the live API does not show which list its id
// points at, so it is not guessed).
// ─────────────────────────────────────────────────────────────────

export type Value = string | number | boolean | null;
export type Row = Record<string, Value>;

export const IMPORT_TARGETS = ["division", "customer", "customer_division", "location", "contact", "event"] as const;
export type TargetKey = (typeof IMPORT_TARGETS)[number];

/** What a mapper needs to know about records outside the one it is mapping. */
export interface MapContext {
  /** The LMS id of an imported record, or null when it is not in the LMS. */
  idOf(target: TargetKey, gemsId: number | null): string | null;
  /** Event status code by GEMS's status text, lower-cased. */
  statusByGemsLabel: ReadonlyMap<string, string>;
  /** GEMS course product id → its product code and its name (GEMS's "description"). */
  products: ReadonlyMap<number, { code: string | null; name: string | null }>;
  /** LMS course id by GEMS course product id: matches an administrator made, which win. */
  courseIdByProductId: ReadonlyMap<number, string>;
  /** LMS course id by GEMS product code, lower-cased: what the import can tell by itself. */
  courseIdByProductCode: ReadonlyMap<string, string>;
  /** GEMS instructor id → their name in GEMS and their LMS user, if any (a match made by hand first). */
  instructors: ReadonlyMap<number, { name: string | null; userId: string | null }>;
  /** GEMS program manager id → LMS user id. */
  programManagerUserIds: ReadonlyMap<number, string>;
  /** GEMS course location id → the GEMS id of the customer it belongs to. */
  locationCustomerGemsId: ReadonlyMap<number, number | null>;
}

export type Mapped =
  | {
      /** Columns set when the record is created and never changed by the import. */
      create: Row;
      /** Columns the import keeps in step with GEMS. */
      fields: Row;
      /** Things worth telling an administrator, without names. */
      notes: string[];
    }
  | {
      /** Why the record cannot be imported. */
      skip: string;
      /**
       * GEMS holds nothing to tell the record by. Blank records are counted
       * and reported in one line, with `skip` saying what is missing,
       * because GEMS can hold thousands of them.
       */
      blank?: true;
    };

const NO_NAME = "(no name in GEMS)";

function text(row: unknown, field: string): string | null {
  const v = getField(row, field);
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  return trimmed === "" ? null : trimmed;
}

/** A GEMS key: a positive whole number. GEMS writes "no link" as null or 0. */
function id(row: unknown, field: string): number | null {
  const v = getField(row, field);
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
}

/** GEMS marks inactive rows with isActive: false; anything else is active. */
function active(row: unknown): boolean {
  return getField(row, "isActive") !== false;
}

function joined(parts: Array<string | null>): string | null {
  const kept = parts.filter((p): p is string => p !== null);
  return kept.length > 0 ? kept.join(", ") : null;
}

export function mapDivision(row: unknown): Mapped {
  const gemsId = id(row, "divisionId");
  if (gemsId === null) return { skip: "no division id" };
  const notes: string[] = [];
  const name = text(row, "divisionDescription") ?? text(row, "divisionAbbreviation");
  if (name === null) notes.push("has no name in GEMS");
  return {
    create: { gems_id: gemsId },
    fields: { name: name ?? NO_NAME, abbreviation: text(row, "divisionAbbreviation"), is_active: active(row) },
    notes,
  };
}

export function mapCustomer(row: unknown): Mapped {
  const gemsId = id(row, "customerId");
  if (gemsId === null) return { skip: "no customer id" };
  const notes: string[] = [];
  const name = text(row, "customerName") ?? text(row, "customerCode");
  if (name === null) notes.push("has no name in GEMS");
  return {
    create: { gems_id: gemsId },
    fields: {
      name: name ?? NO_NAME,
      customer_code: text(row, "customerCode"),
      address_line1: text(row, "address1"),
      address_line2: joined([text(row, "address2"), text(row, "address3")]),
      city: text(row, "city"),
      state: text(row, "state"),
      postal_code: text(row, "zipCode"),
      phone: text(row, "contactNo") ?? text(row, "phoneNo"),
      email: text(row, "email"),
      country: text(row, "country"),
      sponsor: text(row, "sponsor"),
      notes: text(row, "notes"),
      is_active: active(row),
    },
    notes,
  };
}

export function mapCustomerDivision(row: unknown, ctx: MapContext): Mapped {
  const gemsId = id(row, "customerDivisionId");
  if (gemsId === null) return { skip: "no customer division id" };
  // A customer division cannot exist without its customer in the LMS.
  const customerId = ctx.idOf("customer", id(row, "customerId"));
  if (customerId === null) return { skip: "its customer is not in the LMS" };
  const notes: string[] = [];
  const name = text(row, "divisionDescription") ?? text(row, "divisionAbbreviation");
  if (name === null) notes.push("has no name in GEMS");
  return {
    create: { gems_id: gemsId },
    fields: {
      customer_id: customerId,
      name: name ?? NO_NAME,
      abbreviation: text(row, "divisionAbbreviation"),
      is_active: active(row),
    },
    notes,
  };
}

/** GEMS course locations become LMS training locations. */
export function mapLocation(row: unknown, ctx: MapContext): Mapped {
  const gemsId = id(row, "courseLocationId");
  if (gemsId === null) return { skip: "no location id" };
  const notes: string[] = [];
  const name = text(row, "name") ?? text(row, "locationName");
  if (name === null) notes.push("has no name in GEMS");
  const customerGemsId = id(row, "customerId");
  const customerId = ctx.idOf("customer", customerGemsId);
  if (customerGemsId !== null && customerId === null) notes.push("its customer is not in the LMS");
  return {
    create: { gems_source: "CourseLocation", gems_id: gemsId, location_type: "training" },
    fields: {
      customer_id: customerId,
      name: name ?? NO_NAME,
      address_line1: text(row, "address1"),
      address_line2: joined([text(row, "address2"), text(row, "address3")]),
      city: text(row, "city"),
      state: text(row, "state"),
      postal_code: text(row, "zipCode") ?? text(row, "zip"),
      time_zone: text(row, "timeZone"),
      mailing_address_line1: text(row, "mailingAddress1"),
      mailing_address_line2: joined([text(row, "mailingAddress2"), text(row, "mailingAddress3")]),
      mailing_city: text(row, "mailingCity"),
      mailing_state: text(row, "mailingState"),
      mailing_postal_code: text(row, "mailingZipCode"),
      is_virtual: getField(row, "isVirtual") === true,
      is_active: active(row),
    },
    notes,
  };
}

/**
 * GEMS course location contacts. GEMS keeps one name field; the LMS keeps
 * first and last names, so the first word becomes the first name and the
 * rest the last name. GEMS's contact type "both" (training and shipping)
 * becomes "training", the LMS's default.
 */
export function mapContact(row: unknown, ctx: MapContext): Mapped {
  const gemsId = id(row, "courseLocationPocId");
  if (gemsId === null) return { skip: "no contact id" };
  const name = text(row, "name");
  const email = text(row, "emailAddress");
  if (name === null && email === null) return { skip: "has neither a name nor an email in GEMS" };

  const notes: string[] = [];
  const locationGemsId = id(row, "courseLocationId");
  const locationId = ctx.idOf("location", locationGemsId);
  if (locationGemsId !== null && locationId === null) notes.push("its location is not in the LMS");
  const customerGemsId = locationGemsId === null ? null : ctx.locationCustomerGemsId.get(locationGemsId) ?? null;

  const words = name === null ? [] : name.split(/\s+/);
  return {
    create: { gems_source: "CourseLocationPoc", gems_id: gemsId },
    fields: {
      customer_id: ctx.idOf("customer", customerGemsId),
      location_id: locationId,
      contact_type: text(row, "pocType")?.toLowerCase() === "shipping" ? "shipping" : "training",
      first_name: words[0] ?? null,
      last_name: words.length > 1 ? words.slice(1).join(" ") : null,
      email,
      phone: text(row, "phone"),
      is_active: active(row),
    },
    notes,
  };
}

const EVENT_CODE = /^[0-9]{4}-[0-9]{3,}$/;

function instructorStatus(row: unknown): string | null {
  const v = text(row, "instructorStatus")?.toLowerCase().replace(/\s+/g, "_");
  return v === "available" || v === "not_available" ? v : null;
}

/** A GEMS score: a positive number, else null (GEMS writes 0 for "not set"). */
function score(row: unknown, field: string): number | null {
  const v = getField(row, field);
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null;
}

/**
 * A GEMS training event. Skipped, with the reason, when the LMS could not
 * hold it at all: no usable code, dates or status. A link to a record the
 * LMS does not have is imported empty and noted.
 */
export function mapEvent(row: unknown, ctx: MapContext): Mapped {
  const gemsId = id(row, "eventId");
  if (gemsId === null) return { skip: "no event id" };
  const eventCode = text(row, "eventCode");
  // GEMS made a long run of events with nothing filled in (November 2026).
  if (eventCode === null && text(row, "courseStatus") === null && id(row, "courseProductId") === null && id(row, "customerId") === null) {
    return { skip: "no event code, status, course or customer", blank: true };
  }
  if (eventCode === null || !EVENT_CODE.test(eventCode)) return { skip: "its event code is not in the form YYYY-NNN" };
  const startDate = gemsDatePart(getField(row, "startDate"));
  if (startDate === null) return { skip: "it has no start date" };
  const endDate = gemsDatePart(getField(row, "endDate")) ?? startDate;
  if (endDate < startDate) return { skip: "its end date is before its start date" };
  const statusLabel = text(row, "courseStatus");
  const statusCode = statusLabel === null ? undefined : ctx.statusByGemsLabel.get(statusLabel.toLowerCase());
  if (statusCode === undefined) {
    return { skip: statusLabel === null ? "it has no status" : `its status "${statusLabel}" is not in the LMS's status list` };
  }

  const notes: string[] = [];
  /** The LMS id a GEMS link points at; a link the LMS cannot follow is noted. */
  const link = (target: TargetKey, field: string, what: string): string | null => {
    const linked = id(row, field);
    const lmsId = ctx.idOf(target, linked);
    if (linked !== null && lmsId === null) notes.push(`its ${what} is not in the LMS`);
    return lmsId;
  };

  const productId = id(row, "courseProductId");
  const product = productId === null ? undefined : ctx.products.get(productId);
  const productCode = product?.code ?? null;
  const matchedCourseId = productId === null ? undefined : ctx.courseIdByProductId.get(productId);
  const instructorGemsId = id(row, "instructorId");
  const instructor = instructorGemsId === null ? undefined : ctx.instructors.get(instructorGemsId);
  const length = getField(row, "length");
  const students = getField(row, "noOfStudents");
  const programManagerId = id(row, "programManagerId");

  return {
    create: { gems_id: gemsId, event_code: eventCode },
    fields: {
      status_code: statusCode,
      course_id:
        matchedCourseId ?? (productCode === null ? null : ctx.courseIdByProductCode.get(productCode.toLowerCase()) ?? null),
      course_product_code: productCode,
      // GEMS's own id and name for the course: most products have no code,
      // so these are what the event shows, and what a match is made on.
      gems_course_product_id: productId,
      gems_course_name: product?.name ?? null,
      customer_id: link("customer", "customerId", "customer"),
      customer_division_id: link("customer_division", "custDivisionId", "customer division"),
      division_id: link("division", "divisionId", "division"),
      training_location_id: link("location", "courseLocationId", "training location"),
      training_contact_id: link("contact", "trainingPocId", "training contact"),
      // GEMS keeps training and shipping contacts in one list (a contact's
      // type can be "both"), so a shipping contact is looked up the same way.
      shipping_contact_id: link("contact", "shippingPocId", "shipping contact"),
      start_date: startDate,
      end_date: endDate,
      start_time: gemsTimePart(getField(row, "startTime")),
      end_time: gemsTimePart(getField(row, "endTime")),
      time_zone: text(row, "timeZone"),
      // GEMS writes "not set" as 0 for both of these.
      length_days: typeof length === "number" && length > 0 ? Math.round(length * 100) / 100 : null,
      expected_students: typeof students === "number" && Number.isInteger(students) && students > 0 ? students : null,
      instructor_user_id: instructor?.userId ?? null,
      gems_instructor_id: instructorGemsId,
      gems_instructor_name: instructor?.name ?? null,
      instructor_status: instructorStatus(row),
      // Scores (operational, not money): promoted so Past Performance and
      // the event detail can read them without opening the raw mirror.
      instructor_score: score(row, "instructorScore"),
      overall_score: score(row, "overallScore"),
      score_base: score(row, "scoreBase"),
      program_manager_user_id: programManagerId === null ? null : ctx.programManagerUserIds.get(programManagerId) ?? null,
      deliver_materials_by_email: getField(row, "deliveryByEmail") === true,
      deliver_materials_by_print: getField(row, "deliveryByPrint") === true,
      management_notes: text(row, "managmentNotes"),
      locked: getField(row, "locked") === true,
      archived: getField(row, "archive") === true,
    },
    notes,
  };
}
