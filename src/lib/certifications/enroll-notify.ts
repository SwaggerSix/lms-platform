/**
 * Emails to a learner about the courses of a certification: when an admin
 * enrolls them (Admin → Certifications → Enroll), and when finishing a course
 * opens the next one. Best effort: a failed send never undoes an enrollment.
 */
import type { createServiceClient } from "@/lib/supabase/service";
import { sendEmail } from "@/lib/email/sender";
import { customTemplate } from "@/lib/email/templates";
import { generateSetPasswordLink, hasNeverSignedIn } from "@/lib/users/set-password-link";

type Service = ReturnType<typeof createServiceClient>;

export type EnrollEmailOutcome =
  /** Emailed a link to their courses. */
  | "emailed"
  /** Emailed a set-password link (they had never signed in). */
  | "emailed_setup"
  /** User-ID account: no inbox, nothing to send. */
  | "no_inbox"
  /** Tried and failed (email not configured, provider error, no link). */
  | "failed";

function list(titles: string[]) {
  return titles.map((t) => `• ${t}`).join("\n");
}

export async function emailCertificationCourses(
  service: Service,
  opts: {
    /** "enrolled": an admin just enrolled them. "unlocked": they finished a prerequisite. */
    kind: "enrolled" | "unlocked";
    user: { email?: string | null; first_name?: string | null; auth_id?: string | null; login_id?: string | null };
    certificationName: string;
    /** Courses they were enrolled in just now. */
    enrolled: string[];
    /** Courses still held back by a prerequisite. */
    waiting: string[];
    base: string;
  }
): Promise<EnrollEmailOutcome> {
  const { user, base, enrolled, waiting, certificationName } = opts;
  if (user.login_id || !user.email) return "no_inbox";

  // Someone who has never signed in has no password they know: send them a
  // set-password link, as assigning a learning path does.
  let ctaUrl = `${base}/learn/my-courses`;
  let ctaText = enrolled.length === 1 ? "Go to your course" : "Go to your courses";
  let isNewAccount = false;
  if (await hasNeverSignedIn(service, user.auth_id)) {
    const link = await generateSetPasswordLink(service, user.email, base);
    if (!link) return "failed";
    ctaUrl = link;
    ctaText = "Set your password";
    isNewAccount = true;
  }

  const one = enrolled.length === 1;
  const opening =
    opts.kind === "unlocked"
      ? `You've finished what ${one ? "this course" : "these courses"} needed, so ${one ? "it is" : "they are"} now open to you as part of ${certificationName}:`
      : `You've been enrolled in ${one ? "this course" : "these courses"} for ${certificationName}:`;
  const later = waiting.length
    ? `\n\n${waiting.length === 1 ? "One more course opens" : "More courses open"} once you finish what ${waiting.length === 1 ? "it needs" : "they need"}. We'll email you when that happens:\n${list(waiting)}`
    : "";
  const tpl = customTemplate({
    subject:
      opts.kind === "unlocked"
        ? `${one ? "Your next course is" : "Your next courses are"} open: ${certificationName}`
        : `You're enrolled: ${certificationName}`,
    bodyText:
      `Hi ${user.first_name || "there"},\n\n` +
      `${opening}\n${list(enrolled)}` +
      later +
      (isNewAccount ? "\n\nYou haven't signed in yet. Set your password to get started." : ""),
    ctaText,
    ctaUrl,
  });
  const sent = await sendEmail({ to: user.email, subject: tpl.subject, html: tpl.html, text: tpl.text });
  if (!sent.success) {
    console.error("Certification enroll email failed:", sent.error);
    return "failed";
  }
  return isNewAccount ? "emailed_setup" : "emailed";
}
