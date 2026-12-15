-- ============================================================
-- Mentorship programs, program members, and paused/ended matches
-- ============================================================
-- Until now every mentor, mentee and match on the platform sat in one
-- pool: the admin mentorship screen showed all of them, and nothing tied
-- a match to the client program it was run for. A sponsor who needs to
-- watch their own program (and only theirs) had no way in.
--
-- This migration:
--   1. Adds mentorship_programs: a named program with its sponsor, dates,
--      the inactivity threshold used to flag pairs, and a switch for AI
--      matching (off unless the sponsor has agreed to it, because the AI
--      step sends mentee goals and mentor bios to an outside service).
--   2. Adds mentorship_program_members: who takes part as mentor or
--      mentee, and who may watch the program read-only (viewer).
--   3. Ties a match to its program (mentorship_requests.program_id).
--   4. Adds two match statuses, 'inactive' (paused, still a pair) and
--      'terminated' (ended early), with who changed the status, when and
--      why.
-- ============================================================

-- ─── 1. Programs ─────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS mentorship_programs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The client organization the program belongs to. A client's own admins
  -- manage only their tenant's programs; null means a platform-wide program
  -- that only unscoped staff manage.
  tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  -- The client or agency the program is run for, as shown on reports.
  sponsor TEXT,
  description TEXT,
  start_date DATE,
  end_date DATE,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'active', 'closed')),
  -- A pair with no completed session for this many days, and none booked,
  -- is flagged as not meeting.
  inactivity_days INT NOT NULL DEFAULT 21 CHECK (inactivity_days > 0),
  ai_matching_enabled BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (start_date IS NULL OR end_date IS NULL OR end_date >= start_date)
);

DROP TRIGGER IF EXISTS trg_mentorship_programs_updated_at ON mentorship_programs;
CREATE TRIGGER trg_mentorship_programs_updated_at
  BEFORE UPDATE ON mentorship_programs
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ─── 2. Members ──────────────────────────────────────────────

-- One row per person per part they play. A person can be both a mentor
-- and a mentee in the same program, so the role is part of the key.
CREATE TABLE IF NOT EXISTS mentorship_program_members (
  program_id UUID NOT NULL REFERENCES mentorship_programs(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('mentor', 'mentee', 'viewer')),
  added_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (program_id, user_id, role)
);

CREATE INDEX IF NOT EXISTS idx_mentorship_program_members_user
  ON mentorship_program_members(user_id);
CREATE INDEX IF NOT EXISTS idx_mentorship_program_members_added_by
  ON mentorship_program_members(added_by);
CREATE INDEX IF NOT EXISTS idx_mentorship_programs_created_by
  ON mentorship_programs(created_by);
CREATE INDEX IF NOT EXISTS idx_mentorship_programs_tenant
  ON mentorship_programs(tenant_id);

-- ─── 3. A match belongs to a program ─────────────────────────

ALTER TABLE mentorship_requests
  ADD COLUMN IF NOT EXISTS program_id UUID REFERENCES mentorship_programs(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_mentorship_requests_program
  ON mentorship_requests(program_id);

-- ─── 4. Paused and ended-early matches ───────────────────────

ALTER TABLE mentorship_requests
  DROP CONSTRAINT IF EXISTS mentorship_requests_status_check;
ALTER TABLE mentorship_requests
  ADD CONSTRAINT mentorship_requests_status_check
  CHECK (status IN ('pending', 'matched', 'active', 'inactive', 'terminated', 'completed', 'cancelled'));

ALTER TABLE mentorship_requests
  ADD COLUMN IF NOT EXISTS status_reason TEXT,
  ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS status_changed_by UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_mentorship_requests_status_changed_by
  ON mentorship_requests(status_changed_by);

-- ─── 5. Row-level security ───────────────────────────────────

-- The app reads and writes these through the service role, after its own
-- checks (lib/mentorship/program-access), which also keep a client's admin
-- to their own tenant's programs. The policies below are the floor for any
-- direct client access: admins manage, members read the programs they
-- belong to and their own membership rows. A viewer gets no direct
-- read of matches or sessions here; those reach them only through the
-- program report, which the server builds.
ALTER TABLE mentorship_programs ENABLE ROW LEVEL SECURITY;
ALTER TABLE mentorship_program_members ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage mentorship programs" ON mentorship_programs;
CREATE POLICY "Admins manage mentorship programs" ON mentorship_programs
  FOR ALL TO public
  USING (EXISTS ( SELECT 1
    FROM users
    WHERE (users.auth_id = (select auth.uid()))
      AND (users.role = ANY (ARRAY['admin'::text, 'super_admin'::text]))))
  WITH CHECK (EXISTS ( SELECT 1
    FROM users
    WHERE (users.auth_id = (select auth.uid()))
      AND (users.role = ANY (ARRAY['admin'::text, 'super_admin'::text]))));

DROP POLICY IF EXISTS "Members read their mentorship programs" ON mentorship_programs;
CREATE POLICY "Members read their mentorship programs" ON mentorship_programs
  FOR SELECT TO public
  USING (EXISTS ( SELECT 1
    FROM mentorship_program_members m
    JOIN users u ON u.id = m.user_id
    WHERE m.program_id = mentorship_programs.id
      AND u.auth_id = (select auth.uid())));

DROP POLICY IF EXISTS "Admins manage mentorship program members" ON mentorship_program_members;
CREATE POLICY "Admins manage mentorship program members" ON mentorship_program_members
  FOR ALL TO public
  USING (EXISTS ( SELECT 1
    FROM users
    WHERE (users.auth_id = (select auth.uid()))
      AND (users.role = ANY (ARRAY['admin'::text, 'super_admin'::text]))))
  WITH CHECK (EXISTS ( SELECT 1
    FROM users
    WHERE (users.auth_id = (select auth.uid()))
      AND (users.role = ANY (ARRAY['admin'::text, 'super_admin'::text]))));

DROP POLICY IF EXISTS "Members read their own program membership" ON mentorship_program_members;
CREATE POLICY "Members read their own program membership" ON mentorship_program_members
  FOR SELECT TO public
  USING (EXISTS ( SELECT 1
    FROM users u
    WHERE u.id = mentorship_program_members.user_id
      AND u.auth_id = (select auth.uid())));
