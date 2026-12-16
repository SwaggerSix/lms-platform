"use client";

import SectionTabs from "./section-tabs";
import { useGemsPermissions } from "@/lib/gems/client";

// The GEMS pages presented as one hub. Each tab is shown only to someone
// who may open it; the pages and the API check the grant again themselves.
const RECORD_TABS = [
  { label: "Training Events", href: "/gems/events" },
  { label: "Calendar", href: "/gems/calendar" },
  { label: "Customers", href: "/gems/customers" },
  { label: "Locations", href: "/gems/locations" },
  { label: "Contacts", href: "/gems/contacts" },
  { label: "Past Performance", href: "/gems/reports/past-performance" },
];
const ADMIN_TABS = [
  { label: "Matching", href: "/gems/matching" },
  { label: "Import", href: "/gems/import" },
  { label: "Compare", href: "/gems/comparison" },
  { label: "Access", href: "/gems/access" },
];

export default function GemsTabs() {
  const permissions = useGemsPermissions() ?? [];
  const tabs = [
    ...(permissions.includes("gems.schedule") || permissions.includes("gems.finance.view") ? RECORD_TABS : []),
    ...(permissions.includes("gems.admin") ? ADMIN_TABS : []),
  ];
  return <SectionTabs tabs={tabs} ariaLabel="GEMS sections" />;
}
