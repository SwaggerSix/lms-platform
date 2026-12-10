import type { Metadata } from "next";
import ImportAdmin from "@/components/gems/import-admin";
import { requireGemsPage } from "@/lib/gems/page-guard";

export const metadata: Metadata = { title: "GEMS Import | LMS Platform" };
export const dynamic = "force-dynamic";

export default async function GemsImportPage() {
  await requireGemsPage("gems.admin");
  return <ImportAdmin />;
}
