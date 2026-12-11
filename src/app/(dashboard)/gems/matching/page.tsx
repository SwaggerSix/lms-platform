import type { Metadata } from "next";
import MatchingAdmin from "@/components/gems/matching-admin";
import { requireGemsPage } from "@/lib/gems/page-guard";

export const metadata: Metadata = { title: "GEMS Matching | LMS Platform" };
export const dynamic = "force-dynamic";

export default async function GemsMatchingPage() {
  await requireGemsPage("gems.admin");
  return <MatchingAdmin />;
}
