/**
 * The LMS roles that can be event staff (instructor, manager) or GEMS
 * users. Learners are left out: they are never either. Shared by the
 * people pick list and by the check on an instructor match, so the two
 * cannot drift apart.
 */
export const GEMS_STAFF_ROLES = ["instructor", "manager", "admin", "super_admin"];
