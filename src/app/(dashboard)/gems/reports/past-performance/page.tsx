import type { Metadata } from "next";
import PastPerformanceReportScreen from "@/components/gems/past-performance-report";
import { requireGemsPage } from "@/lib/gems/page-guard";

export const metadata: Metadata = { title: "GEMS Past Performance | LMS Platform" };
export const dynamic = "force-dynamic";

export default async function GemsPastPerformancePage() {
  await requireGemsPage("gems.schedule", "gems.finance.view");
  return <PastPerformanceReportScreen />;
}
