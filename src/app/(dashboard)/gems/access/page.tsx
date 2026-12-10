import type { Metadata } from "next";
import AccessAdmin from "@/components/gems/access-admin";
import { requireGemsPage } from "@/lib/gems/page-guard";

export const metadata: Metadata = { title: "GEMS Access | LMS Platform" };
export const dynamic = "force-dynamic";

export default async function GemsAccessPage() {
  const { role } = await requireGemsPage("gems.admin");
  // Only decides whether the screen offers "Administer GEMS"; the API
  // refuses that grant from anyone but a super admin regardless.
  return <AccessAdmin isSuperAdmin={role === "super_admin"} />;
}
