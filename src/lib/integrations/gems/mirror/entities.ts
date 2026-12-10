// ─────────────────────────────────────────────────────────────────
// What the GEMS mirror reads.
//
// Endpoints come from the GEMS API as reviewed plus the live endpoints
// listed in gems-samples/SUMMARY.md. The live API (.NET 8) is newer than
// the source reviewed, so an endpoint may be missing or renamed: a 404 or
// 405 is reported on the run as "unavailable", never as a failure, and
// the rest of the run carries on. So is GEMS's own app page served with
// status 200, which is what the live API answers for a path it does not
// have (AccountsPayableManager, on the first live run), as long as that
// list has never returned records.
//
// Id fields are matched case-insensitively ("cpoid" finds "cpoId"),
// because the reviewed source and the live API case some names
// differently.
// ─────────────────────────────────────────────────────────────────

export interface GemsMirrorChild {
  /** Array property on the parent row holding the child rows. */
  key: string;
  /** Entity name the children are stored under. */
  entity: string;
  idField: string;
}

export interface GemsListEntity {
  entity: string;
  /** GET path returning every row of this entity. */
  path: string;
  idField: string;
  /** Child rows carried inside each parent row, mirrored as their own entity. */
  children?: GemsMirrorChild[];
}

export const GEMS_EVENT_ENTITY = "TrainingEvent";
export const GEMS_EVENT_ID_FIELD = "eventId";

/**
 * Fields GEMS's event search fills with the time it answered rather than
 * with the event's own value, so they are left out of an event read that
 * way. Seen on the second live run: every upcoming event counted as
 * changed, and `createDate` (equal to the time of the read) was the only
 * field that differed. An event read by id carries its real `createDate`,
 * which the mirror keeps.
 */
export const GEMS_EVENT_SEARCH_READ_TIME_FIELDS: readonly string[] = ["createDate"];

/** Reference lists, each read in full on every run. */
export const GEMS_LIST_ENTITIES: readonly GemsListEntity[] = [
  { entity: "Customer", path: "/api/Customer/", idField: "customerId" },
  { entity: "CustomerDivision", path: "/api/CustomerDivision", idField: "customerDivisionId" },
  { entity: "Division", path: "/api/Division", idField: "divisionId" },
  {
    entity: "CustomersPo",
    path: "/api/CustomerPO",
    idField: "cpoid",
    children: [{ key: "customersPodetails", entity: "CustomersPodetail", idField: "cpodetailId" }],
  },
  { entity: "Instructor", path: "/api/Instructor", idField: "instructorId" },
  { entity: "ProgramManager", path: "/api/ProgramManager/", idField: "programManagerId" },
  { entity: "AccountsPayableManager", path: "/api/AccountsPayableManager", idField: "accountsPayableManagerId" },
  { entity: "CourseProduct", path: "/api/CourseProduct", idField: "courseProductId" },
  { entity: "CourseLocation", path: "/api/CourseLocation", idField: "courseLocationId" },
  { entity: "CourseLocationPoc", path: "/api/CourseLocationPoc", idField: "courseLocationPocid" },
  { entity: "SinNo", path: "/api/SIN", idField: "sinNoId" },
  { entity: "Airport", path: "/api/Airport/", idField: "airportId" },
];

/** Every entity name the mirror can store, for counts and reports. */
export const GEMS_MIRROR_ENTITY_NAMES: readonly string[] = [
  GEMS_EVENT_ENTITY,
  ...GEMS_LIST_ENTITIES.flatMap((e) => [e.entity, ...(e.children ?? []).map((c) => c.entity)]),
];
