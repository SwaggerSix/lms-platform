-- Admin → Certifications → Enroll: remember who is waiting on a prerequisite.
--
-- Enroll puts a learner on every course a certification needs. A course whose
-- prerequisite they haven't met is held back (as when one course is
-- assigned). Until now the admin had to come back and press Enroll again once
-- the learner had finished the earlier course.
--
--   certification_enrollment_requests  -- one open row per learner per
--                                         certification with a course still
--                                         held back. When the learner
--                                         finishes a course, the held-back
--                                         ones they now qualify for are
--                                         enrolled and they are emailed
--                                         (src/lib/certifications/unlock.ts).
--                                         fulfilled_at is set once nothing is
--                                         held back any more.
--
-- RLS: enabled with no policies; the app reads and writes through the
-- service role after its own checks, as for the other certification tables.

CREATE TABLE IF NOT EXISTS public.certification_enrollment_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  certification_id UUID NOT NULL REFERENCES public.certifications(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  assigned_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  due_date TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  fulfilled_at TIMESTAMPTZ,
  CONSTRAINT certification_enrollment_requests_one_per_learner
    UNIQUE (certification_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_cert_enrollment_requests_open
  ON public.certification_enrollment_requests (user_id)
  WHERE fulfilled_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_cert_enrollment_requests_assigned_by
  ON public.certification_enrollment_requests (assigned_by);

ALTER TABLE public.certification_enrollment_requests ENABLE ROW LEVEL SECURITY;
