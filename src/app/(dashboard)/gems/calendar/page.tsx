import type { Metadata } from "next";
import EventsCalendar from "@/components/gems/events-calendar";
import { isMonth } from "@/components/gems/calendar-grid";
import { requireGemsPage } from "@/lib/gems/page-guard";

export const metadata: Metadata = { title: "GEMS Calendar | LMS Platform" };
export const dynamic = "force-dynamic";

// The month shown is kept in the address (?month=2027-03), so the calendar
// comes back to the same month after opening an event and going back.
export default async function GemsCalendarPage({ searchParams }: { searchParams: Promise<{ month?: string | string[] }> }) {
  await requireGemsPage("gems.schedule", "gems.finance.view");
  const { month } = await searchParams;
  return <EventsCalendar initialMonth={isMonth(month) ? month : null} />;
}
