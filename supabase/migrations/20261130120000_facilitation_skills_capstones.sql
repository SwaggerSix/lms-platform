-- Facilitation Skills (FAC-100): the capstones for both versions of the course.
--
-- After passing the course's final exam the learner hands in four pieces on
-- /learn/capstone/<certification id>: the session plan (Word), the session
-- recording (MP4 or MOV up to 5 GB, or a link), the self-review (Word) and the
-- consent record (PDF, Word or a photo). Config: src/lib/certifications/
-- capstone.ts, keys 'facilitation-skills-gc' and 'facilitation-skills-ggs'.
--
-- - The certification ids are fixed because each SCORM package links to its
--   hand-in page (FAC-100 scorm/capstone-urls.json).
-- - award_requires_course_ids points at the courses created when the two
--   packages were imported (Admin -> Courses -> Import SCORM).
-- - One new kind of hand-in, document_3 (the consent record).
-- - The credential is "Certified in Facilitation Skills" in both versions
--   (D-01); the certificate names the issuing firm.

ALTER TABLE public.certification_submissions
  DROP CONSTRAINT IF EXISTS certification_submissions_kind_check;
ALTER TABLE public.certification_submissions
  ADD CONSTRAINT certification_submissions_kind_check
  CHECK (kind IN ('memo', 'dig', 'signal', 'briefing', 'practical',
                  'presentation', 'document_1', 'document_2', 'document_3'));

INSERT INTO public.certifications
  (id, name, description, course_id, award_requires_course_ids, capstone_key, status, validity_months)
SELECT v.id, 'Certified in Facilitation Skills', v.description, NULL, ARRAY[v.course_id], v.capstone_key, 'active', NULL
FROM (VALUES
  ('506c8c5c-16a6-4a63-9cbb-fda82e40ad05'::uuid,
   '186a0486-247f-4fdf-8eb5-45786e37c283'::uuid,
   'Awarded by gothamCulture when the learner has passed the Facilitation Skills final exam and the assessor has passed their session plan, recording, self-review and consent record.',
   'facilitation-skills-gc'),
  ('e36b3c2a-7f52-4910-9973-6e74d944120a'::uuid,
   'c88b1ce0-31c0-4f86-8eb9-44640a4b5170'::uuid,
   'Awarded by Gotham Government Services when the learner has passed the Facilitation Skills final exam and the assessor has passed their session plan, recording, self-review and consent record.',
   'facilitation-skills-ggs')
) AS v(id, course_id, description, capstone_key)
WHERE EXISTS (SELECT 1 FROM public.courses c WHERE c.id = v.course_id)
  AND NOT EXISTS (SELECT 1 FROM public.certifications x WHERE x.id = v.id OR x.capstone_key = v.capstone_key);
