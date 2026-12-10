import type { GemsResource } from "./resource-routes";
import {
  gemsContactCreateSchema,
  gemsContactUpdateSchema,
  gemsCustomerCreateSchema,
  gemsCustomerUpdateSchema,
  gemsLocationCreateSchema,
  gemsLocationUpdateSchema,
} from "./schemas";

// The simple GEMS records and what the API exposes of each.

export const customersResource: GemsResource = {
  table: "gems_customers",
  columns:
    "id, gems_id, name, customer_code, division_id, address_line1, address_line2, city, state, postal_code, country, phone, email, sponsor, notes, is_active, created_at, updated_at",
  orderBy: "name",
  filters: ["division_id"],
  search: ["name", "customer_code"],
  createSchema: gemsCustomerCreateSchema,
  updateSchema: gemsCustomerUpdateSchema,
};

export const locationsResource: GemsResource = {
  table: "gems_locations",
  columns:
    "id, gems_source, gems_id, location_type, customer_id, name, address_line1, address_line2, city, state, postal_code, time_zone, mailing_address_line1, mailing_address_line2, mailing_city, mailing_state, mailing_postal_code, is_virtual, notes, is_active, created_at, updated_at",
  orderBy: "name",
  filters: ["customer_id", "location_type"],
  search: ["name", "city"],
  createSchema: gemsLocationCreateSchema,
  updateSchema: gemsLocationUpdateSchema,
};

export const contactsResource: GemsResource = {
  table: "gems_contacts",
  columns:
    "id, gems_source, gems_id, customer_id, location_id, contact_type, first_name, last_name, title, email, phone, is_active, created_at, updated_at",
  orderBy: "last_name",
  filters: ["customer_id", "location_id", "contact_type"],
  search: ["first_name", "last_name", "email"],
  createSchema: gemsContactCreateSchema,
  updateSchema: gemsContactUpdateSchema,
};
