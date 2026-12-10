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

export const EVENT_TYPE_OPTIONS = [
  { label: "Course", value: "course" },
  { label: "Meeting", value: "meeting" },
  { label: "Curriculum update", value: "curriculum_update" },
  { label: "Other", value: "other" },
];
