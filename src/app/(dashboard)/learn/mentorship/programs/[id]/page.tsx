import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { getProgramAccess } from "@/lib/mentorship/program-access";
import { loadProgramData } from "@/lib/mentorship/program-data";
import ProgramDashboard from "@/components/mentorship/program-dashboard";

export const metadata: Metadata = {
  title: "Mentorship Program Report | LMS Platform",
  description: "Participation, match status and meeting activity for one mentorship program",
};

// Always read fresh: the sponsor expects the numbers as they stand now.
export const dynamic = "force-dynamic";

// The program report. It lives under /learn, not /admin, so a sponsor's
// point of contact can open it with an ordinary account: being a viewer of
// this one program is the only access they need or get.
export default async function MentorshipProgramPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: dbUser } = await createServiceClient()
    .from("users")
    .select("id, role")
    .eq("auth_id", user.id)
    .single();
  if (!dbUser) redirect("/login");

  // Someone with no access sees the same "not found" as for a program that
  // does not exist.
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const access = await getProgramAccess(id, dbUser);
  if (!access) notFound();

  const data = await loadProgramData(id);
  if (!data) notFound();

  return <ProgramDashboard data={data} canManage={access === "manage"} />;
}
