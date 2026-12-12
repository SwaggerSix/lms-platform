-- ============================================================
-- GEMS events and their LMS class sessions
-- ============================================================
-- A GEMS event reaches the LMS twice: the hourly import makes it a
-- gems_training_events row (the business record), and the older ILT sync
-- makes it an ilt_sessions row (the class learners see), which is where
-- rosters and attendance are kept. gems_event_sessions was created with
-- the core records to join the two, but nothing filled it.
--
-- This migration:
--   1. Adds gems_link_event_sessions(), which links each event to the
--      class session made from the same GEMS event. The import calls it
--      at the end of every run.
--   2. Adds gems_event_class_sessions, a view of an event's sessions with
--      roster and attendance counts, for the event screen.
--   3. Links what is already there.
-- ============================================================

-- ─── 1. Linking ──────────────────────────────────────────────

-- Both rows carry GEMS's own event id: gems_training_events.gems_id, and
-- ilt_sessions.external_id where external_source = 'gems'. Returns how many
-- links were added, or with p_dry_run how many would be. Safe to call again:
-- a session already linked (to any event) is left alone.
CREATE OR REPLACE FUNCTION gems_link_event_sessions(p_dry_run BOOLEAN DEFAULT false)
RETURNS INTEGER
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
AS $$
  WITH missing AS (
    SELECT e.id AS event_id, s.id AS ilt_session_id
    FROM ilt_sessions s
    JOIN gems_training_events e ON e.gems_id::TEXT = s.external_id
    WHERE s.external_source = 'gems'
      AND NOT EXISTS (SELECT 1 FROM gems_event_sessions l WHERE l.ilt_session_id = s.id)
  ),
  added AS (
    INSERT INTO gems_event_sessions (event_id, ilt_session_id)
    SELECT event_id, ilt_session_id FROM missing WHERE NOT p_dry_run
    ON CONFLICT DO NOTHING
    RETURNING 1
  )
  SELECT CASE WHEN p_dry_run THEN (SELECT count(*) FROM missing) ELSE (SELECT count(*) FROM added) END::INTEGER;
$$;

-- ─── 2. An event's class sessions, with counts ───────────────

-- One row per linked session. People are counted here, in the database, so
-- the GEMS screens never load learners' names or email addresses: those
-- stay behind the admin class-session pages.
--
-- A person can be on a session twice: as a line from a SharePoint roster
-- (ilt_roster_entries, no LMS account needed) and as an LMS registration
-- (ilt_attendance). The roster sync fills in user_id on a roster line whose
-- email has an account, so a registration with a roster line for the same
-- user is counted once, from the roster.
--
-- security_invoker: the view gives no more access than its tables do.
CREATE VIEW gems_event_class_sessions WITH (security_invoker = true) AS
SELECT
  l.event_id,
  s.id AS ilt_session_id,
  s.title,
  s.session_date,
  s.start_time,
  s.end_time,
  s.timezone,
  s.status,
  s.course_id,
  c.title AS course_title,
  (roster.people + registered.people)::INTEGER AS on_roster,
  (roster.attended + registered.attended)::INTEGER AS attended,
  (roster.absent + registered.absent)::INTEGER AS absent
FROM gems_event_sessions l
JOIN ilt_sessions s ON s.id = l.ilt_session_id
LEFT JOIN courses c ON c.id = s.course_id
CROSS JOIN LATERAL (
  SELECT
    count(*) AS people,
    count(*) FILTER (WHERE r.attendance_status = 'present') AS attended,
    count(*) FILTER (WHERE r.attendance_status = 'absent') AS absent
  FROM ilt_roster_entries r
  WHERE r.session_id = s.id
) roster
CROSS JOIN LATERAL (
  SELECT
    count(*) AS people,
    count(*) FILTER (WHERE a.attendance_status IN ('present', 'late')) AS attended,
    count(*) FILTER (WHERE a.attendance_status IN ('absent', 'no_show', 'excused')) AS absent
  FROM ilt_attendance a
  WHERE a.session_id = s.id
    AND a.registration_status = 'registered'
    AND NOT EXISTS (
      SELECT 1 FROM ilt_roster_entries r WHERE r.session_id = s.id AND r.user_id = a.user_id
    )
) registered;

-- ─── Access ──────────────────────────────────────────────────

-- As with every GEMS table: reached only through /api/gems routes, which
-- use the service role after checking the caller's GEMS grant.
REVOKE ALL ON gems_event_class_sessions FROM anon, authenticated;
REVOKE ALL ON FUNCTION gems_link_event_sessions(BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION gems_link_event_sessions(BOOLEAN) TO service_role;

-- ─── 3. Link what is already there ───────────────────────────

SELECT gems_link_event_sessions();
