import type { Metadata } from "next";
import GemsRecordsPage from "@/components/gems/gems-records-page";
import { requireGemsPage } from "@/lib/gems/page-guard";

export const metadata: Metadata = { title: "GEMS Customers | LMS Platform" };
export const dynamic = "force-dynamic";

export default async function GemsCustomersPage() {
  const { permissions } = await requireGemsPage("gems.schedule", "gems.finance.view");
  return <GemsRecordsPage kind="customers" canEdit={permissions.includes("gems.schedule")} />;
}
