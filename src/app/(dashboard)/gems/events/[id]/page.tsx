import type { Metadata } from "next";
import { notFound } from "next/navigation";
import EventDetail from "@/components/gems/event-detail";
import { requireGemsPage } from "@/lib/gems/page-guard";
import { uuidParam } from "@/lib/gems/schemas";

export const metadata: Metadata = { title: "GEMS Training Event | LMS Platform" };
export const dynamic = "force-dynamic";

export default async function GemsEventPage({ params }: { params: Promise<{ id: string }> }) {
  const { permissions, role } = await requireGemsPage("gems.schedule", "gems.finance.view");
  const { id } = await params;
  if (!uuidParam.safeParse(id).success) notFound();
  return (
    <EventDetail
      eventId={id}
      canEdit={permissions.includes("gems.schedule")}
      // /admin pages, where class rosters are, are for LMS administrators only.
      isAdmin={role === "admin" || role === "super_admin"}
    />
  );
}
