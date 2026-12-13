# Mosaic certification player

The player inside the five Mosaic certification SCORM packages (MOS-100,
MOS-210, MOS-220, MOS-230, MOS-240). All five use these same `player.js` and
`player.css`; each package's own content is in its `course-data.js` (not kept
here). The packages were built outside this repo, so this folder is the only
copy of the player's source.

- `player.js`, `player.css`, `index.html` — what the live packages serve.
- `original/` — the player as first uploaded (9 Nov 2026), for rollback.
- `activities/<COURSE>.json` — each course's practice activities (source), and
  `<COURSE>.times.json` — where in which video each one pauses.
- `tools/` — `validate.py` (checks an activities file) and
  `build-activities.js` (turns one into the package's `activities.js`).
- `index.html` is MOS-100's; the other four differ only in their title. All
  five load `course-data.js`, then `activities.js`, then `player.js`.

## Change log

**13 Dec 2026 — no wait or refresher after a second failed exam.** The five
courses told learners that a second failed final exam meant a 14-day wait
(7 in MOS-210) and a refresher or remediation task before one more attempt.
The LMS never enforced or tracked either, and the operator opens extra
attempts on judgement (Award screen, "Out of exam attempts"). Each course's
`course-data.js` now says the assessor is told, will be in touch about next
steps and can open another attempt: `exam.retake` in all five, `examIntro` in
MOS-100/210/220/230, `practical` in MOS-240. MOS-100's M10 narration and
captions still say "a fourteen-day wait and a short refresher" (not
re-recorded), so M10 has a `note` above the video saying that no longer
applies. The edits were made on the decoded text and re-encoded with each
file's own key; nothing else in the data changed.

**13 Dec 2026 — extra exam attempts opened from the LMS.** After both final
exam attempts are used, the course says an instructor will open a final
attempt. The Award screen can now do that ("Open another attempt",
`src/lib/certifications/exam-fail.ts` `reopenExam`): it takes 1 off the
attempts counted (`S.e.n`) and adds 1 to a new `S.e.a`, extra attempts opened.
The limit check is unchanged, so this works with the player as it was; the
player now adds `S.e.a` to the numbers it shows ("Start attempt 3 of 3").

**10 Dec 2026 — MOS-100 videos carry the new narration.** The five segments
re-recorded on 9 Dec (M2-09, M5-11, M5-17, M5-26, M9-21) and the changed
screens (also M2-15, M5-06, M5-24, M8-45) were spliced into `M2`, `M5`, `M9`
and `M8-part2` with surveycraft `splice_segments.py`; the rest of each video
is the earlier one, re-encoded. Captions were rebuilt with them. M9 is 2.7 s
longer, so the pauses after that segment (M9-23, M9-27) moved in
`MOS-100.times.json` and `activities.js`; M5 is 20.6 s longer and has no
pauses. `dur` in `course-data.js` was updated for the four videos.

**9 Dec 2026 — Leadership Mosaic small-group comments (MOS-100).** The
product rule changed (privacy notice 2.3): comments from 360 rater groups
under 3 are never quoted, and a folded pool of 3 or more consenting raters
can get one "Small groups, combined" AI summary. In MOS-100's `course-data.js`,
KC-M5-02 (option A and its feedback) and KC-M8-11 (option A) now say "never
quoted" instead of "withheld". Job aids M2-15, M5-24 and M8-45 were made again
from the updated screens (surveycraft `handout.js`) and swapped into
`mos100-job-aids.pdf` (pages 4, 7 and 13). The Jordan Reyes items and exhibits
are unchanged: that pool is 2, so those comments are still left out. The new
takes are logged in surveycraft `docs/training/production/narration/`.

**15 Nov 2026 — activities open in the video's place.** When the video pauses
for an activity, the video is hidden and the activity takes its space
(growing taller when it needs to); "Continue the video" brings the video back
in the same spot. Below 640px wide (phones) the activity still opens under the
video, with the cover over the paused video. A "Full screen" button under the
video puts the whole video area in full screen, so activities open there too;
the video's own full-screen button is turned off where the browser allows it,
and a dragged card is drawn inside the full-screen area.

**14 Nov 2026 — drags always land.** With a Mac trackpad in Chrome, a card's
drag sometimes never received its end (pointerup): the lifted copy stayed
stuck over the boxes, the card stayed greyed out in the tray, and "Check my
answer" said cards were left. A drag is now tracked on the window and also
ends on a move with no button held, on lost pointer capture, or on the next
press anywhere (which also clears any copy left behind). Same fallback for
the drag-to-reorder lists.

**14 Nov 2026 — activities can't be skipped by accident.** Two more ways a
learner lost an activity: (1) the narration says "make your choice on screen"
a few seconds before the pause, so learners clicked the frame, which paused
the video before the activity opened; (2) in full screen the activity (under
the video) can't be seen, and pressing play closed it. Now pausing within 25 s
before an activity opens it at once; while an activity is open, any play
other than "Continue the video" is paused again and the learner is taken to
the activity; full screen is left (including Safari's video full screen).

**14 Nov 2026 — the paused video no longer swallows the activity.** When the
video paused for a practice activity, its frame still showed that activity
(e.g. M1 "Build the diamond": tiles and boxes), while the real one sat below
the video, often out of view. Learners clicked the tiles on the video, which
restarted it and closed the activity. Now a cover sits over the paused video
("Paused for a practice activity · The activity is just below the video. Click
here to go to it ↓"); clicking it scrolls to the activity. Only "Continue the
video ▶" resumes. Applies to every activity in all five courses.

**13 Nov 2026 — job aids and Word templates.** Every job aid shown in the
videos (39 across the five courses) is now a one-page PDF in
`media/job-aids/<screen id>-<name>.pdf`, plus one PDF of all of a course's job
aids (`media/<course>-job-aids.pdf`). A module lists its own in `m.downloads`;
the player shows them in a "Job aid for this module" box above the video. The
PDFs are made from the same screen sources as the videos
(surveycraft `docs/training/production/screen-engine`,
`node handout.js <yaml> --only <ids> --out <dir>`): portrait Letter pages
without the video's top bar and footer, each laid out at the size that fills
one page, so they say exactly what the video screen says. Word templates for every hand-in document:
MOS-100 Task 1 memo, MOS-210 practical, MOS-220 design rationale, MOS-240
Task 3 memo (`tools/templates/make_practical_templates.py`) and MOS-230 Parts A
and B (`tools/templates/make_culture_dig_template.py`).

**13 Nov 2026 — downloads up front.** A course may list files the learner
needs (`C.downloads: [{href, label, detail}]`, heading `C.downloadsHeading`).
The player shows them as big buttons in a green "Your capstone files" panel at
the top of the hand-in page and on the home page. In the practical itself each
case-file link is now a button, repeated on every task screen. MOS-230 also
gets a Word template for Parts A and B (`media/culture-dig-template.docx`).
`player.css` is now uploaded by the "Upload Mosaic course files" button too
(before, only `player.js` was).

**11 Nov 2026 — one capstone for the bundle.** MOS-100, MOS-230 and MOS-240
now lead to one certification, Mosaic Practitioner Certified, through one
capstone handed in on the LMS (`/learn/capstone/<id>`) once all three
courses are finished. The player takes its hand-in wording from the course
data when `C.handIn` is set (nav label, the practical page's heading and
notice, the home-page line, the final module's "Next steps"), and shows a
module's `note` (HTML) above its video, used on M10, CD-M6 and MS-M6 to say
what has changed since the narration was recorded. Without them (MOS-210,
MOS-220) it reads exactly as before. The three courses' `course-data.js`
were edited to match: the "How you'll be certified" and "What happens next"
screens, the hand-in lines, and MOS-230's exam intro.

**10 Nov 2026 — moving between modules.** Learners had to find the "Modules"
menu (collapsed whenever the course window is under 860px wide, which it
usually is inside the LMS) to get to the next module. Now:

- every module ends with a card: "To finish M0" listing what's left, which
  turns into "✓ M0 complete — Continue to M1: … →" once it's done (it scrolls
  into view and is announced to screen readers);
- a bar at the top of each module: "← M0 · M1 of M10 · M2 →" (Next is
  disabled while the next module is still locked);
- "Continue" goes to the next module in order, or, if that one is locked,
  to the first module still to do (`nextKey()`).

No change to content, scoring, completion rules or saved state.

**10 Nov 2026 — practice activities.** The course designs (in the surveycraft
repo, `docs/training/<course>/modules/*.md`) specify hands-on screens —
warm-ups, scenarios, sorting tasks, quick checks, practice cases — but the
build turned them into frames of the narrated video, so learners couldn't
answer them or see feedback. Now each one is real:

- the video pauses at the end of that screen's narration and the activity
  appears under it ("Continue the video ▶" resumes);
- each module lists its activities after the video, to redo any time;
- questions reuse the player's question types (`mcq`, `multi`, `order`,
  `match`) with instant feedback; written tasks (`open`) give a model answer.
  `order` may list other accepted orders in `alt`; any question may set its own
  verdict lines `vr` / `vw` (default "✓ That's the best answer." / "Not the best answer.")
  and one closing `tk` shown under whichever option's feedback, labelled `tkl` (default "Takeaway"); a `match` answer may be a
  list of accepted targets. `{"ref": "KC-…"}` reuses a module-check item.
- practice only: nothing is graded, saved or required. Final-exam items are
  never used as practice.

**10 Nov 2026 — real drag and drop.** Every practice `match` is now dragged:
cards in a tray, dropped into one box per target (pointer events, so mouse,
touch and pen; the page scrolls while a card is held near the top or bottom
edge). Keyboard and tap: choose a card, then a box. It drives the question's
hidden `<select>`s, so grading is unchanged; after Check each card shows ✓/✗.

**10 Nov 2026 — drag to reorder.** Practice `order` activities (e.g. M3 "Put
the launch steps in order") are a list of cards: drag one up or down, or use
its ↑ / ↓ buttons. Dragging tracks the pointer on the window rather than with
pointer capture, because the card moves in the list mid-drag and moving a
captured element drops the capture. Hidden `<select>`s still carry the answer
(including `alt` orders); after Check each step shows ✓/✗ against the main order.

**11 Nov 2026 — feedback sweep, phones, notes.** Every wrong choice now has its
own reason in MOS-100 M6-07, MOS-240 MS-M1-03 / M3-08 / M5-08 and MOS-210
CS-M4-10 Q3 (the shared explanation moved to one `tk` "Why:" line). Drag boxes
sit two across on screens under 600px. Written answers (`open`) are saved in
the learner's browser (localStorage `mosaic-notes:<course>:<activity>:<part>`),
never sent anywhere. M9-27 says plainly that nothing is uploaded (operator
decision 2026-11-11: no upload; self-score; peer review by swapping directly).

Counts: MOS-100 31, MOS-210 4, MOS-220 6, MOS-230 11, MOS-240 6.

The text is the design's own wording, converted screen by screen. Pause times
come from each screen's narration (`docs/training/<course>/voiceover/`)
matched against the video's captions (`media/<video>.vtt`). If a video is
re-cut, re-derive the times.

To change an activity: edit `activities/<COURSE>.json`, run
`python3 tools/validate.py activities/<COURSE>.json <kc_ids.json>`, then
`node tools/build-activities.js <package folder> activities/<COURSE>.times.json activities/<COURSE>.json`
(the folder needs that package's `course-data.js`: the file is encoded with
its key), and upload the resulting `activities.js` as below.

## Updating the live packages

Files live in Supabase storage, bucket `course-content`, under
`scorm/<package_id>/` (package ids: `lessons.content_data->'scorm'->>'package_id'`
for each course's lesson). Replacing `player.js` / `player.css` there updates
every learner, in-progress ones included, within ~5 minutes (the files are
served with `max-age=300`). That's right for changes like the one above that
don't touch content or saved state. A change to content or scoring should go
through a new package and **Publish new version** instead (see `docs/SCORM.md`),
so learners already in progress keep the version they started.
