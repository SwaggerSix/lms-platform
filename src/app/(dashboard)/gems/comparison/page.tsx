import type { Metadata } from "next";
import ComparisonAdmin from "@/components/gems/comparison-admin";
import { requireGemsPage } from "@/lib/gems/page-guard";

export const metadata: Metadata = { title: "GEMS Comparison | LMS Platform" };
export const dynamic = "force-dynamic";

export default async function GemsComparisonPage() {
  await requireGemsPage("gems.admin");
  return <ComparisonAdmin />;
}
