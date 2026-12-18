import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import AssignmentsClient from "./assignments-client";
import type { Assignment, Course, TeamMemberOption, PathOption, CertificationOption } from "./assignments-client";
import { formatDuration } from "@/utils/format";
import { assignScope } from "@/lib/enrollments/assign-scope";
import { certificationCourseIds } from "@/lib/certifications/enroll";
import { getTenantScope } from "@/lib/tenants/tenant-queries";

export const metadata: Metadata = {
  title: "Assignments | LMS Platform",
  description: "Assign courses to team members and track their completion",
};

const COURSE_TYPE_LABELS: Record<string, string> = {
  self_paced: "Self-Paced",
  instructor_led: "Instructor-Led",
  blended: "Blended",
  scorm: "SCORM",
  external: "External",
};

function calculateProgress(
  status: string,
  timeSpent: number | null,
  estimatedDuration: number | null
): number {
  if (status === "completed") return 100;
  if (status === "enrolled") return 0;
  if (status === "in_progress") {
    if (!timeSpent || !estimatedDuration || estimatedDuration === 0) return 0;
    const raw = Math.round((timeSpent / estimatedDuration) * 100);
    return Math.min(raw, 95);
  }
  if (!timeSpent || !estimatedDuration || estimatedDuration === 0) return 0;
  const raw = Math.round((timeSpent / estimatedDuration) * 100);
  return Math.min(raw, 95);
}

function deriveStatus(
  enrollmentStatus: string,
  dueDate: string | null
): "active" | "completed" | "overdue" {
  if (enrollmentStatus === "completed") return "completed";
  if (dueDate && new Date(dueDate) < new Date()) return "overdue";
  return "active";
}

function derivePriority(dueDate: string | null): "high" | "medium" | "low" {
  if (!dueDate) return "low";
  const now = new Date();
  const due = new Date(dueDate);
  const daysUntilDue = Math.ceil(
    (due.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
  );
  if (daysUntilDue < 0) return "high"; // overdue
  if (daysUntilDue <= 14) return "high";
  if (daysUntilDue <= 30) return "medium";
  return "low";
}

function getInitials(firstName: string, lastName: string): string {
  return (
    (firstName.charAt(0) + lastName.charAt(0)).toUpperCase() || "??"
  );
}

export default async function AssignmentsPage() {
  const supabase = await createClient();

  // Get the current authenticated user
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  // Look up the user in the users table via auth_id
  const service = createServiceClient();
  const { data: currentUser } = await service
    .from("users")
    .select("id, first_name, last_name, role, organization_id")
    .eq("auth_id", user.id)
    .single();

  if (!currentUser) {
    redirect("/login");
  }

  // Fetch team members (users where manager_id = current user)
  const { data: teamMembersData } = await service
    .from("users")
    .select("id, first_name, last_name")
    .eq("manager_id", currentUser.id);

  const teamMemberIds = (teamMembersData ?? []).map((u: any) => u.id);

  // Fetch enrollments assigned by current user OR for team members
  // Use an OR filter: assigned_by = currentUser.id, or user_id in teamMemberIds
  const userIdsToQuery =
    teamMemberIds.length > 0 ? teamMemberIds : ["__none__"];

  const { data: enrollments } = await service
    .from("enrollments")
    .select(
      "*, course:courses(id, title, estimated_duration, course_type, category:categories(name)), user:users!user_id(id, first_name, last_name)"
    )
    .or(
      `assigned_by.eq.${currentUser.id},user_id.in.(${userIdsToQuery.join(",")})`
    )
    .order("enrolled_at", { ascending: false });

  // Map enrollments to Assignment interface
  const assignments: Assignment[] = (enrollments ?? []).map((row: any) => {
    const course = row.course;
    const assignedUser = row.user;
    const firstName = assignedUser?.first_name ?? "";
    const lastName = assignedUser?.last_name ?? "";
    const fullName = `${firstName} ${lastName}`.trim() || "Unknown User";
    const avatar = getInitials(firstName, lastName);
    const status = deriveStatus(row.status, row.due_date);

    return {
      id: row.id,
      courseName: course?.title ?? "Untitled Course",
      assignedTo: fullName,
      assignedToUserId: assignedUser?.id ?? "",
      assignedToAvatar: avatar,
      assignedDate: row.enrolled_at,
      dueDate: row.due_date ?? "",
      status,
      progress: calculateProgress(
        row.status,
        row.time_spent,
        course?.estimated_duration ?? null
      ),
      priority: derivePriority(row.due_date),
    };
  });

  // Fetch published courses for the assignment modal
  // A course sold in the store is only a super admin's to give away
  // (POST /api/enrollments refuses it for anyone else).
  let coursesQuery = service
    .from("courses")
    .select("id, title, estimated_duration, course_type, category:categories(name)")
    .eq("status", "published");
  if (currentUser.role !== "super_admin") coursesQuery = coursesQuery.neq("enrollment_type", "assigned");
  const { data: coursesData } = await coursesQuery.order("title", { ascending: true });

  const courses: Course[] = (coursesData ?? []).map((c: any) => ({
    id: c.id,
    name: c.title ?? "Untitled Course",
    duration: formatDuration(c.estimated_duration),
    category: c.category?.name ?? COURSE_TYPE_LABELS[c.course_type] ?? "General",
  }));

  // Fetch published learning paths for the assignment modal
  const { data: pathsData } = await service
    .from("learning_paths")
    .select("id, title, thumbnail_url, estimated_duration, items:learning_path_items(id)")
    .eq("status", "published")
    .order("title", { ascending: true });

  const paths: PathOption[] = (pathsData ?? []).map((p: any) => ({
    id: p.id,
    name: p.title ?? "Untitled Path",
    thumbnailUrl: p.thumbnail_url ?? null,
    duration: formatDuration(p.estimated_duration),
    courseCount: Array.isArray(p.items) ? p.items.length : 0,
  }));

  // Certifications that can be assigned: active, every course exists and is
  // published (as in the course list above),
  // and (for anyone but a super admin) every course is licensed to their
  // tenant. Assigning one enrolls the member in its course(s); the API
  // (POST /api/certifications/[id]/enroll) checks the same things again.
  const { data: certsData } = await service
    .from("certifications")
    .select("id, name, course_id, award_requires_course_id, award_requires_course_ids")
    .eq("status", "active")
    .order("name", { ascending: true });
  const certCourseIds = new Map<string, string[]>(
    (certsData ?? []).map((c: any) => [c.id as string, certificationCourseIds(c)])
  );
  const neededIds = [...new Set([...certCourseIds.values()].flat())];
  const certCourseTitles = new Map<string, string>();
  if (neededIds.length > 0) {
    let q = service.from("courses").select("id, title").in("id", neededIds).eq("status", "published");
    // A course sold in the store is only a super admin's to give away.
    if (currentUser.role !== "super_admin") q = q.neq("enrollment_type", "assigned");
    const { data: titled } = await q;
    for (const c of titled ?? []) certCourseTitles.set(c.id, c.title ?? "Untitled Course");
  }
  const tenant =
    currentUser.role === "super_admin" ? null : await getTenantScope(currentUser.id, currentUser.role);
  const certifications: CertificationOption[] = (certsData ?? [])
    .map((c: any) => ({ id: c.id as string, name: (c.name as string) ?? "Untitled Certification", ids: certCourseIds.get(c.id) ?? [] }))
    .filter(
      (c) =>
        c.ids.length > 0 &&
        c.ids.every((cid) => certCourseTitles.has(cid)) &&
        (!tenant || c.ids.every((cid) => tenant.courseIds.includes(cid)))
    )
    .map((c) => ({ id: c.id, name: c.name, courses: c.ids.map((cid) => certCourseTitles.get(cid) as string) }));

  // Who can be picked in the modal. A manager: their direct reports. A super
  // admin: anyone (nobody reports to them, so the list used to be empty). An
  // org admin: everyone in their organization.
  const scope = assignScope(currentUser);
  let pickable: any[] = teamMembersData ?? [];
  if (scope.kind !== "team") {
    let q = service
      .from("users")
      .select("id, first_name, last_name, email")
      .eq("status", "active")
      .order("last_name", { ascending: true })
      .order("first_name", { ascending: true })
      .limit(2000);
    if (scope.kind === "organization") q = q.eq("organization_id", scope.organizationId);
    const { data: everyone } = await q;
    pickable = everyone ?? pickable;
  }
  const teamMembers: TeamMemberOption[] = pickable.map((u: any) => ({
    id: u.id,
    name: `${u.first_name ?? ""} ${u.last_name ?? ""}`.trim() || u.email || "Unknown",
  }));

  return (
    <AssignmentsClient
      anyone={scope.kind !== "team"}
      assignments={assignments}
      courses={courses}
      teamMembers={teamMembers}
      paths={paths}
      certifications={certifications}
    />
  );
}
