"use client";

import { useState, useEffect, useMemo } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/utils/cn";
import { useAuth } from "@/components/providers/auth-provider";
import { createClient } from "@/lib/supabase/client";
import {
  GraduationCap,
  LayoutDashboard,
  BookOpen,
  Library,
  Route,
  Award,
  Trophy,
  MessageSquare,
  MessagesSquare,
  Users,
  ClipboardList,
  ClipboardCheck,
  ShieldCheck,
  BarChart3,
  UserCog,
  Building2,
  GitBranch,
  FileQuestion,
  Medal,
  Scale,
  Sparkles,
  Gamepad2,
  PieChart,
  Settings,
  ChevronLeft,
  ChevronRight,
  LogOut,
  User,
  ChevronDown,
  Mail,
  FolderOpen,
  HelpCircle,
  FileText,
  CalendarDays,
  CheckSquare,
  KeyRound,
  Zap,
  ShoppingCart,
  ShoppingBag,
  BadgePercent,
  Bot,
  Heart,
  Puzzle,
  Store,
  BookMarked,
  Network,
  Globe,
  Eye,
  Workflow,
  Link2,
  TrendingUp,
  Wand2,
  MessageSquareMore,
  Bug,
  Briefcase,
} from "lucide-react";
import { useLocale } from "next-intl";
import LanguageSelector from "@/components/ui/language-selector";
import { roleLabel } from "@/lib/auth/roles";
import { helpDescriptionForHref } from "@/lib/help-content";
import { useBrandingStore } from "@/stores/branding-store";
import { useGemsPermissions } from "@/lib/gems/client";

type Role = "learner" | "manager" | "instructor" | "admin" | "super_admin";

interface NavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  featureKey?: string; // maps to platform_settings.features or tenant.features
  /** Extra route prefixes that should also highlight this item (hub tabs). */
  matchPrefixes?: string[];
  /** Granular permission required to see this item. Built-in roles hold their
   * base-role defaults, so this only ever hides an item from a narrowed custom
   * role — it never changes what a built-in role sees. */
  permission?: string;
  /** Secondary item: hidden under a "More" toggle by default so a newcomer sees
   * only the essentials first (P2 audit: navigation overload). */
  advanced?: boolean;
  /** GEMS item: shown only to someone holding one of these GEMS permissions
   * (granted per person, see src/lib/gems/permissions.ts), and hidden until
   * those have loaded, since most users hold none. */
  gemsPermissions?: string[];
}

interface NavSection {
  header?: string;
  items: NavItem[];
  roles: Role[];
  /** Optional slightly-tinted background to visually separate the role group. */
  bgClass?: string;
}

const navSections: NavSection[] = [
  {
    items: [
      { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
      { label: "Help & Manuals", href: "/help", icon: HelpCircle },
    ],
    roles: ["learner", "manager", "instructor", "admin", "super_admin"],
  },
  {
    header: "Learning",
    items: [
      {
        label: "Catalog",
        href: "/learn/catalog",
        icon: BookOpen,
        featureKey: "courses",
        matchPrefixes: ["/learn/marketplace", "/shop"],
      },
      {
        label: "My Courses",
        href: "/learn/my-courses",
        icon: Library,
        featureKey: "courses",
        matchPrefixes: ["/learn/transcript"],
      },
      { label: "My Classes", href: "/learn/classes", icon: CalendarDays, featureKey: "classes" },
      { label: "Learning Paths", href: "/learn/paths", icon: Route, featureKey: "learning_paths" },
      { label: "Certifications", href: "/learn/certifications", icon: Award, featureKey: "certifications" },
      // Secondary learner items — kept behind "More" so the essentials (find a
      // course, see my courses, paths, certifications) aren't buried (P2 audit).
      { label: "Webinars", href: "/learn/ilt-sessions", icon: CalendarDays, featureKey: "ilt_sessions", advanced: true },
      { label: "Achievements", href: "/learn/achievements", icon: Trophy, featureKey: "gamification", advanced: true },
      { label: "Documents", href: "/learn/documents", icon: FolderOpen, featureKey: "documents", advanced: true },
      { label: "Knowledge Base", href: "/learn/knowledge-base", icon: BookMarked, featureKey: "knowledge_base", advanced: true },
      { label: "Microlearning", href: "/learn/microlearning", icon: Puzzle, featureKey: "microlearning", advanced: true },
      { label: "360 Feedback", href: "/learn/feedback", icon: MessagesSquare, featureKey: "feedback_360", advanced: true },
      { label: "Observations", href: "/learn/observations", icon: Eye, featureKey: "observations", advanced: true },
      { label: "Evaluations", href: "/learn/evaluations", icon: ClipboardCheck, featureKey: "evaluations", advanced: true },
      { label: "Nudges", href: "/learn/nudges", icon: Zap, featureKey: "nudges", advanced: true },
    ],
    roles: ["learner", "manager", "admin", "super_admin"],
  },
  {
    // §2.8: the messaging surfaces live together instead of being scattered
    // through the Learning list.
    header: "Community",
    items: [
      { label: "Discussions", href: "/learn/discussions", icon: MessageSquare, featureKey: "social_learning" },
      { label: "Messages", href: "/learn/messages", icon: Mail, featureKey: "social_learning" },
      { label: "AI Chat", href: "/learn/chat", icon: Bot, featureKey: "ai_chat" },
      { label: "Mentorship", href: "/learn/mentorship", icon: Heart, featureKey: "mentorship" },
    ],
    roles: ["learner", "manager", "admin", "super_admin"],
  },
  {
    // Instructors don't see the Learning or Administration sections, so this
    // section carries their day-to-day links. Admins reach the same pages via
    // the Administration sections, which keeps the sidebar free of duplicates.
    header: "Instructor",
    items: [
      { label: "My Classes", href: "/instructor/classes", icon: GraduationCap },
      { label: "My Bio", href: "/instructor/bio", icon: User },
      { label: "My Certifications", href: "/instructor/certifications", icon: Medal },
      { label: "Nudges", href: "/admin/nudges", icon: Zap, featureKey: "nudges" },
      { label: "Messages", href: "/learn/messages", icon: Mail, featureKey: "social_learning" },
      { label: "Documents", href: "/admin/documents", icon: FolderOpen },
      { label: "Knowledge Base", href: "/admin/knowledge-base", icon: BookMarked },
    ],
    roles: ["instructor"],
    bgClass: "bg-gray-500/5",
  },
  {
    header: "Management",
    items: [
      { label: "My Team", href: "/manager/team", icon: Users, permission: "users.view" },
      { label: "Approvals", href: "/manager/approvals", icon: CheckSquare, permission: "enrollments.manage" },
      { label: "Assignments", href: "/manager/assignments", icon: ClipboardList, permission: "enrollments.manage" },
      { label: "Compliance", href: "/manager/compliance", icon: ShieldCheck, permission: "compliance.view" },
      { label: "Team Skills", href: "/manager/skills", icon: BarChart3, permission: "reports.view" },
      { label: "Team Analytics", href: "/manager/analytics", icon: TrendingUp, permission: "reports.view" },
      { label: "Team Reports", href: "/manager/reports", icon: PieChart, permission: "reports.view" },
      { label: "Nudges", href: "/manager/nudges", icon: Zap, featureKey: "nudges" },
    ],
    roles: ["manager", "admin", "super_admin"],
    bgClass: "bg-gray-500/5",
  },
  {
    header: "Admin · People & Courses",
    items: [
      { label: "Users", href: "/admin/users", icon: UserCog, permission: "users.view" },
      { label: "Roles & Permissions", href: "/admin/settings/roles", icon: ShieldCheck, permission: "users.manage" },
      { label: "Organizations", href: "/admin/organizations", icon: Building2, permission: "users.manage" },
      { label: "Courses", href: "/admin/courses", icon: GraduationCap, featureKey: "courses", permission: "courses.view" },
      {
        label: "Sessions & Webinars",
        href: "/admin/ilt-sessions",
        icon: CalendarDays,
        featureKey: "ilt_sessions",
        matchPrefixes: ["/admin/classes", "/admin/training-events", "/admin/shared-webinars"],
        permission: "courses.view",
      },
      { label: "Learning Paths", href: "/admin/paths", icon: GitBranch, featureKey: "learning_paths", permission: "courses.view" },
      { label: "Assessments", href: "/admin/assessments", icon: FileQuestion, featureKey: "assessments", permission: "courses.view" },
      { label: "Exam Results", href: "/admin/assessments/results", icon: ClipboardCheck, featureKey: "assessments", permission: "courses.view" },
      { label: "Exam Grading", href: "/admin/assessments/grading", icon: CheckSquare, featureKey: "assessments", permission: "courses.edit" },
      { label: "Certifications", href: "/admin/certifications", icon: Medal, featureKey: "certifications", permission: "certifications.manage" },
      { label: "Instructor Certifications", href: "/admin/instructor-certifications", icon: ShieldCheck, permission: "certifications.manage" },
    ],
    roles: ["admin", "super_admin"],
    bgClass: "bg-[var(--brand-sidebar-active-bg,#F1F7E4)]/50",
  },
  {
    header: "Admin · Governance",
    items: [
      { label: "Compliance", href: "/admin/compliance", icon: Scale, permission: "compliance.view" },
      { label: "Approvals", href: "/admin/approvals", icon: CheckSquare, permission: "enrollments.manage" },
      { label: "Skills", href: "/admin/skills", icon: Sparkles },
      {
        label: "Analytics & Reports",
        href: "/admin/reports",
        icon: PieChart,
        matchPrefixes: [
          "/admin/dashboard",
          "/admin/scheduled-reports",
          "/admin/evaluations/insights",
          "/admin/analytics",
        ],
        permission: "reports.view",
      },
      { label: "Workflows", href: "/admin/workflows", icon: Workflow, permission: "settings.manage" },
      { label: "Email Settings", href: "/admin/settings/email", icon: Mail, permission: "settings.manage" },
      { label: "Error Log", href: "/admin/settings/error-log", icon: Bug, permission: "settings.manage" },
    ],
    roles: ["admin", "super_admin"],
    bgClass: "bg-[var(--brand-sidebar-active-bg,#F1F7E4)]/50",
  },
  {
    header: "Admin · Engagement",
    items: [
      { label: "Documents", href: "/admin/documents", icon: FolderOpen },
      { label: "Knowledge Base", href: "/admin/knowledge-base", icon: BookMarked },
      { label: "Gamification", href: "/admin/gamification", icon: Gamepad2, featureKey: "gamification" },
      { label: "360 Feedback", href: "/admin/feedback", icon: MessagesSquare, featureKey: "feedback_360" },
      { label: "Mentorship", href: "/admin/mentorship", icon: Heart, featureKey: "mentorship" },
      { label: "Observations", href: "/admin/observations", icon: Eye, featureKey: "observations" },
      { label: "Evaluations", href: "/admin/evaluations", icon: ClipboardCheck, featureKey: "evaluations" },
      { label: "Ratings", href: "/admin/ratings", icon: Trophy, featureKey: "course_ratings" },
      { label: "Microlearning", href: "/admin/microlearning", icon: Puzzle, featureKey: "microlearning" },
      { label: "Nudges", href: "/admin/nudges", icon: Zap, featureKey: "nudges" },
    ],
    roles: ["admin", "super_admin"],
    bgClass: "bg-[var(--brand-sidebar-active-bg,#F1F7E4)]/50",
  },
  {
    // GEMS (training event management). Access is granted per person, not by
    // role, so the section is open to every staff role and each item is
    // filtered by the user's GEMS permissions.
    header: "GEMS",
    items: [
      {
        label: "Training Events",
        // /gems sends each person to the first GEMS page they may open.
        href: "/gems",
        icon: Briefcase,
        gemsPermissions: ["gems.schedule", "gems.finance.view", "gems.admin"],
      },
    ],
    roles: ["manager", "instructor", "admin", "super_admin"],
    bgClass: "bg-gray-500/5",
  },
  {
    // Selling and sourcing content — reserved for gC / GGS Super Admins.
    header: "Commerce",
    items: [
      { label: "Storefronts", href: "/admin/storefronts", icon: Store },
      { label: "eCommerce", href: "/admin/ecommerce", icon: ShoppingCart },
      { label: "Coupons", href: "/admin/ecommerce/coupons", icon: BadgePercent },
      { label: "Content Providers", href: "/admin/marketplace", icon: ShoppingBag },
      { label: "Catalog Import", href: "/admin/catalog-import", icon: FileText },
    ],
    roles: ["super_admin"],
    bgClass: "bg-[#F0A800]/10",
  },
  {
    // Platform administration — reserved for gC / GGS Super Admins. These manage
    // cross-organization concerns and are hidden from client Admins.
    header: "Platform",
    items: [
      { label: "Tenants", href: "/admin/tenants", icon: Globe },
      { label: "AI Course Creator", href: "/admin/courses/ai-create", icon: Wand2 },
      { label: "xAPI / LRS", href: "/admin/settings/xapi", icon: Network },
      { label: "SSO", href: "/admin/settings/sso", icon: KeyRound },
      { label: "HRIS Integration", href: "/admin/settings/integrations/hris", icon: Link2 },
      { label: "Teams", href: "/admin/settings/integrations/teams", icon: MessageSquareMore },
    ],
    roles: ["super_admin"],
    bgClass: "bg-[#F0A800]/10",
  },
  // Settings always sits at the very bottom of the sidebar.
  {
    items: [{ label: "Settings", href: "/admin/settings", icon: Settings, permission: "settings.manage" }],
    roles: ["admin", "super_admin"],
  },
];

const COLLAPSED_SECTIONS_KEY = "lms:sidebar:collapsed-sections";
const MORE_EXPANDED_KEY = "lms:sidebar:more-expanded";

interface SidebarProps {
  collapsed: boolean;
  /** When omitted (e.g. in the mobile overlay) the collapse toggle is hidden. */
  onToggle?: () => void;
}

export default function Sidebar({ collapsed, onToggle }: SidebarProps) {
  const pathname = usePathname();
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const [moreExpanded, setMoreExpanded] = useState<Record<string, boolean>>({});
  const [enabledFeatures, setEnabledFeatures] = useState<Record<string, boolean> | null>(null);

  const { user, permissions, hasPermission } = useAuth();
  const gemsPermissions = useGemsPermissions();
  const locale = useLocale();
  const branding = useBrandingStore((s) => s.config);
  const currentRole: Role = (user?.role as Role) ?? "learner";

  // Restore per-section collapse + "More" preferences
  useEffect(() => {
    try {
      const stored = localStorage.getItem(COLLAPSED_SECTIONS_KEY);
      if (stored) setCollapsedSections(JSON.parse(stored));
      const more = localStorage.getItem(MORE_EXPANDED_KEY);
      if (more) setMoreExpanded(JSON.parse(more));
    } catch {
      // Ignore corrupt/unavailable storage
    }
  }, []);

  const toggleSection = (header: string) =>
    setCollapsedSections((prev) => {
      const next = { ...prev, [header]: !prev[header] };
      try {
        localStorage.setItem(COLLAPSED_SECTIONS_KEY, JSON.stringify(next));
      } catch {
        // Ignore unavailable storage
      }
      return next;
    });

  const toggleMore = (header: string) =>
    setMoreExpanded((prev) => {
      const next = { ...prev, [header]: !prev[header] };
      try {
        localStorage.setItem(MORE_EXPANDED_KEY, JSON.stringify(next));
      } catch {
        // Ignore unavailable storage
      }
      return next;
    });

  // Load the effective feature flags for the current user (resolved against
  // their tenant, falling back to platform defaults).
  useEffect(() => {
    async function loadFeatures() {
      try {
        const res = await fetch("/api/features");
        if (res.ok) {
          const data = await res.json();
          setEnabledFeatures(data.features || {});
        }
      } catch {
        // Default to all enabled if features can't be loaded
      }
    }
    loadFeatures();
  }, []);

  // Close user menu when clicking outside
  useEffect(() => {
    if (!userMenuOpen) return;
    const handler = (e: MouseEvent) => {
      if (!(e.target as Element).closest('[data-user-menu]')) setUserMenuOpen(false);
    };
    document.addEventListener('click', handler);
    return () => document.removeEventListener('click', handler);
  }, [userMenuOpen]);

  const initials = user
    ? `${(user.first_name || "?")[0]}${(user.last_name || "?")[0]}`
    : "?";

  const filteredSections = useMemo(
    () =>
      navSections
        .filter((section) => section.roles.includes(currentRole))
        .map((section) => ({
          ...section,
          items: section.items.filter((item) => {
            // Permission gate: hide items the user's effective permission set
            // doesn't include. Built-in roles carry their base-role defaults, so
            // this only narrows the nav for custom (restricted) roles. Skip while
            // permissions are still loading (empty) to avoid a flash of missing
            // items for legitimate users.
            if (item.permission && permissions.length > 0 && !hasPermission(item.permission)) return false;
            if (item.gemsPermissions && !item.gemsPermissions.some((p) => (gemsPermissions ?? []).includes(p as never))) {
              return false;
            }
            // If no featureKey, always show
            if (!item.featureKey) return true;
            // If features haven't loaded yet, show everything (avoid flash of missing items)
            if (!enabledFeatures) return true;
            // Check if the feature is enabled (default to true if not explicitly disabled)
            return enabledFeatures[item.featureKey] !== false;
          }),
        }))
        .filter((section) => section.items.length > 0),
    [currentRole, enabledFeatures, permissions, hasPermission, gemsPermissions]
  );

  // Highlight only the most specific match so parent routes (e.g. /admin/settings)
  // don't light up alongside their children (e.g. /admin/settings/sso).
  const activeHref = useMemo(() => {
    let best = "";
    let bestLength = 0;
    for (const section of filteredSections) {
      for (const item of section.items) {
        const prefixes = [item.href, ...(item.matchPrefixes ?? [])];
        for (const prefix of prefixes) {
          const matches = pathname === prefix || pathname.startsWith(prefix + "/");
          if (matches && prefix.length > bestLength) {
            best = item.href;
            bestLength = prefix.length;
          }
        }
      }
    }
    return best;
  }, [filteredSections, pathname]);

  return (
    <aside
      aria-label="Main navigation"
      className={cn(
        "flex h-full flex-col bg-[var(--brand-sidebar-bg,#FBFCFA)] text-[var(--brand-sidebar-text,#495057)] border-r border-[var(--brand-sidebar-border,#DEE2E6)] transition-all duration-300",
        collapsed ? "w-[68px]" : "w-64"
      )}
    >
      {/* Logo — tenant logo/name when branded, LearnHub default otherwise */}
      <div className="flex h-16 items-center border-b border-[var(--brand-sidebar-border,#DEE2E6)] bg-white px-3">
        {branding.logoUrl ? (
          <img
            src={branding.logoUrl}
            alt={branding.portalName}
            className={cn("shrink-0 object-contain", collapsed ? "h-9 w-9" : "h-9 w-auto max-w-full")}
          />
        ) : collapsed ? (
          <img src="/learnhub-icon.svg" alt={branding.portalName} className="h-9 w-9 shrink-0" />
        ) : (
          <img src="/learnhub-logo.svg" alt={branding.portalName} className="h-9 w-auto" />
        )}
      </div>

      {/* Navigation */}
      <nav aria-label="Primary" className="flex-1 space-y-1 overflow-y-auto px-2 py-4">
        {filteredSections.map((section, sectionIdx) => {
          // Sections with a header are collapsible when the sidebar is expanded.
          const isCollapsible = !!section.header && !collapsed;
          const isSectionCollapsed = isCollapsible && !!collapsedSections[section.header!];

          return (
          <div
            key={section.header ?? sectionIdx}
            role="group"
            aria-label={section.header || "Main"}
            className={cn(
              section.header && !collapsed && "mt-3 rounded-lg px-1 py-1",
              section.header && !collapsed && section.bgClass
            )}
          >
            {section.header && !collapsed && (
              <button
                type="button"
                onClick={() => toggleSection(section.header!)}
                aria-expanded={!isSectionCollapsed}
                className="flex w-full items-center justify-between rounded-md px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--brand-sidebar-muted,#6C757D)] transition-colors hover:text-[var(--brand-sidebar-active-text,#49641D)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary,#91C53C)] focus:ring-offset-2 focus:ring-offset-[var(--brand-sidebar-bg,#FBFCFA)]"
              >
                <span>{section.header}</span>
                {isSectionCollapsed ? (
                  <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
              </button>
            )}
            {section.header && collapsed && (
              <div className="my-3 border-t border-[var(--brand-sidebar-border,#DEE2E6)]" aria-hidden="true" />
            )}
            {!isSectionCollapsed && (() => {
              // Split primary vs. "More" (advanced) items. When the sidebar is
              // icon-collapsed there's no room for a toggle, so show everything.
              const advancedItems = section.items.filter((i) => i.advanced);
              const primaryItems = collapsed ? section.items : section.items.filter((i) => !i.advanced);
              const sectionKey = section.header ?? `s${sectionIdx}`;
              const hasMore = !collapsed && advancedItems.length > 0;
              // Auto-open when the current page is an advanced item, so a direct
              // link still highlights correctly.
              const moreOpen =
                !!moreExpanded[sectionKey] || advancedItems.some((i) => i.href === activeHref);

              const renderItem = (item: NavItem) => {
                const Icon = item.icon;
                const isActive = item.href === activeHref;
                // Surface the plain-language help description as a tooltip on the
                // label a newcomer reads first (P2 audit); fall back to the label
                // when icon-collapsed.
                const tooltip = collapsed ? item.label : helpDescriptionForHref(item.href);
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      title={tooltip || undefined}
                      aria-label={collapsed ? item.label : undefined}
                      aria-current={isActive ? "page" : undefined}
                      className={cn(
                        "group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                        "focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary,#91C53C)] focus:ring-offset-2 focus:ring-offset-[var(--brand-sidebar-bg,#FBFCFA)]",
                        isActive
                          ? "bg-[var(--brand-sidebar-active-bg,#F1F7E4)] text-[var(--brand-sidebar-active-text,#49641D)]"
                          : "text-[var(--brand-sidebar-muted,#6C757D)] hover:bg-[var(--brand-sidebar-active-bg,#F1F7E4)] hover:text-[var(--brand-sidebar-active-text,#49641D)]"
                      )}
                    >
                      <Icon
                        className={cn(
                          "h-5 w-5 shrink-0",
                          isActive ? "text-[var(--brand-sidebar-active-text,#49641D)]" : "text-[var(--brand-sidebar-muted,#6C757D)] group-hover:text-[var(--brand-sidebar-active-text,#49641D)]"
                        )}
                        aria-hidden="true"
                      />
                      {!collapsed && <span>{item.label}</span>}
                    </Link>
                  </li>
                );
              };

              return (
                <ul role="list" className="space-y-0.5">
                  {primaryItems.map(renderItem)}
                  {hasMore && moreOpen && advancedItems.map(renderItem)}
                  {hasMore && (
                    <li>
                      <button
                        type="button"
                        onClick={() => toggleMore(sectionKey)}
                        aria-expanded={moreOpen}
                        className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-[var(--brand-sidebar-muted,#6C757D)] transition-colors hover:bg-[var(--brand-sidebar-active-bg,#F1F7E4)] hover:text-[var(--brand-sidebar-active-text,#49641D)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary,#91C53C)] focus:ring-offset-2 focus:ring-offset-[var(--brand-sidebar-bg,#FBFCFA)]"
                      >
                        {moreOpen ? (
                          <ChevronDown className="h-5 w-5 shrink-0" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="h-5 w-5 shrink-0" aria-hidden="true" />
                        )}
                        <span>{moreOpen ? "Show less" : `More (${advancedItems.length})`}</span>
                      </button>
                    </li>
                  )}
                </ul>
              );
            })()}
          </div>
          );
        })}
      </nav>

      {/* User area */}
      <div className="border-t border-[var(--brand-sidebar-border,#DEE2E6)] p-3">
        <div className="relative" data-user-menu>
          <button
            onClick={() => setUserMenuOpen(!userMenuOpen)}
            aria-label={`User menu, ${user ? `${user.first_name} ${user.last_name}` : "User"}`}
            aria-expanded={userMenuOpen}
            aria-haspopup="true"
            className={cn(
              "flex w-full items-center gap-3 rounded-lg px-2 py-2 text-sm transition-colors hover:bg-[var(--brand-sidebar-active-bg,#F1F7E4)]",
              "focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary,#91C53C)] focus:ring-offset-2 focus:ring-offset-[var(--brand-sidebar-bg,#FBFCFA)]",
              collapsed && "justify-center"
            )}
          >
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--brand-primary,#91C53C)] text-xs font-bold text-white" aria-hidden="true">
              {initials}
            </div>
            {!collapsed && (
              <>
                <div className="flex-1 text-left">
                  <p className="text-sm font-medium text-[var(--brand-sidebar-text,#495057)]">
                    {user ? `${user.first_name} ${user.last_name}` : "Loading..."}
                  </p>
                  <p className="text-xs text-[var(--brand-sidebar-muted,#6C757D)]">
                    {roleLabel(currentRole)}
                  </p>
                </div>
                <ChevronDown className="h-4 w-4 text-[var(--brand-sidebar-muted,#6C757D)]" aria-hidden="true" />
              </>
            )}
          </button>

          {userMenuOpen && (
            <div
              className="absolute bottom-full left-0 mb-2 w-48 rounded-lg border border-[var(--brand-sidebar-border,#DEE2E6)] bg-white py-1 shadow-xl"
              role="menu"
              aria-label="User menu"
            >
              <Link
                href="/profile"
                onClick={() => setUserMenuOpen(false)}
                className="flex items-center gap-2 px-4 py-2 text-sm text-[var(--brand-sidebar-text,#495057)] hover:bg-[var(--brand-sidebar-active-bg,#F1F7E4)] hover:text-[var(--brand-sidebar-active-text,#49641D)] focus:bg-[var(--brand-sidebar-active-bg,#F1F7E4)] focus:text-[var(--brand-sidebar-active-text,#49641D)] focus:outline-none"
                role="menuitem"
              >
                <User className="h-4 w-4" aria-hidden="true" />
                Profile
              </Link>
              <button
                onClick={async () => {
                  setUserMenuOpen(false);
                  const supabase = createClient();
                  await supabase.auth.signOut();
                  window.location.href = "/login";
                }}
                className="flex w-full items-center gap-2 px-4 py-2 text-sm text-[var(--brand-sidebar-text,#495057)] hover:bg-[var(--brand-sidebar-active-bg,#F1F7E4)] hover:text-[var(--brand-sidebar-active-text,#49641D)] focus:bg-[var(--brand-sidebar-active-bg,#F1F7E4)] focus:text-[var(--brand-sidebar-active-text,#49641D)] focus:outline-none"
                role="menuitem"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                Logout
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Language selector */}
      <div className="border-t border-[var(--brand-sidebar-border,#DEE2E6)] px-3 py-2">
        <LanguageSelector currentLocale={locale} compact={collapsed} />
      </div>

      {/* Collapse toggle */}
      {onToggle && (
        <div className="border-t border-[var(--brand-sidebar-border,#DEE2E6)] p-3">
          <button
            onClick={onToggle}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="flex w-full items-center justify-center rounded-lg p-2 text-[var(--brand-sidebar-muted,#6C757D)] transition-colors hover:bg-[var(--brand-sidebar-active-bg,#F1F7E4)] hover:text-[var(--brand-sidebar-active-text,#49641D)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary,#91C53C)] focus:ring-offset-2 focus:ring-offset-[var(--brand-sidebar-bg,#FBFCFA)]"
          >
            {collapsed ? (
              <ChevronRight className="h-5 w-5" aria-hidden="true" />
            ) : (
              <ChevronLeft className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      )}
    </aside>
  );
}
