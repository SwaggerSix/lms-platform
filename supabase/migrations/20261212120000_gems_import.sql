-- ============================================================
-- GEMS import (Phase 2c of bringing GEMS into the LMS)
-- ============================================================
-- Copies the read-only GEMS mirror (gems_mirror_records) into the LMS's
-- own GEMS tables: divisions, customers, customer divisions, locations,
-- contacts and training events. No money: fees, expenses, invoices and
-- POs stay in the mirror until Phase 3.
--
-- The import can be run again and again while both systems are in use.
-- It creates what is missing and follows later changes made in GEMS, but
-- it never overwrites a change made in the LMS. To tell the two apart it
-- keeps, per imported record, the values it last took from GEMS
-- (gems_import_snapshots): a field is updated only when GEMS has changed
-- it and the LMS still holds the value that was imported.
--
-- Access: service role only, like the other GEMS tables.
-- ============================================================

-- One row per import run: what was created, updated and left alone.
CREATE TABLE gems_import_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  started_by UUID REFERENCES users(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'completed', 'partial', 'failed')),
  -- Per record type: { in_gems, created, updated, unchanged, kept_lms, skipped, gone }
  stats JSONB NOT NULL DEFAULT '{}',
  -- What could not be imported and why. Ids and codes only, no names.
  issues JSONB NOT NULL DEFAULT '[]'
);

CREATE INDEX idx_gems_import_runs_started ON gems_import_runs(started_at DESC);

-- The values last taken from GEMS for each imported record, by column.
-- A column missing from the snapshot has never been taken from GEMS (the
-- LMS held a different value when the import first saw it).
CREATE TABLE gems_import_snapshots (
  target TEXT NOT NULL
    CHECK (target IN ('division', 'customer', 'customer_division', 'location', 'contact', 'event')),
  -- The record's id in its own table. No foreign key because it points at
  -- one of six tables; a snapshot whose record is gone is harmless.
  record_id UUID NOT NULL,
  snapshot JSONB NOT NULL,
  first_imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (target, record_id)
);

-- An instructor GEMS knows who has no LMS account yet: the event keeps
-- their GEMS id (gems_instructor_id, from Phase 2a) and now their name, so
-- the event still shows who is teaching it.
ALTER TABLE gems_training_events ADD COLUMN gems_instructor_name TEXT;

ALTER TABLE gems_import_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE gems_import_snapshots ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON gems_import_runs, gems_import_snapshots FROM anon, authenticated;
