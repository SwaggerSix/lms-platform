-- GEMS import: the non-money fields GEMS holds that the LMS had no column
-- for, and a mark on import runs started by the hourly schedule.
--
-- The record columns are plain optional text, filled by the import from the mirror and
-- editable on the Customers and Locations screens afterwards:
--   * a customer's email, country and sponsor;
--   * a training location's time zone (GEMS writes its own short forms,
--     such as "ET", so this is free text like the event's time_zone) and
--     its mailing address, where that differs from the street address.
--
-- No backfill is needed: the next import fills them, because the import
-- treats an empty LMS field it has never set as safe to fill from GEMS.

ALTER TABLE gems_customers
  ADD COLUMN email TEXT,
  ADD COLUMN country TEXT,
  ADD COLUMN sponsor TEXT;

ALTER TABLE gems_locations
  ADD COLUMN time_zone TEXT,
  ADD COLUMN mailing_address_line1 TEXT,
  ADD COLUMN mailing_address_line2 TEXT,
  ADD COLUMN mailing_city TEXT,
  ADD COLUMN mailing_state TEXT,
  ADD COLUMN mailing_postal_code TEXT;

-- True for a run started by the hourly schedule rather than by a person.
-- (started_by cannot tell: it is also empty once the person's account is deleted.)
ALTER TABLE gems_import_runs
  ADD COLUMN scheduled BOOLEAN NOT NULL DEFAULT false;
