import { z } from "zod";
import { GEMS_PERMISSIONS } from "./permissions";

// ─────────────────────────────────────────────────────────────────
// Request shapes for the GEMS API. Every object is strict: an unknown
// field is rejected, so a caller cannot set columns the API does not
// offer (gems_id, event_code, status_code on update, audit columns).
// GEMS's own API bound raw database rows and allowed exactly that.
// ─────────────────────────────────────────────────────────────────

/** A real calendar date, YYYY-MM-DD. */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, "Not a real date");

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, "Use HH:MM");
const id = z.string().uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();
const optionalId = id.nullable().optional();
const optionalDate = isoDate.nullable().optional();

const eventFields = {
  event_type: z.enum(["course", "meeting", "curriculum_update", "other"]).optional(),
  course_id: optionalId,
  course_product_code: optionalText(50),
  customer_id: optionalId,
  customer_division_id: optionalId,
  division_id: optionalId,
  training_location_id: optionalId,
  training_contact_id: optionalId,
  shipping_location_id: optionalId,
  shipping_contact_id: optionalId,
  start_time: time.nullable().optional(),
  end_time: time.nullable().optional(),
  time_zone: optionalText(64),
  length_days: z.number().positive().max(366).nullable().optional(),
  expected_students: z.number().int().min(0).max(100000).nullable().optional(),
  instructor_user_id: optionalId,
  instructor_status: z.enum(["available", "not_available"]).nullable().optional(),
  program_manager_user_id: optionalId,
  logistics_manager_user_id: optionalId,
  ordered_by_user_id: optionalId,
  order_date: optionalDate,
  material_delivery_date: optionalDate,
  scheduled_delivery_date: optionalDate,
  print_order_no: optionalText(50),
  deliver_materials_by_email: z.boolean().optional(),
  deliver_materials_by_print: z.boolean().optional(),
  course_notes: optionalText(10000),
  management_notes: optionalText(10000),
};

const endNotBeforeStart = (v: { start_date?: string; end_date?: string }) =>
  !v.start_date || !v.end_date || v.end_date >= v.start_date;
const endMessage = { message: "end_date cannot be before start_date", path: ["end_date"] };

export const gemsEventCreateSchema = z
  .object({ start_date: isoDate, end_date: isoDate, status_code: text(40).optional(), ...eventFields })
  .strict()
  .refine(endNotBeforeStart, endMessage);

export const gemsEventUpdateSchema = z
  .object({
    start_date: isoDate.optional(),
    end_date: isoDate.optional(),
    locked: z.boolean().optional(),
    archived: z.boolean().optional(),
    ...eventFields,
  })
  .strict()
  .refine(endNotBeforeStart, endMessage)
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to update" });

export const gemsEventStatusSchema = z
  .object({ status_code: text(40), reason: optionalText(1000) })
  .strict();

const address = {
  address_line1: optionalText(200),
  address_line2: optionalText(200),
  city: optionalText(100),
  state: optionalText(50),
  postal_code: optionalText(20),
};

const customerFields = {
  customer_code: optionalText(50),
  division_id: optionalId,
  ...address,
  country: optionalText(100),
  phone: optionalText(50),
  // Plain text, not a checked email address: GEMS holds values here that
  // are not one, and a customer imported with such a value must stay editable.
  email: optionalText(254),
  sponsor: optionalText(200),
  notes: optionalText(5000),
  is_active: z.boolean().optional(),
};
export const gemsCustomerCreateSchema = z.object({ name: text(200), ...customerFields }).strict();
export const gemsCustomerUpdateSchema = z.object({ name: text(200).optional(), ...customerFields }).strict();

const locationType = z.enum(["training", "offsite", "venue", "shipping"]);
const locationFields = {
  customer_id: optionalId,
  ...address,
  time_zone: optionalText(64),
  mailing_address_line1: optionalText(200),
  mailing_address_line2: optionalText(200),
  mailing_city: optionalText(100),
  mailing_state: optionalText(50),
  mailing_postal_code: optionalText(20),
  is_virtual: z.boolean().optional(),
  notes: optionalText(5000),
  is_active: z.boolean().optional(),
};
export const gemsLocationCreateSchema = z
  .object({ name: text(200), location_type: locationType, ...locationFields })
  .strict();
export const gemsLocationUpdateSchema = z
  .object({ name: text(200).optional(), location_type: locationType.optional(), ...locationFields })
  .strict();

const contactFields = {
  customer_id: optionalId,
  location_id: optionalId,
  contact_type: z.enum(["training", "shipping", "customer", "venue"]).optional(),
  first_name: optionalText(100),
  last_name: optionalText(100),
  title: optionalText(100),
  email: z.string().trim().email().max(254).nullable().optional(),
  phone: optionalText(50),
  is_active: z.boolean().optional(),
};
export const gemsContactCreateSchema = z
  .object(contactFields)
  .strict()
  .refine((v) => Boolean(v.first_name || v.last_name || v.email), {
    message: "A contact needs a name or an email",
  });
export const gemsContactUpdateSchema = z.object(contactFields).strict();

export const gemsGrantSchema = z
  .object({ user_id: id, permission: z.enum(GEMS_PERMISSIONS), reason: optionalText(500) })
  .strict();

export const uuidParam = id;
