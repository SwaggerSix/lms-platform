-- ============================================================
-- GEMS matching: saying which LMS course and LMS user a GEMS
-- course and a GEMS instructor are
-- ============================================================
-- An imported training event names its course and its instructor the way
-- GEMS does: a course product id and an instructor id. The import links
-- them to an LMS course and an LMS user only when it can tell by itself:
-- a course through its GEMS product code (courses.metadata.gems_course_code),
-- an instructor through the partner portal or by email. Most cannot be
-- told that way (most GEMS course products have no code at all), so a GEMS
-- administrator can now say which LMS course or user each one is.
--
-- A match is applied by the import, to every event that uses that course
-- or instructor, and wins over what the import would work out by itself.
-- It is keyed on GEMS's own id, so several GEMS courses can be one LMS
-- course.
--
-- Access: service role only, like the other GEMS tables.
-- ============================================================

-- What GEMS calls the event's course, kept on the event. Until now only
-- the product code was kept, so an event whose product has no code showed
-- no course at all. No backfill is needed: the next import fills both.
ALTER TABLE gems_training_events
  ADD COLUMN gems_course_product_id INTEGER,
  ADD COLUMN gems_course_name TEXT;

CREATE TABLE gems_course_matches (
  gems_course_product_id INTEGER PRIMARY KEY CHECK (gems_course_product_id > 0),
  -- Deleting the course removes the match; the events fall back to what
  -- the import works out by itself.
  course_id UUID NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE gems_instructor_matches (
  gems_instructor_id INTEGER PRIMARY KEY CHECK (gems_instructor_id > 0),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE gems_course_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE gems_instructor_matches ENABLE ROW LEVEL SECURITY;

-- One row per GEMS course the events use: how many events, and how many
-- of them are linked to an LMS course.
-- Counted in the database so the matching screen needs one read, not
-- every event. security_invoker: the view gives no more access than the
-- events table does.
CREATE VIEW gems_course_usage WITH (security_invoker = true) AS
SELECT
  gems_course_product_id,
  max(course_product_code) AS product_code,
  max(gems_course_name) AS name,
  count(*)::INTEGER AS events,
  count(course_id)::INTEGER AS linked_events
FROM gems_training_events
WHERE gems_course_product_id IS NOT NULL
GROUP BY gems_course_product_id;

CREATE VIEW gems_instructor_usage WITH (security_invoker = true) AS
SELECT
  gems_instructor_id,
  max(gems_instructor_name) AS name,
  count(*)::INTEGER AS events,
  count(instructor_user_id)::INTEGER AS linked_events
FROM gems_training_events
WHERE gems_instructor_id IS NOT NULL
GROUP BY gems_instructor_id;

REVOKE ALL ON gems_course_matches, gems_instructor_matches, gems_course_usage, gems_instructor_usage
  FROM anon, authenticated;
