import type { Metadata } from "next";
import EventsList from "@/components/gems/events-list";
import { requireGemsPage } from "@/lib/gems/page-guard";

export const metadata: Metadata = { title: "GEMS Training Events | LMS Platform" };
export const dynamic = "force-dynamic";

export default async function GemsEventsPage() {
  const { permissions } = await requireGemsPage("gems.schedule", "gems.finance.view");
  return <EventsList canEdit={permissions.includes("gems.schedule")} />;
}
