-- ============================================================
-- GEMS mirror (Phase 1 of bringing GEMS into the LMS)
-- ============================================================
-- A read-only copy of what the GEMS API returns: every training event,
-- with all its fields (expense grid, invoice fields, scores), and the
-- reference lists GEMS exposes (customers, instructors, POs, ...).
--
-- Why a raw mirror rather than finished tables: the LMS's own event,
-- customer and PO tables (Phase 2) depend on finance decisions that are
-- still open, and the live GEMS schema may differ from the source we
-- reviewed. Keeping GEMS's records as GEMS sends them lets Phase 2 build
-- from them, and lets the parallel run compare LMS figures with what GEMS
-- stored on any date.
--
-- Nothing is mirrored until an administrator sets
-- external_integrations.config.mirror_enabled = true on the GEMS
-- integration. These tables hold customer and billing data, so they are
-- readable only through the service role (server code that checks the
-- caller first): row-level security is on with no policies.
-- ============================================================

-- One row per mirror run: what was read, what changed, what failed.
CREATE TABLE gems_mirror_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_id UUID NOT NULL REFERENCES external_integrations(id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'completed', 'partial', 'failed')),
  -- Per entity: { fetched, created, changed, unchanged, missing, unavailable, ... }
  stats JSONB NOT NULL DEFAULT '{}',
  errors JSONB NOT NULL DEFAULT '[]',
  -- Highest GEMS event id the history sweep read in this run (the next run
  -- carries on after it; GEMS's search lists upcoming events only, so past
  -- events are read one by one).
  sweep_cursor INTEGER
);

CREATE INDEX idx_gems_mirror_runs_integration ON gems_mirror_runs(integration_id, started_at DESC);

-- The latest copy of each GEMS record.
CREATE TABLE gems_mirror_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_id UUID NOT NULL REFERENCES external_integrations(id) ON DELETE CASCADE,
  -- GEMS entity name, e.g. 'TrainingEvent', 'Customer', 'CustomersPo'.
  entity TEXT NOT NULL,
  -- GEMS primary key, as text (GEMS keys are integers today).
  gems_id TEXT NOT NULL,
  -- The record's own fields as GEMS returned them; nested objects removed
  -- (each is mirrored as its own entity).
  payload JSONB NOT NULL,
  -- SHA-256 of the payload in canonical form: a new version is kept only
  -- when this changes.
  payload_hash TEXT NOT NULL,
  -- Training events only: start date, to find recent events to re-read.
  event_date DATE,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Set when GEMS stops returning the record (404, or absent from a full
  -- list); cleared if it comes back. Records are never deleted here.
  missing_since TIMESTAMPTZ,
  UNIQUE (integration_id, entity, gems_id)
);

CREATE INDEX idx_gems_mirror_records_entity ON gems_mirror_records(integration_id, entity);
CREATE INDEX idx_gems_mirror_records_event_date
  ON gems_mirror_records(integration_id, event_date)
  WHERE entity = 'TrainingEvent';

-- Every distinct version of every record, oldest first. Append-only.
CREATE TABLE gems_mirror_versions (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  record_id UUID NOT NULL REFERENCES gems_mirror_records(id) ON DELETE CASCADE,
  run_id UUID REFERENCES gems_mirror_runs(id) ON DELETE SET NULL,
  payload JSONB NOT NULL,
  payload_hash TEXT NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_gems_mirror_versions_record ON gems_mirror_versions(record_id, captured_at);

-- Versions are history: refuse edits. (Deletes still cascade when a whole
-- integration is removed; ON DELETE SET NULL of run_id is the one update
-- allowed, so removing an old run does not fail.)
CREATE OR REPLACE FUNCTION gems_mirror_versions_append_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.record_id IS DISTINCT FROM OLD.record_id
     OR NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW.payload_hash IS DISTINCT FROM OLD.payload_hash
     OR NEW.captured_at IS DISTINCT FROM OLD.captured_at
     OR NEW.run_id IS NOT NULL THEN
    RAISE EXCEPTION 'gems_mirror_versions is append-only';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_gems_mirror_versions_append_only
  BEFORE UPDATE ON gems_mirror_versions
  FOR EACH ROW EXECUTE FUNCTION gems_mirror_versions_append_only();

-- Service role only: RLS on, no policies, no grants to signed-in users.
ALTER TABLE gems_mirror_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE gems_mirror_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE gems_mirror_versions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON gems_mirror_runs, gems_mirror_records, gems_mirror_versions FROM anon, authenticated;

-- Write a batch of new or changed records and their versions in one
-- statement, so a record never changes without its version being kept.
-- p_records: [{ entity, gems_id, payload, payload_hash, event_date }].
-- A row whose hash already matches is left alone (no version), which makes
-- a retried or overlapping batch harmless. Returns the versions written.
CREATE OR REPLACE FUNCTION gems_mirror_upsert(p_integration_id UUID, p_run_id UUID, p_records JSONB)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  written INTEGER;
BEGIN
  WITH input AS (
    SELECT r->>'entity' AS entity,
           r->>'gems_id' AS gems_id,
           r->'payload' AS payload,
           r->>'payload_hash' AS payload_hash,
           NULLIF(r->>'event_date', '')::DATE AS event_date
    FROM jsonb_array_elements(p_records) AS r
  ), changed AS (
    INSERT INTO gems_mirror_records AS m
      (integration_id, entity, gems_id, payload, payload_hash, event_date)
    SELECT p_integration_id, entity, gems_id, payload, payload_hash, event_date FROM input
    ON CONFLICT (integration_id, entity, gems_id) DO UPDATE
      SET payload = EXCLUDED.payload,
          payload_hash = EXCLUDED.payload_hash,
          event_date = EXCLUDED.event_date,
          last_seen_at = now(),
          last_changed_at = now(),
          missing_since = NULL
      WHERE m.payload_hash IS DISTINCT FROM EXCLUDED.payload_hash
    RETURNING m.id, m.payload, m.payload_hash
  ), versions AS (
    INSERT INTO gems_mirror_versions (record_id, run_id, payload, payload_hash)
    SELECT id, p_run_id, payload, payload_hash FROM changed
    RETURNING 1
  )
  SELECT count(*) INTO written FROM versions;
  RETURN written;
END;
$$;

REVOKE ALL ON FUNCTION gems_mirror_upsert(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION gems_mirror_upsert(UUID, UUID, JSONB) TO service_role;
