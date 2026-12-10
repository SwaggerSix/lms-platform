import type { FieldDef, RecordsConfig, Row } from "./gems-records";
import { personName } from "./format";

// What each simple GEMS record's screen shows: its list columns and its
// form fields. The field keys are the API's own field names, so they must
// match the request schemas in src/lib/gems/schemas.ts.

const text = (key: string) => (row: Row) => String(row[key] ?? "");
const cityState = (row: Row) => [row.city, row.state].filter(Boolean).join(", ");
const titleCase = (key: string) => (row: Row) => String(row[key] ?? "").replace(/^./, (c) => c.toUpperCase());

const ADDRESS: FieldDef[] = [
  { key: "address_line1", label: "Address line 1" },
  { key: "address_line2", label: "Address line 2" },
  { key: "city", label: "City" },
  { key: "state", label: "State" },
  { key: "postal_code", label: "Postal code" },
];
const ACTIVE: FieldDef = { key: "is_active", label: "Active", type: "checkbox", initial: true };

export const RECORD_CONFIGS = {
  customers: {
    title: "Customers",
    description: "The organizations training events are delivered for.",
    endpoint: "/api/gems/customers",
    singular: "Customer",
    columns: [
      { label: "Name", value: text("name") },
      { label: "Code", value: text("customer_code") },
      { label: "City", value: cityState },
      { label: "Phone", value: text("phone") },
    ],
    fields: [
      { key: "name", label: "Name", required: true },
      { key: "customer_code", label: "Customer code" },
      ...ADDRESS,
      { key: "phone", label: "Phone" },
      { key: "notes", label: "Notes", type: "textarea" },
      ACTIVE,
    ],
  },
  locations: {
    title: "Locations",
    description: "Where training is held and where materials are shipped.",
    endpoint: "/api/gems/locations",
    singular: "Location",
    filterByCustomer: true,
    columns: [
      { label: "Name", value: text("name") },
      { label: "Type", value: titleCase("location_type") },
      { label: "Customer", value: (row, lookups) => lookups.customerName(row.customer_id) },
      { label: "City", value: cityState },
    ],
    fields: [
      { key: "name", label: "Name", required: true },
      {
        key: "location_type",
        label: "Type",
        type: "select",
        required: true,
        initial: "training",
        options: [
          { label: "Training", value: "training" },
          { label: "Off-site", value: "offsite" },
          { label: "Venue", value: "venue" },
          { label: "Shipping", value: "shipping" },
        ],
      },
      { key: "customer_id", label: "Customer", type: "select", options: "customers" },
      ...ADDRESS,
      { key: "is_virtual", label: "Virtual (no physical address)", type: "checkbox", initial: false },
      { key: "notes", label: "Notes", type: "textarea" },
      ACTIVE,
    ],
  },
  contacts: {
    title: "Contacts",
    description: "People at customers and venues: training, shipping and customer contacts.",
    endpoint: "/api/gems/contacts",
    singular: "Contact",
    filterByCustomer: true,
    columns: [
      { label: "Name", value: (row) => personName(row as { first_name?: string; last_name?: string }) },
      { label: "Type", value: titleCase("contact_type") },
      { label: "Customer", value: (row, lookups) => lookups.customerName(row.customer_id) },
      { label: "Email", value: text("email") },
      { label: "Phone", value: text("phone") },
    ],
    fields: [
      { key: "first_name", label: "First name" },
      { key: "last_name", label: "Last name" },
      { key: "title", label: "Job title" },
      {
        key: "contact_type",
        label: "Type",
        type: "select",
        required: true,
        initial: "training",
        options: [
          { label: "Training", value: "training" },
          { label: "Shipping", value: "shipping" },
          { label: "Customer", value: "customer" },
          { label: "Venue", value: "venue" },
        ],
      },
      { key: "email", label: "Email", type: "email" },
      { key: "phone", label: "Phone" },
      { key: "customer_id", label: "Customer", type: "select", options: "customers" },
      { key: "location_id", label: "Location", type: "select", options: "locations" },
      ACTIVE,
    ],
  },
} satisfies Record<string, RecordsConfig>;

export type RecordKind = keyof typeof RECORD_CONFIGS;
