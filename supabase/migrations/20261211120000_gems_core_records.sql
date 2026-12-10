-- ============================================================
-- GEMS core records (Phase 2a of bringing GEMS into the LMS)
-- ============================================================
-- The LMS's own GEMS records: training events, customers and their
-- divisions, locations and contacts, event statuses, safe event codes and
-- GEMS access grants. No money yet: course fees, expenses, invoices, POs
-- and task orders come in Phase 3, once finance has agreed the formulas
-- and the PO boundary with contract-management is decided.
--
-- Every table carries gems_id (GEMS's own key) so the parallel run can
-- match each LMS record to its GEMS record.
--
-- Access: all tables are service-role only (RLS on, no policies, grants
-- revoked). Server routes check the caller's GEMS grant first. GEMS access
-- is an explicit per-person grant, not part of a role: an LMS admin gets
-- nothing here unless granted.
-- ============================================================

-- ─── Access grants ───────────────────────────────────────────

-- One row per grant. A grant is revoked by stamping revoked_at, never
-- deleted, so who had access when is kept.
CREATE TABLE gems_access_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL
    CHECK (permission IN ('gems.schedule', 'gems.finance.view', 'gems.finance.edit', 'gems.admin')),
  reason TEXT,
  granted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_by UUID REFERENCES users(id) ON DELETE SET NULL,
  revoked_at TIMESTAMPTZ
);

-- At most one live grant per person and permission.
CREATE UNIQUE INDEX uq_gems_access_grants_live
  ON gems_access_grants(user_id, permission) WHERE revoked_at IS NULL;

-- The only change allowed is revoking a live grant (setting revoked_at and
-- revoked_by once). Everything else about a grant is history. The one
-- exception: granted_by and revoked_by may be cleared, which is what
-- ON DELETE SET NULL does when that user is deleted.
CREATE OR REPLACE FUNCTION gems_access_grants_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.permission IS DISTINCT FROM OLD.permission
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.granted_at IS DISTINCT FROM OLD.granted_at
     OR (NEW.granted_by IS DISTINCT FROM OLD.granted_by AND NEW.granted_by IS NOT NULL) THEN
    RAISE EXCEPTION 'GEMS access grants can only be revoked, not edited';
  END IF;

  IF OLD.revoked_at IS NOT NULL THEN
    -- Already revoked: nothing more may change.
    IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
       OR (NEW.revoked_by IS DISTINCT FROM OLD.revoked_by AND NEW.revoked_by IS NOT NULL) THEN
      RAISE EXCEPTION 'GEMS access grants can only be revoked, not edited';
    END IF;
  ELSIF NEW.revoked_at IS NULL AND NEW.revoked_by IS NOT NULL THEN
    RAISE EXCEPTION 'GEMS access grants can only be revoked, not edited';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_gems_access_grants_guard
  BEFORE UPDATE ON gems_access_grants
  FOR EACH ROW EXECUTE FUNCTION gems_access_grants_guard();

-- ─── Reference lists ─────────────────────────────────────────

-- Replaces GEMS's free-text CourseStatus. gems_label is the text GEMS
-- stores, for matching imported events.
CREATE TABLE gems_event_statuses (
  code TEXT PRIMARY KEY CHECK (code ~ '^[a-z][a-z_]*$'),
  label TEXT NOT NULL UNIQUE,
  gems_label TEXT UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The values seen in live GEMS data (see gems/types.ts). More can be added
-- once the live CalendarStatus list is read.
INSERT INTO gems_event_statuses (code, label, gems_label, sort_order) VALUES
  ('development', 'Development', 'Development', 10),
  ('tentative', 'Tentative', 'Tentative', 20),
  ('scheduled', 'Scheduled', 'Scheduled', 30),
  ('postponed', 'Postponed', 'Postponed', 40),
  ('canceled', 'Canceled', 'Canceled', 50);

-- GEMS's own divisions (the business units that deliver events).
CREATE TABLE gems_divisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gems_id INTEGER UNIQUE,
  name TEXT NOT NULL,
  abbreviation TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ─── Customers, locations, contacts ──────────────────────────

CREATE TABLE gems_customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gems_id INTEGER UNIQUE,
  name TEXT NOT NULL,
  customer_code TEXT UNIQUE,
  division_id UUID REFERENCES gems_divisions(id) ON DELETE SET NULL,
  address_line1 TEXT,
  address_line2 TEXT,
  city TEXT,
  state TEXT,
  postal_code TEXT,
  phone TEXT,
  notes TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE gems_customer_divisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gems_id INTEGER UNIQUE,
  customer_id UUID NOT NULL REFERENCES gems_customers(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  abbreviation TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_gems_customer_divisions_customer ON gems_customer_divisions(customer_id);

-- One table for GEMS's training (course) locations, off-site locations,
-- venues and shipping addresses. gems_source names the GEMS table a row
-- came from, since their ids overlap.
CREATE TABLE gems_locations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gems_source TEXT CHECK (gems_source IN ('CourseLocation', 'OffSiteLocation', 'Venue', 'ShippingAddress')),
  gems_id INTEGER,
  location_type TEXT NOT NULL CHECK (location_type IN ('training', 'offsite', 'venue', 'shipping')),
  customer_id UUID REFERENCES gems_customers(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  address_line1 TEXT,
  address_line2 TEXT,
  city TEXT,
  state TEXT,
  postal_code TEXT,
  is_virtual BOOLEAN NOT NULL DEFAULT false,
  notes TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (gems_source, gems_id),
  CHECK ((gems_source IS NULL) = (gems_id IS NULL))
);

CREATE INDEX idx_gems_locations_customer ON gems_locations(customer_id);

-- Points of contact. Replaces GEMS's CourseLocationPOCS, CustomersPOCS,
-- VenuesPOCS and OffSiteLocationPOCS.
CREATE TABLE gems_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gems_source TEXT CHECK (gems_source IN ('CourseLocationPoc', 'CustomersPoc', 'VenuesPoc', 'OffSiteLocationPoc')),
  gems_id INTEGER,
  customer_id UUID REFERENCES gems_customers(id) ON DELETE RESTRICT,
  location_id UUID REFERENCES gems_locations(id) ON DELETE SET NULL,
  contact_type TEXT NOT NULL DEFAULT 'training' CHECK (contact_type IN ('training', 'shipping', 'customer', 'venue')),
  first_name TEXT,
  last_name TEXT,
  title TEXT,
  email TEXT,
  phone TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (gems_source, gems_id),
  CHECK ((gems_source IS NULL) = (gems_id IS NULL)),
  CHECK (coalesce(first_name, last_name, email) IS NOT NULL)
);

CREATE INDEX idx_gems_contacts_customer ON gems_contacts(customer_id);
CREATE INDEX idx_gems_contacts_location ON gems_contacts(location_id);

-- ─── Codes ───────────────────────────────────────────────────

-- Per-year counters for event codes (YYYY-NNN) and customer PO codes
-- (yy-NNN). GEMS computed MAX()+1 with no lock and no unique index, so two
-- saves at once could get the same code; here the counter row is locked by
-- the update itself, and codes are unique in the tables that use them.
CREATE TABLE gems_code_counters (
  kind TEXT NOT NULL CHECK (kind IN ('event', 'cpo')),
  year INTEGER NOT NULL CHECK (year BETWEEN 2000 AND 2999),
  last_value INTEGER NOT NULL CHECK (last_value >= 0),
  PRIMARY KEY (kind, year)
);

-- Format a counter value: at least three digits, and a fourth (or more)
-- after 999 rather than failing or wrapping.
CREATE OR REPLACE FUNCTION gems_format_code(p_kind TEXT, p_year INTEGER, p_value INTEGER)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_kind WHEN 'event' THEN p_year::TEXT ELSE lpad((p_year % 100)::TEXT, 2, '0') END
         || '-'
         || CASE WHEN p_value < 1000 THEN lpad(p_value::TEXT, 3, '0') ELSE p_value::TEXT END;
$$;

-- The next code of a kind for a year.
CREATE OR REPLACE FUNCTION gems_next_code(p_kind TEXT, p_year INTEGER)
RETURNS TEXT
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  next_value INTEGER;
BEGIN
  INSERT INTO gems_code_counters AS c (kind, year, last_value)
  VALUES (p_kind, p_year, 1)
  ON CONFLICT (kind, year) DO UPDATE SET last_value = c.last_value + 1
  RETURNING last_value INTO next_value;
  RETURN gems_format_code(p_kind, p_year, next_value);
END;
$$;

-- Record that a code was used elsewhere (an event imported from GEMS keeps
-- its GEMS code), so the counter never hands it out again.
CREATE OR REPLACE FUNCTION gems_note_code_used(p_kind TEXT, p_year INTEGER, p_value INTEGER)
RETURNS VOID
LANGUAGE sql
SET search_path = public
AS $$
  INSERT INTO gems_code_counters AS c (kind, year, last_value)
  VALUES (p_kind, p_year, p_value)
  ON CONFLICT (kind, year) DO UPDATE SET last_value = GREATEST(c.last_value, EXCLUDED.last_value);
$$;

-- ─── Training events ─────────────────────────────────────────

-- The business record behind ILT sessions: customer, schedule, people,
-- logistics and status. Money fields are added in Phase 3.
CREATE TABLE gems_training_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gems_id INTEGER UNIQUE,
  -- Assigned from the counter on insert when not given; the year is the
  -- start date's, as in GEMS, and the code does not change afterwards.
  event_code TEXT NOT NULL UNIQUE CHECK (event_code ~ '^[0-9]{4}-[0-9]{3,}$'),
  status_code TEXT NOT NULL DEFAULT 'tentative' REFERENCES gems_event_statuses(code),
  event_type TEXT NOT NULL DEFAULT 'course'
    CHECK (event_type IN ('course', 'meeting', 'curriculum_update', 'other')),
  course_id UUID REFERENCES courses(id) ON DELETE SET NULL,
  -- GEMS course product code; matches courses.metadata.gems_course_code.
  course_product_code TEXT,
  customer_id UUID REFERENCES gems_customers(id) ON DELETE RESTRICT,
  customer_division_id UUID REFERENCES gems_customer_divisions(id) ON DELETE SET NULL,
  division_id UUID REFERENCES gems_divisions(id) ON DELETE SET NULL,
  training_location_id UUID REFERENCES gems_locations(id) ON DELETE SET NULL,
  training_contact_id UUID REFERENCES gems_contacts(id) ON DELETE SET NULL,
  shipping_location_id UUID REFERENCES gems_locations(id) ON DELETE SET NULL,
  shipping_contact_id UUID REFERENCES gems_contacts(id) ON DELETE SET NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  start_time TIME,
  end_time TIME,
  time_zone TEXT,
  length_days NUMERIC(6, 2) CHECK (length_days > 0),
  expected_students INTEGER CHECK (expected_students >= 0),
  instructor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  -- GEMS instructor id, kept when the instructor has no LMS account yet.
  gems_instructor_id INTEGER,
  instructor_status TEXT CHECK (instructor_status IN ('available', 'not_available')),
  program_manager_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  logistics_manager_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  ordered_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  order_date DATE,
  material_delivery_date DATE,
  scheduled_delivery_date DATE,
  print_order_no TEXT,
  deliver_materials_by_email BOOLEAN NOT NULL DEFAULT false,
  deliver_materials_by_print BOOLEAN NOT NULL DEFAULT false,
  course_notes TEXT,
  management_notes TEXT,
  -- A locked event cannot be changed until it is unlocked (GEMS had the
  -- flag but its API never checked it).
  locked BOOLEAN NOT NULL DEFAULT false,
  archived BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);

CREATE INDEX idx_gems_training_events_start ON gems_training_events(start_date);
CREATE INDEX idx_gems_training_events_customer ON gems_training_events(customer_id);
CREATE INDEX idx_gems_training_events_status ON gems_training_events(status_code);
CREATE INDEX idx_gems_training_events_instructor ON gems_training_events(instructor_user_id);

-- Delivery days: the LMS ILT sessions that make up an event.
CREATE TABLE gems_event_sessions (
  event_id UUID NOT NULL REFERENCES gems_training_events(id) ON DELETE CASCADE,
  ilt_session_id UUID NOT NULL UNIQUE REFERENCES ilt_sessions(id) ON DELETE CASCADE,
  PRIMARY KEY (event_id, ilt_session_id)
);

-- Every status an event has had: who changed it, when and why. Append-only.
CREATE TABLE gems_event_status_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id UUID NOT NULL REFERENCES gems_training_events(id) ON DELETE CASCADE,
  from_status TEXT REFERENCES gems_event_statuses(code),
  to_status TEXT NOT NULL REFERENCES gems_event_statuses(code),
  changed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reason TEXT
);

CREATE INDEX idx_gems_event_status_history_event ON gems_event_status_history(event_id, changed_at);

CREATE OR REPLACE FUNCTION gems_event_status_history_append_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- ON DELETE SET NULL of changed_by is the one update allowed.
  IF NEW.event_id IS DISTINCT FROM OLD.event_id
     OR NEW.from_status IS DISTINCT FROM OLD.from_status
     OR NEW.to_status IS DISTINCT FROM OLD.to_status
     OR NEW.changed_at IS DISTINCT FROM OLD.changed_at
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.changed_by IS NOT NULL THEN
    RAISE EXCEPTION 'gems_event_status_history is append-only';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_gems_event_status_history_append_only
  BEFORE UPDATE ON gems_event_status_history
  FOR EACH ROW EXECUTE FUNCTION gems_event_status_history_append_only();

-- On insert: assign the event code if none was given, or note a given
-- code on the counter; then record the starting status.
CREATE OR REPLACE FUNCTION gems_training_events_before_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.event_code IS NULL THEN
    NEW.event_code := gems_next_code('event', EXTRACT(YEAR FROM NEW.start_date)::INTEGER);
  ELSIF NEW.event_code ~ '^[0-9]{4}-[0-9]{3,}$' THEN
    PERFORM gems_note_code_used('event', split_part(NEW.event_code, '-', 1)::INTEGER,
                                split_part(NEW.event_code, '-', 2)::INTEGER);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_gems_training_events_before_insert
  BEFORE INSERT ON gems_training_events
  FOR EACH ROW EXECUTE FUNCTION gems_training_events_before_insert();

CREATE OR REPLACE FUNCTION gems_training_events_after_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  INSERT INTO gems_event_status_history (event_id, from_status, to_status, changed_by, reason)
  VALUES (NEW.id, NULL, NEW.status_code, NEW.created_by, 'Event created');
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_gems_training_events_after_insert
  AFTER INSERT ON gems_training_events
  FOR EACH ROW EXECUTE FUNCTION gems_training_events_after_insert();

-- On update: the code never changes; status changes only through
-- gems_set_event_status (so each one is recorded); a locked event can only
-- be unlocked, as an update of its own.
CREATE OR REPLACE FUNCTION gems_training_events_before_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  -- Columns other tables' ON DELETE SET NULL may clear. Clearing one is
  -- allowed on a locked event, or deleting that user, location or contact
  -- would fail.
  nullable_refs CONSTANT TEXT[] := ARRAY[
    'course_id', 'customer_division_id', 'division_id', 'training_location_id',
    'training_contact_id', 'shipping_location_id', 'shipping_contact_id',
    'instructor_user_id', 'program_manager_user_id', 'logistics_manager_user_id',
    'ordered_by_user_id', 'created_by', 'updated_by'];
  bookkeeping CONSTANT TEXT[] := ARRAY['updated_at', 'updated_by'];
BEGIN
  IF NEW.event_code IS DISTINCT FROM OLD.event_code THEN
    RAISE EXCEPTION 'An event code cannot be changed';
  END IF;
  IF NEW.status_code IS DISTINCT FROM OLD.status_code
     AND current_setting('gems.status_change', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Change an event status with gems_set_event_status';
  END IF;

  IF OLD.locked THEN
    IF NEW.locked THEN
      IF EXISTS (
        SELECT 1
        FROM jsonb_each(to_jsonb(NEW)) AS n
        JOIN jsonb_each(to_jsonb(OLD)) AS o USING (key)
        WHERE n.value IS DISTINCT FROM o.value
          AND n.key <> 'updated_at'
          AND NOT (n.key = ANY (nullable_refs) AND n.value = 'null'::JSONB)
      ) THEN
        RAISE EXCEPTION 'Event % is locked', OLD.event_code;
      END IF;
    ELSIF (to_jsonb(NEW) - 'locked' - bookkeeping) IS DISTINCT FROM (to_jsonb(OLD) - 'locked' - bookkeeping) THEN
      RAISE EXCEPTION 'Unlock event % on its own, then edit it', OLD.event_code;
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_gems_training_events_before_update
  BEFORE UPDATE ON gems_training_events
  FOR EACH ROW EXECUTE FUNCTION gems_training_events_before_update();

-- Change an event's status and record it. Returns false when the event is
-- already in that status (nothing is recorded).
CREATE OR REPLACE FUNCTION gems_set_event_status(
  p_event_id UUID,
  p_status_code TEXT,
  p_user_id UUID,
  p_reason TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  current_status TEXT;
BEGIN
  SELECT status_code INTO current_status FROM gems_training_events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF current_status = p_status_code THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM gems_event_statuses WHERE code = p_status_code AND is_active) THEN
    RAISE EXCEPTION 'Unknown or inactive status: %', p_status_code USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM set_config('gems.status_change', 'on', true);
  UPDATE gems_training_events SET status_code = p_status_code, updated_by = p_user_id WHERE id = p_event_id;
  PERFORM set_config('gems.status_change', 'off', true);

  INSERT INTO gems_event_status_history (event_id, from_status, to_status, changed_by, reason)
  VALUES (p_event_id, current_status, p_status_code, p_user_id, p_reason);
  RETURN true;
END;
$$;

-- ─── updated_at ──────────────────────────────────────────────

CREATE TRIGGER gems_divisions_updated_at BEFORE UPDATE ON gems_divisions
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER gems_customers_updated_at BEFORE UPDATE ON gems_customers
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER gems_customer_divisions_updated_at BEFORE UPDATE ON gems_customer_divisions
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER gems_locations_updated_at BEFORE UPDATE ON gems_locations
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER gems_contacts_updated_at BEFORE UPDATE ON gems_contacts
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ─── Access: service role only ───────────────────────────────

ALTER TABLE gems_access_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE gems_event_statuses ENABLE ROW LEVEL SECURITY;
ALTER TABLE gems_divisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE gems_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE gems_customer_divisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE gems_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE gems_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE gems_code_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE gems_training_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE gems_event_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE gems_event_status_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
  gems_access_grants, gems_event_statuses, gems_divisions, gems_customers,
  gems_customer_divisions, gems_locations, gems_contacts, gems_code_counters,
  gems_training_events, gems_event_sessions, gems_event_status_history
FROM anon, authenticated;

REVOKE ALL ON FUNCTION gems_next_code(TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION gems_note_code_used(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION gems_set_event_status(UUID, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION gems_next_code(TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION gems_note_code_used(TEXT, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION gems_set_event_status(UUID, TEXT, UUID, TEXT) TO service_role;
