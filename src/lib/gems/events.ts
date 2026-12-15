// What the API returns of a training event. No money columns exist yet
// (Phase 3); when they are added they must stay out of this list and be
// returned only to callers holding gems.finance.view.
export const EVENT_COLUMNS = [
  "id", "gems_id", "event_code", "status_code", "event_type", "course_id", "course_product_code",
  "gems_course_product_id", "gems_course_name",
  "customer_id", "customer_division_id", "division_id", "training_location_id", "training_contact_id",
  "shipping_location_id", "shipping_contact_id", "start_date", "end_date", "start_time", "end_time",
  "time_zone", "length_days", "expected_students", "instructor_score", "overall_score", "score_base",
  "instructor_user_id", "gems_instructor_id",
  "gems_instructor_name",
  "instructor_status", "program_manager_user_id", "logistics_manager_user_id", "ordered_by_user_id",
  "order_date", "material_delivery_date", "scheduled_delivery_date", "print_order_no",
  "deliver_materials_by_email", "deliver_materials_by_print", "course_notes", "management_notes",
  "locked", "archived", "created_at", "updated_at",
].join(", ");

/** List rows carry the customer's name so the grid needs no second call. */
export const EVENT_LIST_COLUMNS = `${EVENT_COLUMNS}, customer:gems_customers(id, name)`;

/**
 * What the API returns of an event's linked LMS class sessions: the
 * session, its course, and counts of people. The view counts them so no
 * learner's name or email address is read for the GEMS screens.
 */
export const CLASS_SESSION_COLUMNS = [
  "ilt_session_id", "title", "session_date", "start_time", "end_time", "timezone", "status",
  "course_id", "course_title", "on_roster", "attended", "absent",
].join(", ");
