import { Badge, type BadgeProps } from "@/components/ui/badge";

// Badge colour per event status. A status added later that is not listed
// here still shows, in the neutral colour.
const VARIANTS: Record<string, BadgeProps["variant"]> = {
  development: "outline",
  tentative: "warning",
  scheduled: "success",
  postponed: "info",
  canceled: "danger",
};

export function EventStatusBadge({ code, label }: { code: string; label?: string }) {
  return (
    <Badge size="sm" variant={VARIANTS[code] ?? "default"}>
      {label ?? code}
    </Badge>
  );
}

// The same colours for an event on the calendar. A canceled event stays
// visible, struck through, so a freed-up date is not mistaken for a busy one.
const CALENDAR_TONES: Record<string, string> = {
  development: "border-gray-300 bg-white text-gray-700",
  tentative: "border-amber-200 bg-amber-100 text-amber-800",
  scheduled: "border-green-200 bg-green-100 text-green-800",
  postponed: "border-blue-200 bg-blue-100 text-blue-800",
  canceled: "border-red-200 bg-red-100 text-red-700 line-through",
};

export function eventCalendarTone(code: string): string {
  return CALENDAR_TONES[code] ?? "border-primary-100 bg-primary-100 text-primary-700";
}

export const EVENT_TYPE_OPTIONS = [
  { label: "Course", value: "course" },
  { label: "Meeting", value: "meeting" },
  { label: "Curriculum update", value: "curriculum_update" },
  { label: "Other", value: "other" },
];
