import { redirect } from "next/navigation";
import { requireGemsPage } from "@/lib/gems/page-guard";

// /gems has no page of its own. It opens on training events, or on the
// access page for someone who only administers GEMS access.
export default async function GemsIndexPage() {
  const { permissions } = await requireGemsPage("gems.schedule", "gems.finance.view", "gems.admin");
  const canSeeEvents = permissions.includes("gems.schedule") || permissions.includes("gems.finance.view");
  redirect(canSeeEvents ? "/gems/events" : "/gems/access");
}
