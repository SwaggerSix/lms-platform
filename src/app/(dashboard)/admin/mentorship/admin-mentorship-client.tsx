"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { ClipboardList, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import DataTable, { type DataTableColumn } from "@/components/ui/data-table";
import ProgramsPanel, { type PanelProgram } from "@/components/mentorship/programs-panel";
import MatchStatusActions from "@/components/mentorship/match-status-actions";
import { MATCH_STATUS_LABELS, type MatchStatus } from "@/lib/mentorship/program-report";

interface Stats {
  totalMentors: number;
  activeMentors: number;
  availableMentors: number;
  totalRequests: number;
  pendingRequests: number;
  activeRequests: number;
  inactiveRequests: number;
  completedRequests: number;
  totalSessions: number;
  completedSessions: number;
  avgRating: string;
  totalActiveMentees: number;
}

interface AdminMentorshipClientProps {
  stats: Stats;
  outcomes: {
    avgTimeToMatchDays: string | null;
    completionRatePct: number | null;
    goalsMetPct: number | null;
    wouldRecommendPct: number | null;
    engagementPct: number | null;
    engagedActive: number;
    activeCount: number;
    sessionsLast90d: number;
  };
  recentRequests: any[];
  mentors: any[];
  users: any[];
  circles: any[];
  programs: PanelProgram[];
  /** Admins and super admins: programs, and pausing or ending a match. */
  canManagePrograms: boolean;
}

export default function AdminMentorshipClient({
  stats,
  outcomes,
  recentRequests,
  mentors,
  users,
  circles: initialCircles,
  programs,
  canManagePrograms,
}: AdminMentorshipClientProps) {
  const router = useRouter();
  const [filter, setFilter] = useState<string>("all");
  const [mentorList, setMentorList] = useState<any[]>(mentors);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // Assign-mentor dialog state
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignMentorId, setAssignMentorId] = useState("");
  const [assignMenteeId, setAssignMenteeId] = useState("");
  const [assignGoals, setAssignGoals] = useState("");
  const [assignProgramId, setAssignProgramId] = useState("");
  const [movingId, setMovingId] = useState<string | null>(null);
  const [assignType, setAssignType] = useState<"traditional" | "reverse" | "peer">("traditional");
  const [assigning, setAssigning] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);

  // Circles state
  const [circles, setCircles] = useState<any[]>(initialCircles);

  // Keep local state in sync after router.refresh() so newly-created circles
  // and freshly-toggled mentors appear without a full reload.
  useEffect(() => {
    setCircles(initialCircles);
  }, [initialCircles]);
  useEffect(() => {
    setMentorList(mentors);
  }, [mentors]);
  const [circleOpen, setCircleOpen] = useState(false);
  const [circleName, setCircleName] = useState("");
  const [circleMentorId, setCircleMentorId] = useState("");
  const [circleDescription, setCircleDescription] = useState("");
  const [circleMaxMembers, setCircleMaxMembers] = useState(6);
  const [circleSaving, setCircleSaving] = useState(false);
  const [circleError, setCircleError] = useState<string | null>(null);
  const [addMemberCircleId, setAddMemberCircleId] = useState<string | null>(null);
  const [addMemberMenteeId, setAddMemberMenteeId] = useState("");

  function resetCircleForm() {
    setCircleOpen(false);
    setCircleName("");
    setCircleMentorId("");
    setCircleDescription("");
    setCircleMaxMembers(6);
    setCircleError(null);
  }

  async function submitCircle() {
    if (!circleName.trim() || !circleMentorId) {
      setCircleError("Name and mentor are required.");
      return;
    }
    setCircleSaving(true);
    setCircleError(null);
    try {
      const res = await fetch("/api/mentorship/circles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: circleName.trim(),
          mentor_id: circleMentorId,
          description: circleDescription.trim() || null,
          max_members: circleMaxMembers,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create circle");
      resetCircleForm();
      router.refresh();
    } catch (err: any) {
      setCircleError(err.message);
    } finally {
      setCircleSaving(false);
    }
  }

  async function addCircleMember(circleId: string, menteeId: string) {
    if (!menteeId) return;
    try {
      const res = await fetch(`/api/mentorship/circles/${circleId}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mentee_id: menteeId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to add member");
      setAddMemberCircleId(null);
      setAddMemberMenteeId("");
      router.refresh();
    } catch (err: any) {
      alert(err.message);
    }
  }

  async function removeCircleMember(circleId: string, menteeId: string) {
    if (!confirm("Remove this mentee from the circle?")) return;
    setCircles((prev) =>
      prev.map((c: any) =>
        c.id === circleId ? { ...c, members: (c.members ?? []).filter((m: any) => m.mentee_id !== menteeId) } : c
      )
    );
    try {
      const res = await fetch(`/api/mentorship/circles/${circleId}/members?mentee_id=${menteeId}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error();
    } catch {
      alert("Failed to remove member.");
      router.refresh();
    }
  }

  // Mentors that can still take a mentee
  const assignableMentors = mentorList.filter(
    (m: any) => m.is_active && (m.current_mentee_count ?? 0) < (m.max_mentees ?? 0) && m.availability !== "unavailable"
  );

  function userName(u: any) {
    const name = `${u?.first_name ?? ""} ${u?.last_name ?? ""}`.trim();
    return name || u?.email || "Unknown";
  }

  function resetAssign() {
    setAssignOpen(false);
    setAssignMentorId("");
    setAssignMenteeId("");
    setAssignGoals("");
    setAssignProgramId("");
    setAssignError(null);
  }

  // Put an existing match under a program (or take it out), so it shows on
  // that program's report.
  async function setMatchProgram(requestId: string, programId: string) {
    setMovingId(requestId);
    try {
      const res = await fetch(`/api/mentorship/requests/${requestId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ program_id: programId || null }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to change the program");
      }
      router.refresh();
    } catch (err: any) {
      alert(err.message);
    } finally {
      setMovingId(null);
    }
  }

  async function submitAssign() {
    if (!assignMentorId || !assignMenteeId) {
      setAssignError("Please choose both a mentor and a mentee.");
      return;
    }
    setAssigning(true);
    setAssignError(null);
    try {
      const res = await fetch("/api/mentorship/assign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mentor_id: assignMentorId,
          mentee_id: assignMenteeId,
          goals: assignGoals,
          mentorship_type: assignType,
          program_id: assignProgramId || undefined,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to assign mentor");
      }
      resetAssign();
      router.refresh();
    } catch (err: any) {
      setAssignError(err.message);
    } finally {
      setAssigning(false);
    }
  }

  async function toggleActive(id: string, current: boolean) {
    setTogglingId(id);
    // Optimistic update
    setMentorList((prev) => prev.map((m) => (m.id === id ? { ...m, is_active: !current } : m)));
    try {
      const res = await fetch(`/api/mentorship/profiles/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_active: !current }),
      });
      if (!res.ok) throw new Error("Request failed");
    } catch {
      // Revert on failure
      setMentorList((prev) => prev.map((m) => (m.id === id ? { ...m, is_active: current } : m)));
      alert("Failed to update mentor status. Please try again.");
    } finally {
      setTogglingId(null);
    }
  }

  const filtered =
    filter === "all"
      ? recentRequests
      : recentRequests.filter((r: any) => r.status === filter);

  const statusColors: Record<string, string> = {
    pending: "bg-yellow-100 text-yellow-700",
    matched: "bg-blue-100 text-blue-700",
    active: "bg-green-100 text-green-700",
    inactive: "bg-amber-100 text-amber-800",
    terminated: "bg-red-100 text-red-700",
    completed: "bg-gray-100 text-gray-600",
    cancelled: "bg-red-100 text-red-700",
  };
  const statusLabel = (status: string) => MATCH_STATUS_LABELS[status as MatchStatus] ?? status;

  const mentorColumns: DataTableColumn<any>[] = [
    {
      key: "mentor",
      header: "Mentor",
      sortValue: (mentor) => userName(mentor.user).toLowerCase(),
      render: (mentor) => (
        <div>
          <p className="text-sm font-medium text-gray-900">
            {mentor.user?.first_name} {mentor.user?.last_name}
          </p>
          <p className="text-xs text-gray-500">{mentor.user?.job_title || mentor.user?.email}</p>
        </div>
      ),
    },
    {
      key: "expertise",
      header: "Expertise",
      render: (mentor) => {
        const expertise: string[] = Array.isArray(mentor.expertise_areas) ? mentor.expertise_areas : [];
        return (
          <div className="flex flex-wrap gap-1 max-w-[260px]">
            {expertise.length > 0 ? (
              expertise.slice(0, 4).map((area, i) => (
                <span key={i} className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">
                  {area}
                </span>
              ))
            ) : (
              <span className="text-xs text-gray-500">-</span>
            )}
            {expertise.length > 4 && (
              <span className="text-xs text-gray-500">+{expertise.length - 4}</span>
            )}
          </div>
        );
      },
    },
    {
      key: "availability",
      header: "Availability",
      className: "text-center",
      render: (mentor) => (
        <span className="text-xs text-gray-600 capitalize">{mentor.availability || "-"}</span>
      ),
    },
    {
      key: "mentees",
      header: "Mentees",
      className: "text-center",
      sortValue: (mentor) => mentor.current_mentee_count ?? 0,
      render: (mentor) => (
        <span className="text-sm text-gray-600">
          {mentor.current_mentee_count ?? 0}
          {mentor.max_mentees ? ` / ${mentor.max_mentees}` : ""}
        </span>
      ),
    },
    {
      key: "rating",
      header: "Rating",
      className: "text-center",
      sortValue: (mentor) => (mentor.rating ? parseFloat(mentor.rating) : null),
      render: (mentor) => (
        <span className="text-sm text-gray-600">
          {mentor.rating ? `${parseFloat(mentor.rating).toFixed(1)} (${mentor.total_reviews ?? 0})` : "-"}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      className: "text-center",
      render: (mentor) => (
        <span
          className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
            mentor.is_active ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"
          }`}
        >
          {mentor.is_active ? "Active" : "Inactive"}
        </span>
      ),
    },
    {
      key: "action",
      header: <span className="sr-only">Action</span>,
      className: "text-right",
      render: (mentor) => (
        <Button
          variant="outline"
          size="sm"
          onClick={() => toggleActive(mentor.id, mentor.is_active)}
          disabled={togglingId === mentor.id}
        >
          {mentor.is_active ? "Deactivate" : "Activate"}
        </Button>
      ),
    },
  ];

  const requestColumns: DataTableColumn<any>[] = [
    {
      key: "mentee",
      header: "Mentee",
      sortValue: (req) => userName(req.mentee).toLowerCase(),
      render: (req) => (
        <div>
          <p className="text-sm font-medium text-gray-900">
            {req.mentee?.first_name} {req.mentee?.last_name}
          </p>
          <p className="text-xs text-gray-500">{req.mentee?.email}</p>
        </div>
      ),
    },
    {
      key: "mentor",
      header: "Mentor",
      render: (req) =>
        req.mentor ? (
          <div>
            <p className="text-sm font-medium text-gray-900">
              {req.mentor.first_name} {req.mentor.last_name}
            </p>
            <p className="text-xs text-gray-500">{req.mentor.email}</p>
          </div>
        ) : (
          <span className="text-xs text-gray-500">Unmatched</span>
        ),
    },
    {
      key: "status",
      header: "Status",
      className: "text-center",
      render: (req) => (
        <span
          className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
            statusColors[req.status] ?? "bg-gray-100 text-gray-600"
          }`}
        >
          {statusLabel(req.status)}
        </span>
      ),
    },
    ...(canManagePrograms && programs.length > 0
      ? [
          {
            key: "program",
            header: "Program",
            render: (req: any) => (
              <select
                value={req.program_id ?? ""}
                onChange={(e) => setMatchProgram(req.id, e.target.value)}
                disabled={movingId === req.id}
                aria-label={`Program for ${userName(req.mentee)}`}
                className="max-w-[11rem] rounded-lg border border-gray-300 px-2 py-1 text-xs focus:border-primary-500 focus:ring-1 focus:ring-primary-500"
              >
                <option value="">None</option>
                {programs.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            ),
          } as DataTableColumn<any>,
        ]
      : []),
    {
      key: "score",
      header: "Match Score",
      className: "text-center",
      sortValue: (req) => (req.match_score ? parseFloat(req.match_score) : null),
      render: (req) =>
        req.match_score ? (
          <span className="text-sm font-medium text-primary-600">
            {parseFloat(req.match_score).toFixed(0)}%
          </span>
        ) : (
          <span className="text-xs text-gray-500">-</span>
        ),
    },
    {
      key: "goals",
      header: "Goals",
      render: (req) => (
        <p className="text-xs text-gray-500 max-w-[200px] truncate">{req.goals || "-"}</p>
      ),
    },
    {
      key: "created",
      header: "Created",
      className: "text-right",
      sortValue: (req) => req.created_at,
      render: (req) => (
        <span className="text-xs text-gray-500">{new Date(req.created_at).toLocaleDateString()}</span>
      ),
    },
    ...(canManagePrograms
      ? [
          {
            key: "actions",
            header: "Actions",
            className: "text-right",
            render: (req: any) => (
              <MatchStatusActions
                matchId={req.id}
                status={req.status}
                pairLabel={`${userName(req.mentee)} and ${req.mentor ? userName(req.mentor) : "no mentor yet"}`}
              />
            ),
          } as DataTableColumn<any>,
        ]
      : []),
  ];

  const statCards = [
    { label: "Active Mentors", value: stats.activeMentors, sub: `${stats.availableMentors} available`, color: "bg-primary-50 text-primary-700" },
    { label: "Active Mentorships", value: stats.activeRequests, sub: `${stats.pendingRequests} pending, ${stats.inactiveRequests} paused`, color: "bg-green-50 text-green-700" },
    { label: "Total Sessions", value: stats.totalSessions, sub: `${stats.completedSessions} completed`, color: "bg-blue-50 text-blue-700" },
    { label: "Avg Rating", value: stats.avgRating, sub: `${stats.totalActiveMentees} active mentees`, color: "bg-amber-50 text-amber-700" },
    { label: "Completed", value: stats.completedRequests, sub: `of ${stats.totalRequests} total`, color: "bg-purple-50 text-purple-700" },
  ];

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="mb-8 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Mentorship Administration</h1>
          <p className="mt-1 text-sm text-gray-500">
            Overview of all mentorship activity and management tools
          </p>
        </div>
        <Button onClick={() => setAssignOpen(true)} className="shrink-0">
          Assign Mentor
        </Button>
      </div>

      {/* Assign mentor modal */}
      {assignOpen && (
        <Modal
          isOpen
          onClose={resetAssign}
          title="Assign a Mentor"
          size="md"
          footer={
            <>
              <Button variant="outline" onClick={resetAssign} disabled={assigning}>
                Cancel
              </Button>
              <Button
                onClick={submitAssign}
                disabled={assigning || !assignMentorId || !assignMenteeId}
              >
                {assigning ? "Assigning..." : "Assign Mentor"}
              </Button>
            </>
          }
        >
            <p className="text-sm text-gray-500">
              Pair a mentee with an available mentor. This creates an active mentorship right away.
            </p>

            {assignError && (
              <div className="mt-4 rounded-lg bg-red-50 border border-red-200 p-3 text-sm text-red-700">
                {assignError}
              </div>
            )}

            <div className="mt-4 space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Mentor *</label>
                <select
                  value={assignMentorId}
                  onChange={(e) => setAssignMentorId(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:ring-1 focus:ring-primary-500"
                >
                  <option value="">Select a mentor...</option>
                  {assignableMentors.map((m: any) => {
                    const open = (m.max_mentees ?? 0) - (m.current_mentee_count ?? 0);
                    return (
                      <option key={m.id} value={m.user_id}>
                        {userName(m.user)} ({open} spot{open === 1 ? "" : "s"} open)
                      </option>
                    );
                  })}
                </select>
                {assignableMentors.length === 0 && (
                  <p className="mt-1 text-xs text-amber-600">
                    No mentors with open capacity. Activate a mentor or free up capacity first.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Mentee *</label>
                <select
                  value={assignMenteeId}
                  onChange={(e) => setAssignMenteeId(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:ring-1 focus:ring-primary-500"
                >
                  <option value="">Select a mentee...</option>
                  {users
                    .filter((u: any) => u.id !== assignMentorId)
                    .map((u: any) => (
                      <option key={u.id} value={u.id}>
                        {userName(u)} — {u.email}
                      </option>
                    ))}
                </select>
              </div>

              <div>
                {canManagePrograms && programs.length > 0 && (
                  <div className="mb-3">
                    <label htmlFor="assign-program" className="block text-sm font-medium text-gray-700 mb-1">
                      Program (optional)
                    </label>
                    <select
                      id="assign-program"
                      value={assignProgramId}
                      onChange={(e) => setAssignProgramId(e.target.value)}
                      className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:ring-1 focus:ring-primary-500"
                    >
                      <option value="">No program</option>
                      {programs.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <label className="block text-sm font-medium text-gray-700 mb-1">Mentorship type</label>
                <select
                  value={assignType}
                  onChange={(e) => setAssignType(e.target.value as "traditional" | "reverse" | "peer")}
                  className="mb-3 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:ring-1 focus:ring-primary-500"
                >
                  <option value="traditional">Traditional</option>
                  <option value="reverse">Reverse</option>
                  <option value="peer">Peer</option>
                </select>
                <label className="block text-sm font-medium text-gray-700 mb-1">Goals (optional)</label>
                <textarea
                  value={assignGoals}
                  onChange={(e) => setAssignGoals(e.target.value)}
                  rows={3}
                  placeholder="What should this mentorship focus on?"
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:ring-1 focus:ring-primary-500"
                />
              </div>
            </div>

        </Modal>
      )}

      {/* Stats grid */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5 mb-8">
        {statCards.map((card) => (
          <div
            key={card.label}
            className={`rounded-xl border border-gray-200 ${card.color} p-5`}
          >
            <p className="text-xs font-medium uppercase tracking-wider opacity-70">
              {card.label}
            </p>
            <p className="mt-1 text-2xl font-bold">{card.value}</p>
            <p className="mt-0.5 text-xs opacity-60">{card.sub}</p>
          </div>
        ))}
      </div>

      {canManagePrograms && <ProgramsPanel programs={programs} users={users} />}

      {/* Program Outcomes */}
      <div className="mb-8">
        <h2 className="text-sm font-semibold text-gray-900 mb-3">Program Outcomes</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-gray-200 bg-white p-5">
            <p className="text-xs font-medium uppercase tracking-wider text-gray-500">Avg time to match</p>
            <p className="mt-1 text-2xl font-bold text-gray-900">
              {outcomes.avgTimeToMatchDays !== null ? `${outcomes.avgTimeToMatchDays} days` : "—"}
            </p>
            <p className="mt-0.5 text-xs text-gray-500">From request to matched_at</p>
          </div>
          <div className="rounded-xl border border-gray-200 bg-white p-5">
            <p className="text-xs font-medium uppercase tracking-wider text-gray-500">Completion rate</p>
            <p className="mt-1 text-2xl font-bold text-gray-900">
              {outcomes.completionRatePct !== null ? `${outcomes.completionRatePct}%` : "—"}
            </p>
            <p className="mt-0.5 text-xs text-gray-500">Completed vs. cancelled</p>
          </div>
          <div className="rounded-xl border border-gray-200 bg-white p-5">
            <p className="text-xs font-medium uppercase tracking-wider text-gray-500">Goals met</p>
            <p className="mt-1 text-2xl font-bold text-gray-900">
              {outcomes.goalsMetPct !== null ? `${outcomes.goalsMetPct}%` : "—"}
            </p>
            <p className="mt-0.5 text-xs text-gray-500">Per exit reviews</p>
          </div>
          <div className="rounded-xl border border-gray-200 bg-white p-5">
            <p className="text-xs font-medium uppercase tracking-wider text-gray-500">Would recommend</p>
            <p className="mt-1 text-2xl font-bold text-gray-900">
              {outcomes.wouldRecommendPct !== null ? `${outcomes.wouldRecommendPct}%` : "—"}
            </p>
            <p className="mt-0.5 text-xs text-gray-500">Per exit reviews</p>
          </div>
          <div className="rounded-xl border border-gray-200 bg-white p-5">
            <p className="text-xs font-medium uppercase tracking-wider text-gray-500">Active engagement</p>
            <p className="mt-1 text-2xl font-bold text-gray-900">
              {outcomes.engagementPct !== null ? `${outcomes.engagementPct}%` : "—"}
            </p>
            <p className="mt-0.5 text-xs text-gray-500">
              {outcomes.engagedActive} of {outcomes.activeCount} active met in last 30d
            </p>
          </div>
          <div className="rounded-xl border border-gray-200 bg-white p-5">
            <p className="text-xs font-medium uppercase tracking-wider text-gray-500">Sessions (90d)</p>
            <p className="mt-1 text-2xl font-bold text-gray-900">{outcomes.sessionsLast90d}</p>
            <p className="mt-0.5 text-xs text-gray-500">Completed in the last 90 days</p>
          </div>
        </div>
      </div>

      {/* Mentors table */}
      <div className="mb-8 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-gray-900">Mentors</h2>
          <span className="text-xs text-gray-500">{mentorList.length} total</span>
        </div>
        <DataTable
          columns={mentorColumns}
          rows={mentorList}
          rowKey={(mentor) => mentor.id}
          ariaLabel="Mentors"
          emptyState={{
            icon: <Users className="h-10 w-10" aria-hidden="true" />,
            title: "No mentor profiles yet",
            description: "Mentors appear here once users create a profile",
          }}
        />
      </div>

      {/* Mentorship Circles */}
      <div className="mb-8 rounded-xl border border-gray-200 bg-white">
        <div className="flex items-center justify-between border-b border-gray-100 px-5 py-3">
          <div>
            <h2 className="text-sm font-semibold text-gray-900">Mentorship Circles</h2>
            <p className="text-xs text-gray-500 mt-0.5">One mentor leads a group of mentees.</p>
          </div>
          <Button size="sm" onClick={() => setCircleOpen(true)}>
            + New Circle
          </Button>
        </div>
        {circles.length === 0 ? (
          <div className="p-8 text-center text-sm text-gray-500">
            No circles yet. Create one to start a group mentorship.
          </div>
        ) : (
          <ul className="divide-y divide-gray-50">
            {circles.map((c: any) => {
              const mentor = c.mentor as any;
              const mentorName = `${mentor?.first_name ?? ""} ${mentor?.last_name ?? ""}`.trim() || mentor?.email || "—";
              const memberRows = (c.members ?? []) as any[];
              const full = memberRows.length >= (c.max_members ?? 0);
              return (
                <li key={c.id} className="px-5 py-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium text-gray-900">{c.name}</p>
                      <p className="text-xs text-gray-500">
                        Mentor: {mentorName} · {memberRows.length}/{c.max_members} members
                      </p>
                      {c.description && (
                        <p className="mt-1 text-xs text-gray-600">{c.description}</p>
                      )}
                    </div>
                    {!full && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setAddMemberCircleId(c.id)}
                        className="shrink-0"
                      >
                        + Add Member
                      </Button>
                    )}
                  </div>

                  {addMemberCircleId === c.id && (
                    <div className="mt-3 flex items-end gap-2 rounded-lg bg-gray-50 p-3">
                      <div className="flex-1">
                        <label className="block text-xs font-medium text-gray-700 mb-1">Mentee</label>
                        <select
                          value={addMemberMenteeId}
                          onChange={(e) => setAddMemberMenteeId(e.target.value)}
                          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:ring-1 focus:ring-primary-500"
                        >
                          <option value="">Select a mentee...</option>
                          {users
                            .filter((u: any) =>
                              u.id !== c.mentor_id &&
                              !memberRows.some((m: any) => m.mentee_id === u.id)
                            )
                            .map((u: any) => (
                              <option key={u.id} value={u.id}>
                                {`${u.first_name ?? ""} ${u.last_name ?? ""}`.trim() || u.email} — {u.email}
                              </option>
                            ))}
                        </select>
                      </div>
                      <Button
                        size="sm"
                        onClick={() => addCircleMember(c.id, addMemberMenteeId)}
                        disabled={!addMemberMenteeId}
                      >
                        Add
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => { setAddMemberCircleId(null); setAddMemberMenteeId(""); }}
                      >
                        Cancel
                      </Button>
                    </div>
                  )}

                  {memberRows.length > 0 && (
                    <ul className="mt-3 flex flex-wrap gap-2">
                      {memberRows.map((m: any) => {
                        const mn = m.mentee as any;
                        const name = `${mn?.first_name ?? ""} ${mn?.last_name ?? ""}`.trim() || mn?.email || "Mentee";
                        return (
                          <li key={m.mentee_id} className="inline-flex items-center gap-2 rounded-full bg-primary-50 pl-3 pr-2 py-0.5 text-xs text-primary-700">
                            <span>{name}</span>
                            <button
                              onClick={() => removeCircleMember(c.id, m.mentee_id)}
                              className="text-primary-500 hover:text-primary-700"
                              aria-label="Remove member"
                            >
                              ×
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Create-circle modal */}
      {circleOpen && (
        <Modal
          isOpen
          onClose={resetCircleForm}
          title="New Mentorship Circle"
          size="md"
          footer={
            <>
              <Button variant="outline" onClick={resetCircleForm} disabled={circleSaving}>
                Cancel
              </Button>
              <Button
                onClick={submitCircle}
                disabled={circleSaving || !circleName.trim() || !circleMentorId}
              >
                {circleSaving ? "Creating..." : "Create Circle"}
              </Button>
            </>
          }
        >
            {circleError && (
              <div className="mt-4 rounded-lg bg-red-50 border border-red-200 p-3 text-sm text-red-700">{circleError}</div>
            )}
            <div className="mt-4 space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Name *</label>
                <input
                  type="text"
                  value={circleName}
                  onChange={(e) => setCircleName(e.target.value)}
                  maxLength={200}
                  placeholder="e.g. Q1 Emerging Leaders"
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:ring-1 focus:ring-primary-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Mentor *</label>
                <select
                  value={circleMentorId}
                  onChange={(e) => setCircleMentorId(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:ring-1 focus:ring-primary-500"
                >
                  <option value="">Select a mentor...</option>
                  {mentorList
                    .filter((m: any) => m.is_active)
                    .map((m: any) => {
                      const u = m.user as any;
                      const name = `${u?.first_name ?? ""} ${u?.last_name ?? ""}`.trim() || u?.email || "—";
                      return <option key={m.id} value={m.user_id}>{name}</option>;
                    })}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Description (optional)</label>
                <textarea
                  value={circleDescription}
                  onChange={(e) => setCircleDescription(e.target.value)}
                  rows={2}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:ring-1 focus:ring-primary-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Max members</label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={circleMaxMembers}
                  onChange={(e) => setCircleMaxMembers(Number(e.target.value) || 6)}
                  className="w-32 rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:ring-1 focus:ring-primary-500"
                />
              </div>
            </div>
        </Modal>
      )}

      {/* Requests table */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-gray-900">All Mentorship Requests</h2>
          <div className="flex gap-1">
            {["all", "pending", "matched", "active", "inactive", "terminated", "completed", "cancelled"].map((s) => (
              <button
                key={s}
                onClick={() => setFilter(s)}
                aria-pressed={filter === s}
                className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                  filter === s
                    ? "bg-primary-100 text-primary-700"
                    : "text-gray-500 hover:bg-gray-100"
                }`}
              >
                {s === "all" ? "All" : statusLabel(s)}
              </button>
            ))}
          </div>
        </div>
        <DataTable
          columns={requestColumns}
          rows={filtered}
          rowKey={(req) => req.id}
          initialSort="-created"
          ariaLabel="Mentorship requests"
          emptyState={
            recentRequests.length === 0
              ? {
                  icon: <ClipboardList className="h-10 w-10" aria-hidden="true" />,
                  title: "No mentorship requests yet",
                  description: "Requests appear here when learners ask for a mentor",
                }
              : undefined
          }
        />
      </div>
    </div>
  );
}
