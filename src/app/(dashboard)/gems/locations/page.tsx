import type { Metadata } from "next";
import GemsRecordsPage from "@/components/gems/gems-records-page";
import { requireGemsPage } from "@/lib/gems/page-guard";

export const metadata: Metadata = { title: "GEMS Locations | LMS Platform" };
export const dynamic = "force-dynamic";

export default async function GemsLocationsPage() {
  const { permissions } = await requireGemsPage("gems.schedule", "gems.finance.view");
  return <GemsRecordsPage kind="locations" canEdit={permissions.includes("gems.schedule")} />;
}
