import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { IN_PROGRESS_STATUSES } from "@/lib/courses/versioning";
import type { ExistingScormCourse } from "@/lib/scorm/update-match";
import ScormImportClient from "./scorm-import-client";

export const metadata: Metadata = {
  title: "Upload a SCORM Course | LMS Platform",
  description: "Add a new SCORM course, or update one that's already on the LMS",
};

export default async function ScormImportPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const service = createServiceClient();
  const { data: dbUser } = await service.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !["admin", "super_admin", "instructor"].includes(dbUser.role)) redirect("/dashboard");

  // Courses that already have a SCORM package, so the page can offer "update
  // one of these" and catch an upload that looks like a new version of one.
  let q = service
    .from("courses")
    .select("id, title, slug, status, created_by, modules(sequence_order, lessons(id, title, content_type, content_data, sequence_order))")
    .neq("status", "archived")
    .order("title");
  if (dbUser.role === "instructor") q = q.eq("created_by", dbUser.id);
  const { data: rows } = await q;

  const courses: ExistingScormCourse[] = [];
  for (const c of (rows ?? []) as any[]) {
    const mods = [...(c.modules ?? [])].sort((a: any, b: any) => (a.sequence_order ?? 0) - (b.sequence_order ?? 0));
    const lessons = mods
      .flatMap((m: any) => [...(m.lessons ?? [])].sort((a: any, b: any) => (a.sequence_order ?? 0) - (b.sequence_order ?? 0)))
      .filter((l: any) => l.content_type === "scorm")
      .map((l: any) => ({ id: l.id as string, title: l.title as string, fileName: (l.content_data?.scorm?.file_name as string) ?? null }));
    if (lessons.length) courses.push({ courseId: c.id, title: c.title, slug: c.slug, status: c.status, inProgress: 0, lessons });
  }

  if (courses.length) {
    const { data: enr } = await service
      .from("enrollments")
      .select("course_id")
      .in("course_id", courses.map((c) => c.courseId))
      .in("status", [...IN_PROGRESS_STATUSES]);
    const counts = new Map<string, number>();
    for (const e of enr ?? []) counts.set((e as any).course_id, (counts.get((e as any).course_id) ?? 0) + 1);
    for (const c of courses) c.inProgress = counts.get(c.courseId) ?? 0;
  }

  return <ScormImportClient courses={courses} />;
}
