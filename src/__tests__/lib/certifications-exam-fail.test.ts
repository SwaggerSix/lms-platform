import { describe, it, expect, beforeEach, vi } from "vitest";

const sent = vi.hoisted(() => ({ emails: [] as any[] }));
vi.mock("@/lib/email/sender", () => ({
  sendEmail: async (m: any) => {
    sent.emails.push(m);
    return { success: true };
  },
}));

import { examOutcome, extraAttempts, outcomeText, notifyExamFailed, failedExams, reopenExam } from "@/lib/certifications/exam-fail";
import { sendWeeklyDigests } from "@/lib/certifications/digest";
import { isScormFailed } from "@/lib/scorm/package";

/**
 * A learner who fails a certification course's final exam twice is told "your
 * instructor will open the final attempt" — so the instructor has to hear
 * about it: an email and a bell notice at once, and a line in the weekly
 * digest until it's sorted.
 */

const NOW = new Date("2026-12-14T13:05:00Z");
/** The Mosaic player's saved state after a second fail at 74%. */
const SUSPEND = JSON.stringify({ v: {}, c: [0, 1], e: { n: 2, p: 0, sc: 74, r: { r: 37, t: 50 } }, x: null });

type Row = Record<string, any>;
let db: Record<string, Row[]>;
let inserted: Record<string, Row[]>;

/** Reads "a->b->>c" out of a row, as PostgREST would. */
function pick(r: Row, path: string) {
  return path.split(/->>?/).reduce<any>((v, k) => (v == null ? v : v[k]), r);
}
function table(name: string) {
  const preds: ((r: Row) => boolean)[] = [];
  let one = false;
  const run = () => (db[name] ?? []).filter((r) => preds.every((p) => p(r)));
  const q: any = {
    select: (cols?: string) => {
      // "alias:json->path" columns, as failedExams asks for.
      const aliases = (cols ?? "").split(",").map((c) => c.trim()).filter((c) => c.includes(":"));
      if (aliases.length) {
        q.project = (r: Row) => ({ ...r, ...Object.fromEntries(aliases.map((a) => [a.split(":")[0], pick(r, a.slice(a.indexOf(":") + 1))])) });
      }
      return q;
    },
    eq: (c: string, v: unknown) => (preds.push((r) => r[c] === v), q),
    in: (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), q),
    not: (c: string) => (preds.push((r) => r[c] != null), q),
    or: (expr: string) => {
      const alts = expr.split(",").map((e) => e.split(".eq."));
      preds.push((r) => alts.some(([path, v]) => pick(r, path) === v));
      return q;
    },
    order: () => q,
    limit: () => q,
    maybeSingle: () => ((one = true), q),
    update: (patch: Row) => {
      const u: any = {
        eq: (c: string, v: unknown) => (preds.push((r) => (c.includes("->") ? pick(r, c) : r[c]) === v), u),
        select: async () => {
          const hit = run();
          hit.forEach((r) => Object.assign(r, patch));
          return { data: hit.map((r) => ({ id: r.id })), error: null };
        },
      };
      return u;
    },
    insert: async (rows: Row[]) => {
      inserted[name] = [...(inserted[name] ?? []), ...rows];
      return { error: null };
    },
    then: (res: (v: unknown) => unknown) => {
      const rows = run().map((r) => (q.project ? q.project(r) : r));
      return res({ data: one ? rows[0] ?? null : rows, error: null });
    },
  };
  return q;
}
const service: any = { from: (t: string) => table(t) };

beforeEach(() => {
  sent.emails = [];
  inserted = {};
  db = {
    certifications: [
      { id: "mp", name: "Mosaic Practitioner Certified", status: "active", capstone_key: "mosaic-practitioner", award_requires_course_id: null, award_requires_course_ids: ["mos100", "mos230", "mos240"], notify_user_ids: ["chris"] },
      { id: "sc", name: "SurveyCraft Specialist", status: "active", capstone_key: "surveycraft-specialist", award_requires_course_id: "mos220", award_requires_course_ids: [], notify_user_ids: [] },
      { id: "cc", name: "MOS-100 — Course completed", status: "active", capstone_key: null, course_id: "mos100", notify_user_ids: ["nobody"] },
    ],
    users: [
      { id: "chris", email: "chris@example.com", first_name: "Chris", role: "super_admin", organization_id: null },
      { id: "lo", first_name: "Loreta", last_name: "W", email: "lo@example.com", organization_id: null },
    ],
    courses: [
      { id: "mos100", title: "MOS-100 Mosaic Practitioner Certification" },
      { id: "mos220", title: "MOS-220 SurveyCraft Certification" },
    ],
    modules: [{ id: "m1", course_id: "mos100" }, { id: "m2", course_id: "mos220" }],
    lessons: [{ id: "l1", module_id: "m1", content_type: "scorm" }, { id: "l2", module_id: "m2", content_type: "scorm" }],
    lesson_progress: [
      { id: "lp-lo", user_id: "lo", lesson_id: "l1", score: 74, bookmark_data: { examFailedAt: "2026-11-28T21:31:00Z", scorm: { lessonStatus: "failed", suspendData: SUSPEND, updatedAt: "2026-12-01T10:00:00Z" } } },
      { id: "lp-chris", user_id: "chris", lesson_id: "l1", score: null, bookmark_data: { scorm: { lessonStatus: "incomplete", suspendData: "{}" } } },
    ],
    certification_submissions: [],
    certification_pushback_answers: [],
    user_certifications: [],
    enrollments: [],
  };
});

describe("reading the exam result", () => {
  it("takes attempts and score from the Mosaic player's saved state", () => {
    expect(examOutcome(SUSPEND)).toEqual({ attempts: 2, score: 74 });
    expect(outcomeText(examOutcome(SUSPEND))).toBe("used both final exam attempts without passing (74% on the last one)");
  });
  it("falls back to the reported score for any other package", () => {
    expect(examOutcome("page=3;done=0", 61.5)).toEqual({ attempts: null, score: 62 });
    expect(outcomeText(examOutcome(null, null))).toBe("did not pass the final exam");
  });
  it("knows a fail under either SCORM version", () => {
    expect(isScormFailed({ lessonStatus: "failed", successStatus: "unknown" })).toBe(true);
    expect(isScormFailed({ lessonStatus: "incomplete", successStatus: "failed" })).toBe(true);
    expect(isScormFailed({ lessonStatus: "incomplete", successStatus: "unknown" })).toBe(false);
    expect(isScormFailed(null)).toBe(false);
  });
});

describe("notifyExamFailed", () => {
  it("emails the staff who look after the certification the course leads to, and leaves a bell notice", async () => {
    const out = await notifyExamFailed(service, { learnerId: "lo", courseId: "mos100", suspendData: SUSPEND, score: 74 });
    expect(out.notified).toBe(1);
    expect(sent.emails).toHaveLength(1);
    expect(sent.emails[0].to).toEqual(["chris@example.com"]);
    expect(sent.emails[0].subject).toBe("MOS-100: Loreta W has no final exam attempts left");
    expect(sent.emails[0].text).toContain("Loreta W used both final exam attempts without passing (74% on the last one) for MOS-100.");
    expect(sent.emails[0].text).toContain("This holds up: Mosaic Practitioner Certified.");
    expect(sent.emails[0].text).toContain("lo@example.com");
    expect(inserted.notifications).toHaveLength(1);
    expect(inserted.notifications[0]).toMatchObject({ user_id: "chris", type: "certification", channel: "in_app", is_read: false });
  });
  it("stays quiet when nobody looks after it, or the course leads to no certification", async () => {
    expect((await notifyExamFailed(service, { learnerId: "lo", courseId: "mos220", suspendData: SUSPEND })).notified).toBe(0);
    expect((await notifyExamFailed(service, { learnerId: "lo", courseId: "elsewhere", suspendData: SUSPEND })).notified).toBe(0);
    expect(sent.emails).toHaveLength(0);
    expect(inserted.notifications).toBeUndefined();
  });
});

describe("failedExams and the weekly digest", () => {
  it("lists only learners whose exam is failed right now", async () => {
    const out = await failedExams(service, ["mos100", "mos230", "mos240"]);
    expect(out).toEqual([{ userId: "lo", courseId: "mos100", outcome: { attempts: 2, score: 74 }, since: "2026-11-28T21:31:00Z" }]);
    expect(await failedExams(service, [])).toEqual([]);
  });
  it("uses the last save for a fail from before the date was recorded", async () => {
    delete db.lesson_progress[0].bookmark_data.examFailedAt;
    expect((await failedExams(service, ["mos100"]))[0].since).toBe("2026-12-01T10:00:00Z");
  });
  it("keeps the learner in the Monday email until it's sorted", async () => {
    const out = await sendWeeklyDigests(service, NOW);
    expect(out.sent).toBe(1);
    expect(sent.emails[0].subject).toBe("Certifications: 1 out of exam attempts");
    expect(sent.emails[0].text).toContain("Out of exam attempts: Loreta W, MOS-100, 74%, waiting 15 days");
  });
  it("drops them once they pass", async () => {
    db.lesson_progress[0].bookmark_data.scorm.lessonStatus = "passed";
    expect((await sendWeeklyDigests(service, NOW)).sent).toBe(0);
  });
});

describe("reopenExam", () => {
  const args = { learnerId: "lo", courseId: "mos100", reopenedBy: "chris", now: new Date("2026-12-13T18:00:00Z") };
  const saved = () => db.lesson_progress[0].bookmark_data;

  it("gives one more attempt, records who and when, and emails the learner", async () => {
    const out = await reopenExam(service, { ...args, note: "Review the Ecosystem modules first." });
    expect(out).toEqual({ ok: true, attempt: 3 });
    const e = JSON.parse(saved().scorm.suspendData).e;
    expect(e.n).toBe(1); // under the course's limit of 2 again
    expect(e.a).toBe(1);
    expect(e.sc).toBe(74); // the last result is kept
    expect(JSON.parse(saved().scorm.suspendData).c).toEqual([0, 1]); // and the rest of their progress
    expect(saved().scorm.lessonStatus).toBe("incomplete");
    expect(saved().examFailedAt).toBeUndefined();
    expect(saved().examReopen).toEqual({ at: "2026-12-13T18:00:00.000Z", by: "chris" });
    expect(sent.emails).toHaveLength(1);
    expect(sent.emails[0].to).toBe("lo@example.com");
    expect(sent.emails[0].subject).toBe("MOS-100: another final exam attempt is open");
    expect(sent.emails[0].text).toContain("Review the Ecosystem modules first.");
    expect(sent.emails[0].html).toContain("/learn/player/mos100");
    // No longer listed as stuck.
    expect(await failedExams(service, ["mos100"])).toEqual([]);
  });

  it("counts every attempt really taken if they fail again", async () => {
    await reopenExam(service, args);
    const s = JSON.parse(saved().scorm.suspendData);
    const failedAgain = JSON.stringify({ ...s, e: { ...s.e, n: 2, sc: 78 } });
    expect(extraAttempts(failedAgain)).toBe(1);
    expect(outcomeText(examOutcome(failedAgain))).toBe("used all 3 final exam attempts without passing (78% on the last one)");
  });

  it("refuses a learner who isn't out of attempts, or is mid-exam", async () => {
    expect(await reopenExam(service, { ...args, learnerId: "chris" })).toMatchObject({ ok: false, status: 409 });
    saved().scorm.suspendData = JSON.stringify({ e: { n: 2, sc: 74 }, x: { t: 1 } });
    expect(await reopenExam(service, args)).toMatchObject({ ok: false, status: 409 });
    expect(sent.emails).toHaveLength(0);
  });

  it("refuses a package it doesn't know how to reopen", async () => {
    saved().scorm.suspendData = "page=9";
    expect(await reopenExam(service, args)).toMatchObject({ ok: false, error: "This course's exam can't be reopened from here." });
    expect(saved().scorm.lessonStatus).toBe("failed");
  });
});
