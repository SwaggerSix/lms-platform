import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorize } from "@/lib/auth/authorize";
import { createServiceClient } from "@/lib/supabase/service";
import { rateLimit } from "@/lib/rate-limit";
import { awardCertification, revokeCertification } from "@/lib/certifications/issue";
import { sendAwardedEmail, sendRevokedEmail } from "@/lib/certifications/notify";
import { syncCertificationToPortal } from "@/lib/integrations/partner-portal/certification";
import { submissionsFor, type PushbackRow, type SubmissionRow } from "@/lib/certifications/capstone-service";
import { finishedAll, requiredCourseIds } from "@/lib/certifications/requirements";
import { failedExams } from "@/lib/certifications/exam-fail";
import { courseShortName } from "@/lib/certifications/capstone-service";
import { answeredLate, answerSeconds, capstoneFor, latestOf, passDates, type CapstoneConfig } from "@/lib/certifications/capstone";

/**
 * Staff-awarded credentials (e.g. "Mosaic Certified"): who holds one, who is
 * ready for one, award, revoke. Admins only. An org admin acts only on
 * learners in their own organization; a super admin on anyone.
 */

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date (YYYY-MM-DD)");

const AwardSchema = z.object({
  certification_id: z.string().uuid(),
  user_id: z.string().uuid(),
  // Required only for a credential without a capstone; with one, the marked
  // hand-ins give the dates.
  memo_passed_on: DATE.optional(),
  briefing_passed_on: DATE.optional(),
  note: z.string().max(1000).optional(),
});

type Auth = { user: { id: string; role: string; organization_id: string | null } };

async function learnerInScope(service: ReturnType<typeof createServiceClient>, auth: Auth, userId: string) {
  if (auth.user.role === "super_admin") return true;
  const { data } = await service.from("users").select("organization_id").eq("id", userId).maybeSingle();
  return !!data && !!auth.user.organization_id && data.organization_id === auth.user.organization_id;
}

function fullName(u: { first_name?: string | null; last_name?: string | null; email?: string | null } | null) {
  if (!u) return "Unknown";
  return `${u.first_name ?? ""} ${u.last_name ?? ""}`.trim() || u.email || "Unknown";
}

export async function GET(request: NextRequest) {
  const auth = await authorize("admin");
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const service = createServiceClient();

  const id = new URL(request.url).searchParams.get("certification_id");
  if (!id || !z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "certification_id is required" }, { status: 400 });
  }

  const { data: cert } = await service
    .from("certifications")
    .select("id, name, course_id, status, award_requires_course_id, award_requires_course_ids, capstone_key, notify_user_ids")
    .eq("id", id)
    .maybeSingle();
  if (!cert) return NextResponse.json({ error: "Certification not found" }, { status: 404 });
  if (cert.course_id) {
    return NextResponse.json({ error: "Issued automatically on course completion" }, { status: 400 });
  }

  const scopeOrg = auth.user.role === "super_admin" ? null : auth.user.organization_id;

  // Name the foreign key in each embed: enrollments has two keys to users
  // (user_id, assigned_by), and an ambiguous embed fails the whole query.
  const { data: held, error: heldError } = await service
    .from("user_certifications")
    .select("id, user_id, status, issued_at, expires_at, metadata, user:users!user_certifications_user_id_fkey(first_name, last_name, email, organization_id)")
    .eq("certification_id", id)
    .order("issued_at", { ascending: false })
    .limit(500);
  if (heldError) {
    console.error("Award list error:", heldError.message);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }

  const holders = (held ?? [])
    .filter((r: any) => !scopeOrg || r.user?.organization_id === scopeOrg)
    .map((r: any) => ({
      id: r.id,
      userId: r.user_id,
      name: fullName(r.user),
      email: r.user?.email ?? "",
      status: r.status,
      issuedAt: r.issued_at,
      expiresAt: r.expires_at,
      memoPassedOn: r.metadata?.memo_passed_on ?? null,
      briefingPassedOn: r.metadata?.briefing_passed_on ?? null,
    }));
  const activeHolders = new Set(holders.filter((h) => h.status === "active").map((h) => h.userId));

  // Ready = finished every required course, not already an active holder.
  let ready: { userId: string; name: string; email: string; completedAt: string | null }[] = [];
  const courseIds = requiredCourseIds(cert);
  if (courseIds.length) {
    let done: Map<string, string | null>;
    try {
      done = await finishedAll(service, courseIds);
    } catch (e) {
      console.error("Award list error:", (e as Error).message);
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
    const candidates = [...done.keys()].filter((uid) => !activeHolders.has(uid)).slice(0, 500);
    if (candidates.length) {
      const { data: us } = await service
        .from("users")
        .select("id, first_name, last_name, email, organization_id")
        .in("id", candidates);
      ready = (us ?? [])
        .filter((u: any) => !scopeOrg || u.organization_id === scopeOrg)
        .map((u: any) => ({ userId: u.id, name: fullName(u), email: u.email ?? "", completedAt: done.get(u.id) ?? null }))
        .sort((x, y) => (y.completedAt ?? "").localeCompare(x.completedAt ?? ""));
    }
  }

  // Out of exam attempts in a required course: can't go on until one is opened.
  let examsFailed: { userId: string; name: string; email: string; courseId: string; course: string; attempts: number | null; score: number | null; since: string | null }[] = [];
  if (courseIds.length) {
    try {
      const stuck = (await failedExams(service, courseIds)).filter((f) => !activeHolders.has(f.userId));
      if (stuck.length) {
        const [{ data: us }, { data: cs }] = await Promise.all([
          service.from("users").select("id, first_name, last_name, email, organization_id").in("id", [...new Set(stuck.map((f) => f.userId))]),
          service.from("courses").select("id, title").in("id", [...new Set(stuck.map((f) => f.courseId))]),
        ]);
        const people = new Map((us ?? []).map((u: any) => [u.id, u]));
        const titles = new Map((cs ?? []).map((c: any) => [c.id, courseShortName(c.title) ?? c.title]));
        examsFailed = stuck
          .filter((f) => people.has(f.userId) && (!scopeOrg || people.get(f.userId).organization_id === scopeOrg))
          .map((f) => ({
            userId: f.userId,
            name: fullName(people.get(f.userId)),
            email: people.get(f.userId).email ?? "",
            courseId: f.courseId,
            course: titles.get(f.courseId) ?? "Required course",
            attempts: f.outcome.attempts,
            score: f.outcome.score,
            since: f.since,
          }))
          .sort((x, y) => (x.since ?? "").localeCompare(y.since ?? ""));
      }
    } catch (e) {
      console.error("Award list error:", (e as Error).message);
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
  }

  const cfg = capstoneFor(cert.capstone_key);
  if (!cfg) {
    return NextResponse.json({ certification: { id: cert.id, name: cert.name }, holders, ready, examsFailed, capstone: null });
  }

  // Capstone hand-ins: what each learner has sent, its marks, and pushback timing.
  let subs: SubmissionRow[] = [];
  let pushback: PushbackRow[] = [];
  try {
    ({ subs, pushback } = await submissionsFor(service, cert.id));
  } catch (e) {
    console.error("Award list error:", (e as Error).message);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
  const known = new Map<string, { name: string; email: string; org: string | null }>();
  const others = [...new Set(subs.map((x) => x.user_id))];
  if (others.length) {
    const { data: us } = await service
      .from("users")
      .select("id, first_name, last_name, email, organization_id")
      .in("id", others);
    for (const u of us ?? []) known.set(u.id, { name: fullName(u), email: u.email ?? "", org: u.organization_id });
  }
  const work: Record<string, ReturnType<typeof workFor>> = {};
  for (const uid of others) {
    const k = known.get(uid);
    if (!k || (scopeOrg && k.org !== scopeOrg)) continue;
    work[uid] = workFor(cfg, subs.filter((x) => x.user_id === uid), pushback);
  }
  // Learners who have handed something in but haven't passed the exam yet.
  const readyIds = new Set(ready.map((r) => r.userId));
  const handedIn = Object.keys(work)
    .filter((uid) => !readyIds.has(uid) && !activeHolders.has(uid))
    .map((uid) => ({ userId: uid, name: known.get(uid)!.name, email: known.get(uid)!.email }));

  return NextResponse.json({
    certification: { id: cert.id, name: cert.name },
    holders,
    ready,
    examsFailed,
    capstone: {
      pieces: cfg.pieces.map((p) => ({ kind: p.kind, label: p.label, pushback: !!p.pushback, requiredNote: p.requiredNote ?? null })),
      work,
      handedIn,
      notifyMe: (cert.notify_user_ids ?? []).includes(auth.user.id),
      autoAward: !!cfg.autoAward,
    },
  });
}

function workFor(cfg: CapstoneConfig, mine: SubmissionRow[], pushback: PushbackRow[]) {
  const pieces: Record<string, unknown> = {};
  for (const pc of cfg.pieces) {
    const s = latestOf(mine, pc.kind);
    pieces[pc.kind] = s
      ? {
          id: s.id,
          attempt: s.attempt,
          status: s.status,
          submittedAt: s.submitted_at,
          reviewedAt: s.reviewed_at,
          reopenedAt: s.reopened_at ?? null,
          feedback: s.feedback,
          fileName: s.file_name,
          hasFile: !!s.file_path,
          link: s.link_url,
          note: s.learner_note,
          pushback:
            pc.pushback && cfg.pushback
              ? pushback
                  .filter((p) => p.submission_id === s.id)
                  .map((p) => {
                    const seconds = answerSeconds(p.revealed_at, p.answered_at);
                    return {
                      position: p.position,
                      prompt: cfg.pushback!.bank[p.prompt_index],
                      revealedAt: p.revealed_at,
                      answeredAt: p.answered_at,
                      seconds,
                      late: answeredLate(cfg, seconds),
                      hasFile: !!p.file_path,
                      recordedInBrowser: p.recorded_in_browser,
                    };
                  })
              : [],
        }
      : null;
  }
  return { pieces, passDates: passDates(mine, cfg.pieces.map((p) => p.kind)) };
}

export async function POST(request: NextRequest) {
  const auth = await authorize("admin");
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const rl = await rateLimit(`cert-award-${auth.user.id}`, 30, 60000);
  if (!rl.success) return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 });

  const parsed = AwardSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request", details: parsed.error.flatten() }, { status: 400 });
  }
  const body = parsed.data;
  const service = createServiceClient();

  if (!(await learnerInScope(service, auth as Auth, body.user_id))) {
    return NextResponse.json({ error: "Learner not found" }, { status: 404 });
  }

  const result = await awardCertification(service, {
    certificationId: body.certification_id,
    userId: body.user_id,
    awardedBy: auth.user.id,
    memoPassedOn: body.memo_passed_on,
    briefingPassedOn: body.briefing_passed_on,
    note: body.note,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  await sendAwardedEmail(service, result.userCertificationId).catch((e) =>
    console.error("Award email error:", (e as Error)?.message)
  );
  const portal = await syncCertificationToPortal(service, result.userCertificationId, "award");
  return NextResponse.json(
    { user_certification_id: result.userCertificationId, reawarded: result.reawarded, portal },
    { status: result.reawarded ? 200 : 201 }
  );
}

export async function DELETE(request: NextRequest) {
  const auth = await authorize("admin");
  if (!auth.authorized) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const id = new URL(request.url).searchParams.get("id");
  if (!id || !z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }
  const service = createServiceClient();

  const { data: row } = await service
    .from("user_certifications")
    .select("user_id, certification:certifications(course_id)")
    .eq("id", id)
    .maybeSingle();
  if (!row || !(await learnerInScope(service, auth as Auth, row.user_id))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if ((row.certification as any)?.course_id) {
    return NextResponse.json({ error: "Course-completion certificates can't be revoked here" }, { status: 400 });
  }

  const { data: before } = await service.from("user_certifications").select("status").eq("id", id).maybeSingle();
  const result = await revokeCertification(service, { userCertificationId: id, revokedBy: auth.user.id });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  if (before?.status === "active") {
    await sendRevokedEmail(service, id).catch((e) => console.error("Revoke email error:", (e as Error)?.message));
  }
  const portal = before?.status === "active" ? await syncCertificationToPortal(service, id, "revoke") : "skipped";
  return NextResponse.json({ ok: true, portal });
}
