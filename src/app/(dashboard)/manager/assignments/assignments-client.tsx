"use client";

import { useState } from "react";
import {
  BookOpen,
  Plus,
  Search,
  Calendar,
  Clock,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Send,
  MoreHorizontal,
  ChevronDown,
  Trash2,
  CalendarPlus,
  Route,
  Award,
} from "lucide-react";
import { cn } from "@/utils/cn";
import { formatDate, formatPercent } from "@/utils/format";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Modal } from "@/components/ui/modal";
import { useToast } from "@/components/ui/toast";
import { PathThumbnail } from "@/components/paths/path-thumbnail";

export interface Assignment {
  id: string;
  courseName: string;
  assignedTo: string;
  assignedToUserId: string;
  assignedToAvatar: string;
  assignedDate: string;
  dueDate: string;
  status: "active" | "completed" | "overdue";
  progress: number;
  priority: "high" | "medium" | "low";
}

export interface Course {
  id: string;
  name: string;
  duration: string;
  category: string;
}

export interface TeamMemberOption {
  id: string;
  name: string;
}

export interface PathOption {
  id: string;
  name: string;
  thumbnailUrl: string | null;
  duration: string;
  courseCount: number;
}

export interface CertificationOption {
  id: string;
  name: string;
  /** Titles of the course(s) the certification needs, in order. */
  courses: string[];
}

interface CertOutcome {
  courseId: string;
  title: string;
  result: "enrolled" | "already" | "blocked" | "error";
  /** The new enrollment, when result is "enrolled". */
  enrollmentId?: string;
  reason?: string;
  waiting?: boolean;
}

interface AssignmentsClientProps {
  assignments: Assignment[];
  courses: Course[];
  teamMembers: TeamMemberOption[];
  paths: PathOption[];
  certifications?: CertificationOption[];
  /** The list is every learner the viewer may assign to (an admin), not just their direct reports. */
  anyone?: boolean;
}

const priorityStyles: Record<string, string> = {
  high: "bg-red-100 text-red-700",
  medium: "bg-amber-100 text-amber-700",
  low: "bg-gray-100 text-gray-600",
};

const statusStyles: Record<string, string> = {
  active: "bg-blue-100 text-blue-700",
  completed: "bg-green-100 text-green-700",
  overdue: "bg-red-100 text-red-700",
};

export default function AssignmentsClient({
  assignments,
  courses,
  teamMembers,
  paths,
  certifications = [],
  anyone = false,
}: AssignmentsClientProps) {
  const [memberSearch, setMemberSearch] = useState("");
  const shownMembers = teamMembers.filter((m) => m.name.toLowerCase().includes(memberSearch.trim().toLowerCase()));
  const [localAssignments, setLocalAssignments] = useState<Assignment[]>(assignments);
  const [activeTab, setActiveTab] = useState<"active" | "completed" | "overdue">("active");
  const [showModal, setShowModal] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedAssignments, setSelectedAssignments] = useState<string[]>([]);
  const [showBulkActions, setShowBulkActions] = useState(false);

  // Modal form state
  const [assignType, setAssignType] = useState<"course" | "path" | "certification">("course");
  const [certSearch, setCertSearch] = useState("");
  const [selectedCert, setSelectedCert] = useState<string>("");
  const [courseSearch, setCourseSearch] = useState("");
  const [selectedCourse, setSelectedCourse] = useState<string>("");
  const [pathSearch, setPathSearch] = useState("");
  const [selectedPath, setSelectedPath] = useState<string>("");
  const [selectedMembers, setSelectedMembers] = useState<string[]>([]);
  const [dueDate, setDueDate] = useState("");
  const [priority, setPriority] = useState<string>("medium");
  const [notes, setNotes] = useState("");

  const filteredAssignments = localAssignments.filter((a) => {
    const matchesTab = a.status === activeTab;
    const matchesSearch =
      a.courseName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      a.assignedTo.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesTab && matchesSearch;
  });

  const filteredCourses = courses.filter((c) =>
    c.name.toLowerCase().includes(courseSearch.toLowerCase())
  );

  const filteredPaths = paths.filter((p) =>
    p.name.toLowerCase().includes(pathSearch.toLowerCase())
  );

  const filteredCerts = certifications.filter((c) =>
    c.name.toLowerCase().includes(certSearch.toLowerCase())
  );
  // What is picked, whichever kind is being assigned.
  const selectedTarget =
    assignType === "path" ? selectedPath : assignType === "certification" ? selectedCert : selectedCourse;

  const tabCounts = {
    active: localAssignments.filter((a) => a.status === "active").length,
    completed: localAssignments.filter((a) => a.status === "completed").length,
    overdue: localAssignments.filter((a) => a.status === "overdue").length,
  };

  const toggleAssignmentSelect = (id: string) => {
    setSelectedAssignments((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleAllAssignments = () => {
    if (selectedAssignments.length === filteredAssignments.length) {
      setSelectedAssignments([]);
    } else {
      setSelectedAssignments(filteredAssignments.map((a) => a.id));
    }
  };

  const toggleMemberSelect = (id: string) => {
    setSelectedMembers((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const [assigning, setAssigning] = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const toast = useToast();

  // Extend deadline modal state
  const [showExtendModal, setShowExtendModal] = useState(false);
  const [extendDate, setExtendDate] = useState("");
  const [extendTargetIds, setExtendTargetIds] = useState<string[]>([]);

  // Cancel confirmation modal state
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelTargetIds, setCancelTargetIds] = useState<string[]>([]);

  const handleSendReminder = async (assignmentIds: string[]) => {
    setActionLoading("reminder");
    try {
      const targets = localAssignments.filter((a) => assignmentIds.includes(a.id));
      await Promise.all(
        targets.map((a) =>
          fetch("/api/notifications", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              user_id: a.assignedToUserId,
              type: "reminder",
              title: `Reminder: ${a.courseName}`,
              message: `Reminder: "${a.courseName}" is due ${a.dueDate}.`,
            }),
          }).then(async (res) => {
            if (!res.ok) {
              const err = await res.json();
              throw new Error(err.error || "Failed to send reminder");
            }
            return res.json();
          })
        )
      );
      toast.success(`Reminder sent to ${targets.length} user(s).`);
    } catch (error) {
      console.error("Send reminder failed:", error);
      toast.error(error instanceof Error ? error.message : "Failed to send reminder");
    } finally {
      setActionLoading(null);
      setShowBulkActions(false);
    }
  };

  const openExtendModal = (assignmentIds: string[]) => {
    setExtendTargetIds(assignmentIds);
    setExtendDate("");
    setShowExtendModal(true);
    setShowBulkActions(false);
  };

  const handleExtendDeadline = async () => {
    if (!extendDate) {
      toast.error("Please select a new deadline date.");
      return;
    }
    setActionLoading("extend");
    try {
      await Promise.all(
        extendTargetIds.map((id) =>
          fetch("/api/enrollments", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              enrollment_id: id,
              due_date: extendDate,
            }),
          }).then(async (res) => {
            if (!res.ok) {
              const err = await res.json();
              throw new Error(err.error || "Failed to extend deadline");
            }
            return res.json();
          })
        )
      );
      setLocalAssignments((prev) =>
        prev.map((a) => extendTargetIds.includes(a.id) ? { ...a, dueDate: extendDate } : a)
      );
      toast.success(`Deadline extended to ${extendDate} for ${extendTargetIds.length} assignment(s).`);
      setShowExtendModal(false);
    } catch (error) {
      console.error("Extend deadline failed:", error);
      toast.error(error instanceof Error ? error.message : "Failed to extend deadline");
    } finally {
      setActionLoading(null);
    }
  };

  const openCancelModal = (assignmentIds: string[]) => {
    setCancelTargetIds(assignmentIds);
    setShowCancelModal(true);
    setShowBulkActions(false);
  };

  const handleCancelAssignment = async () => {
    setActionLoading("cancel");
    try {
      await Promise.all(
        cancelTargetIds.map((id) =>
          fetch("/api/enrollments", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              enrollment_id: id,
              status: "cancelled",
            }),
          }).then(async (res) => {
            if (!res.ok) {
              const err = await res.json();
              throw new Error(err.error || "Failed to cancel assignment");
            }
            return res.json();
          })
        )
      );
      setLocalAssignments((prev) => prev.filter((a) => !cancelTargetIds.includes(a.id)));
      setSelectedAssignments((prev) => prev.filter((id) => !cancelTargetIds.includes(id)));
      toast.success(`${cancelTargetIds.length} assignment(s) cancelled.`);
      setShowCancelModal(false);
    } catch (error) {
      console.error("Cancel assignment failed:", error);
      toast.error(error instanceof Error ? error.message : "Failed to cancel assignment");
    } finally {
      setActionLoading(null);
    }
  };

  const resetModal = () => {
    setShowModal(false);
    setAssignType("course");
    setCourseSearch("");
    setSelectedCourse("");
    setPathSearch("");
    setSelectedPath("");
    setCertSearch("");
    setSelectedCert("");
    setSelectedMembers([]);
    setDueDate("");
    setPriority("medium");
    setNotes("");
  };

  // A certification is assigned by enrolling each member in its course(s),
  // in one request. Courses they already have, or whose prerequisite they
  // haven't met, are not new assignments; say how many of each.
  const handleAssignCertification = async () => {
    if (!selectedCert || selectedMembers.length === 0 || !dueDate) return;
    setAssigning(true);
    try {
      const res = await fetch(`/api/certifications/${selectedCert}/enroll`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_ids: selectedMembers, due_date: dueDate }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Failed to assign");

      const results: { userId: string; name: string; courses: CertOutcome[] }[] = body.results ?? [];
      const added: Assignment[] = results.flatMap((r) => {
        const name = teamMembers.find((m) => m.id === r.userId)?.name || r.name;
        return r.courses
          .filter((c) => c.result === "enrolled")
          .map((c) => ({
            // The enrollment's own id, so the row's actions act on it.
            id: c.enrollmentId || crypto.randomUUID(),
            courseName: c.title,
            assignedTo: name,
            assignedToUserId: r.userId,
            assignedToAvatar: name.split(" ").map((n) => n[0]).join("").slice(0, 2).toUpperCase(),
            assignedDate: new Date().toISOString().split("T")[0],
            dueDate,
            status: "active" as const,
            progress: 0,
            priority: priority as "high" | "medium" | "low",
          }));
      });
      setLocalAssignments((prev) => [...prev, ...added]);

      const all = results.flatMap((r) => r.courses);
      const waiting = all.filter((c) => c.result === "blocked" && c.waiting).length;
      const notEnrolled = all.filter((c) => (c.result === "blocked" && !c.waiting) || c.result === "error").length;
      const parts = [`${body.enrolled ?? 0} course enrollment(s) made`];
      if (body.already) parts.push(`${body.already} already enrolled`);
      if (waiting) parts.push(`${waiting} will open when the earlier course is finished`);
      if (notEnrolled) parts.push(`${notEnrolled} could not be enrolled`);
      if (body.skipped) parts.push(`${body.skipped} member(s) skipped`);
      const summary = `${parts.join(". ")}.`;
      if (notEnrolled || body.skipped) toast.error(summary);
      else toast.success(summary);
      resetModal();
    } catch (error) {
      console.error("Certification assignment failed:", error);
      toast.error(error instanceof Error ? error.message : "Failed to assign");
    } finally {
      setAssigning(false);
    }
  };

  const handleAssign = async () => {
    if (assignType === "certification") return handleAssignCertification();
    const isPath = assignType === "path";
    const selectedId = isPath ? selectedPath : selectedCourse;
    if (!selectedId || selectedMembers.length === 0 || !dueDate) return;
    setAssigning(true);
    try {
      const results = await Promise.all(
        selectedMembers.map((userId) =>
          fetch(isPath ? "/api/paths/enroll" : "/api/enrollments", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
              isPath
                ? { path_id: selectedPath, user_id: userId, due_date: dueDate }
                : { course_id: selectedCourse, user_id: userId, due_date: dueDate }
            ),
          }).then(async (res) => {
            if (!res.ok) {
              const err = await res.json();
              throw new Error(err.error || `Failed to assign for user ${userId}`);
            }
            return res.json();
          })
        )
      );
      const assignedName = isPath
        ? `Path: ${paths.find((p) => p.id === selectedPath)?.name || "Learning Path"}`
        : courses.find((c) => c.id === selectedCourse)?.name || "Unknown Course";
      const newAssignments: Assignment[] = selectedMembers.map((userId, idx) => {
        const member = teamMembers.find((m) => m.id === userId);
        return {
          id: results[idx]?.id || results[idx]?.data?.id || crypto.randomUUID(),
          courseName: assignedName,
          assignedTo: member?.name || userId,
          assignedToUserId: userId,
          assignedToAvatar: (member?.name || "?").split(" ").map((n) => n[0]).join("").slice(0, 2).toUpperCase(),
          assignedDate: new Date().toISOString().split("T")[0],
          dueDate,
          status: "active" as const,
          progress: 0,
          priority: priority as "high" | "medium" | "low",
        };
      });
      setLocalAssignments((prev) => [...prev, ...newAssignments]);
      resetModal();
    } catch (error) {
      console.error('Assignment failed:', error);
      toast.error(error instanceof Error ? error.message : 'Failed to assign');
    } finally {
      setAssigning(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 p-6 lg:p-8">
      {/* Header */}
      <div className="mb-8 flex items-center justify-between">
        <div>
          <div className="flex items-center gap-3 mb-1">
            <BookOpen className="h-8 w-8 text-primary-600" />
            <h1 className="text-2xl font-bold text-gray-900">
              Assignments
            </h1>
          </div>
          <p className="text-gray-500 mt-1">
            Manage and track course assignments for your team
          </p>
        </div>
        <Button onClick={() => setShowModal(true)}>
          <Plus className="h-4 w-4" />
          Assign Course
        </Button>
      </div>

      {/* Tabs */}
      <Tabs
        value={activeTab}
        onChange={(v) => {
          setActiveTab(v as typeof activeTab);
          setSelectedAssignments([]);
        }}
        className="mb-6"
      >
        <TabsList>
          {(["active", "completed", "overdue"] as const).map((tab) => (
            <TabsTrigger key={tab} value={tab}>
              {tab === "active" && <Clock className="h-4 w-4" />}
              {tab === "completed" && <CheckCircle2 className="h-4 w-4" />}
              {tab === "overdue" && <AlertTriangle className="h-4 w-4" />}
              {tab.charAt(0).toUpperCase() + tab.slice(1)}
              <span
                className={cn(
                  "rounded-full px-2 py-0.5 text-xs",
                  activeTab === tab
                    ? "bg-primary-100 text-primary-700"
                    : "bg-gray-100 text-gray-600"
                )}
              >
                {tabCounts[tab]}
              </span>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {/* Search & Bulk Actions */}
      <div className="mb-4 flex items-center justify-between">
        <div className="relative max-w-md flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" aria-hidden="true" />
          <input
            type="text"
            placeholder="Search assignments..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Search assignments"
            className="w-full rounded-lg border border-gray-300 bg-white py-2 pl-10 pr-4 text-sm text-gray-900 placeholder:text-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
          />
        </div>
        {selectedAssignments.length > 0 && (
          <div className="relative">
            <Button
              variant="outline"
              onClick={() => setShowBulkActions(!showBulkActions)}
            >
              Bulk Actions ({selectedAssignments.length})
              <ChevronDown className="h-4 w-4" />
            </Button>
            {showBulkActions && (
              <div className="absolute right-0 top-10 z-10 w-52 rounded-lg border border-gray-200 bg-white py-1 shadow-lg">
                <button
                  onClick={() => openExtendModal(selectedAssignments)}
                  disabled={actionLoading !== null}
                  className="flex w-full items-center gap-2 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                  <CalendarPlus className="h-4 w-4" />
                  Extend Deadline
                </button>
                <button
                  onClick={() => handleSendReminder(selectedAssignments)}
                  disabled={actionLoading !== null}
                  className="flex w-full items-center gap-2 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                  <Send className="h-4 w-4" />
                  {actionLoading === "reminder" ? "Sending..." : "Send Reminder"}
                </button>
                <button
                  onClick={() => openCancelModal(selectedAssignments)}
                  disabled={actionLoading !== null}
                  className="flex w-full items-center gap-2 px-4 py-2 text-sm text-red-600 hover:bg-red-50 disabled:opacity-50"
                >
                  <Trash2 className="h-4 w-4" />
                  Cancel Assignments
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Assignments Table */}
      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-gray-200 bg-gray-50">
                <th className="px-4 py-3 text-left">
                  <input
                    type="checkbox"
                    checked={
                      filteredAssignments.length > 0 &&
                      selectedAssignments.length === filteredAssignments.length
                    }
                    onChange={toggleAllAssignments}
                    className="h-4 w-4 rounded border-gray-300 text-primary-600 focus:ring-primary-500"
                  />
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-gray-500">
                  Course
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-gray-500">
                  Assigned To
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-gray-500">
                  Assigned Date
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-gray-500">
                  Due Date
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-gray-500">
                  Priority
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-gray-500">
                  Progress
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-gray-500">
                  Status
                </th>
                <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-gray-500">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filteredAssignments.map((assignment) => (
                <tr
                  key={assignment.id}
                  className={cn(
                    "transition-colors hover:bg-gray-50",
                    activeTab === "overdue" && "bg-red-50/30"
                  )}
                >
                  <td className="px-4 py-3">
                    <input
                      type="checkbox"
                      checked={selectedAssignments.includes(assignment.id)}
                      onChange={() => toggleAssignmentSelect(assignment.id)}
                      className="h-4 w-4 rounded border-gray-300 text-primary-600 focus:ring-primary-500"
                    />
                  </td>
                  <td className="px-4 py-3">
                    <p className="font-medium text-gray-900">
                      {assignment.courseName}
                    </p>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary-100 text-xs font-semibold text-primary-700">
                        {assignment.assignedToAvatar}
                      </div>
                      <span className="text-sm text-gray-700">
                        {assignment.assignedTo}
                      </span>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-sm text-gray-500">
                    {formatDate(assignment.assignedDate)}
                  </td>
                  <td
                    className={cn(
                      "px-4 py-3 text-sm",
                      assignment.status === "overdue"
                        ? "font-semibold text-red-600"
                        : "text-gray-500"
                    )}
                  >
                    {formatDate(assignment.dueDate)}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={cn(
                        "rounded-full px-2.5 py-0.5 text-xs font-medium",
                        priorityStyles[assignment.priority]
                      )}
                    >
                      {assignment.priority.charAt(0).toUpperCase() +
                        assignment.priority.slice(1)}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <div className="h-2 w-20 overflow-hidden rounded-full bg-gray-200">
                        <div
                          className={cn(
                            "h-full rounded-full",
                            assignment.progress === 100
                              ? "bg-green-500"
                              : assignment.status === "overdue"
                              ? "bg-red-500"
                              : "bg-primary-500"
                          )}
                          style={{ width: `${assignment.progress}%` }}
                        />
                      </div>
                      <span className="text-xs font-medium text-gray-600">
                        {formatPercent(assignment.progress)}
                      </span>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={cn(
                        "rounded-full px-2.5 py-0.5 text-xs font-medium",
                        statusStyles[assignment.status]
                      )}
                    >
                      {assignment.status.charAt(0).toUpperCase() +
                        assignment.status.slice(1)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex items-center justify-end gap-1">
                      <button
                        title="Send Reminder"
                        aria-label="Send reminder"
                        onClick={() => handleSendReminder([assignment.id])}
                        disabled={actionLoading !== null}
                        className="rounded-lg p-1.5 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 disabled:opacity-50"
                      >
                        <Send className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        title="Extend Deadline"
                        aria-label="Extend deadline"
                        onClick={() => openExtendModal([assignment.id])}
                        disabled={actionLoading !== null}
                        className="rounded-lg p-1.5 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 disabled:opacity-50"
                      >
                        <CalendarPlus className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        title="Cancel"
                        aria-label="Cancel assignment"
                        onClick={() => openCancelModal([assignment.id])}
                        disabled={actionLoading !== null}
                        className="rounded-lg p-1.5 text-gray-400 transition-colors hover:bg-gray-100 hover:text-red-500 disabled:opacity-50"
                      >
                        <XCircle className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {filteredAssignments.length === 0 && (
          <div className="py-12 text-center text-gray-500">
            No {activeTab} assignments found.
          </div>
        )}
      </div>

      {/* Assign Course Modal */}
      {showModal && (
        <Modal
          isOpen
          onClose={resetModal}
          title={
            assignType === "path"
              ? "Assign Learning Path"
              : assignType === "certification"
                ? "Assign Certification"
                : "Assign Course"
          }
          size="md"
          footer={
            <>
              <Button variant="outline" onClick={resetModal}>
                Cancel
              </Button>
              <button
                onClick={handleAssign}
                disabled={
                  !selectedTarget ||
                  selectedMembers.length === 0 ||
                  !dueDate ||
                  assigning
                }
                className={cn(
                  "rounded-lg px-4 py-2 text-sm font-semibold text-white transition-colors",
                  selectedTarget &&
                    selectedMembers.length > 0 &&
                    dueDate &&
                    !assigning
                    ? "bg-primary-600 hover:bg-primary-700"
                    : "bg-primary-300 cursor-not-allowed"
                )}
              >
                {assigning
                  ? "Assigning..."
                  : assignType === "path"
                    ? "Assign Path"
                    : assignType === "certification"
                      ? "Assign Certification"
                      : "Assign Course"}
              </button>
            </>
          }
        >
            <div className="space-y-5">
              {/* What to assign: course, learning path or certification */}
              <div className="grid grid-cols-3 gap-2 rounded-lg bg-gray-100 p-1">
                {(["course", "path", "certification"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setAssignType(t)}
                    className={cn(
                      "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                      assignType === t
                        ? "bg-white text-primary-700 shadow-sm"
                        : "text-gray-600 hover:text-gray-900"
                    )}
                  >
                    {t === "course" ? "Course" : t === "path" ? "Learning Path" : "Certification"}
                  </button>
                ))}
              </div>

              {/* Select Course */}
              {assignType === "course" && (
              <div>
                <label className="mb-1.5 block text-sm font-medium text-gray-700">
                  Select Course
                </label>
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                  <input
                    type="text"
                    placeholder="Search courses..."
                    value={courseSearch}
                    onChange={(e) => setCourseSearch(e.target.value)}
                    className="w-full rounded-lg border border-gray-300 bg-white py-2 pl-10 pr-4 text-sm text-gray-900 placeholder:text-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
                  />
                </div>
                <div className="mt-2 max-h-36 overflow-y-auto rounded-lg border border-gray-200">
                  {filteredCourses.map((course) => (
                    <button
                      key={course.id}
                      onClick={() => setSelectedCourse(course.id)}
                      className={cn(
                        "flex w-full items-center justify-between px-3 py-2 text-left text-sm transition-colors hover:bg-gray-50",
                        selectedCourse === course.id &&
                          "bg-primary-50 text-primary-700"
                      )}
                    >
                      <div>
                        <p className="font-medium">{course.name}</p>
                        <p className="text-xs text-gray-500">
                          {course.category} - {course.duration}
                        </p>
                      </div>
                      {selectedCourse === course.id && (
                        <CheckCircle2 className="h-4 w-4 text-primary-600" />
                      )}
                    </button>
                  ))}
                </div>
              </div>
              )}

              {/* Select Learning Path */}
              {assignType === "path" && (
              <div>
                <label className="mb-1.5 block text-sm font-medium text-gray-700">
                  Select Learning Path
                </label>
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                  <input
                    type="text"
                    placeholder="Search learning paths..."
                    value={pathSearch}
                    onChange={(e) => setPathSearch(e.target.value)}
                    className="w-full rounded-lg border border-gray-300 bg-white py-2 pl-10 pr-4 text-sm text-gray-900 placeholder:text-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
                  />
                </div>
                <div className="mt-2 max-h-36 overflow-y-auto rounded-lg border border-gray-200">
                  {filteredPaths.length === 0 ? (
                    <p className="px-3 py-4 text-center text-sm text-gray-500">
                      No published learning paths available.
                    </p>
                  ) : (
                    filteredPaths.map((path) => (
                      <button
                        key={path.id}
                        onClick={() => setSelectedPath(path.id)}
                        className={cn(
                          "flex w-full items-center justify-between px-3 py-2 text-left text-sm transition-colors hover:bg-gray-50",
                          selectedPath === path.id && "bg-primary-50 text-primary-700"
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <PathThumbnail
                            url={path.thumbnailUrl}
                            title={path.name}
                            className="h-9 w-9 shrink-0 rounded-md"
                            fallbackClassName="flex items-center justify-center bg-primary-50 text-primary-600"
                            fallback={<Route className="h-4 w-4" aria-hidden="true" />}
                          />
                          <div className="min-w-0">
                            <p className="font-medium">{path.name}</p>
                            <p className="text-xs text-gray-500">
                              {path.courseCount} course{path.courseCount === 1 ? "" : "s"}
                              {path.duration && path.duration !== "—" ? ` - ${path.duration}` : ""}
                            </p>
                          </div>
                        </div>
                        {selectedPath === path.id && (
                          <CheckCircle2 className="h-4 w-4 text-primary-600" />
                        )}
                      </button>
                    ))
                  )}
                </div>
                <p className="mt-1.5 text-xs text-gray-500">
                  Assigning a path enrolls the member in the path and all of its
                  courses.
                </p>
              </div>
              )}

              {/* Select Certification */}
              {assignType === "certification" && (
              <div>
                <label className="mb-1.5 block text-sm font-medium text-gray-700">
                  Select Certification
                </label>
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                  <input
                    type="text"
                    placeholder="Search certifications..."
                    value={certSearch}
                    onChange={(e) => setCertSearch(e.target.value)}
                    className="w-full rounded-lg border border-gray-300 bg-white py-2 pl-10 pr-4 text-sm text-gray-900 placeholder:text-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
                  />
                </div>
                <div className="mt-2 max-h-36 overflow-y-auto rounded-lg border border-gray-200">
                  {filteredCerts.length === 0 ? (
                    <p className="px-3 py-4 text-center text-sm text-gray-500">
                      No certifications available to assign.
                    </p>
                  ) : (
                    filteredCerts.map((cert) => (
                      <button
                        key={cert.id}
                        onClick={() => setSelectedCert(cert.id)}
                        className={cn(
                          "flex w-full items-center justify-between px-3 py-2 text-left text-sm transition-colors hover:bg-gray-50",
                          selectedCert === cert.id && "bg-primary-50 text-primary-700"
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-primary-50 text-primary-600">
                            <Award className="h-4 w-4" aria-hidden="true" />
                          </span>
                          <div className="min-w-0">
                            <p className="font-medium">{cert.name}</p>
                            <p className="text-xs text-gray-500">{cert.courses.join(", ")}</p>
                          </div>
                        </div>
                        {selectedCert === cert.id && (
                          <CheckCircle2 className="h-4 w-4 text-primary-600" />
                        )}
                      </button>
                    ))
                  )}
                </div>
                <p className="mt-1.5 text-xs text-gray-500">
                  Assigning a certification enrolls the member in the course(s) it
                  needs and emails them. A course with a prerequisite they have
                  not met opens, with another email, when they finish the earlier
                  course. The certificate follows once they finish.
                </p>
              </div>
              )}

              {/* Select Team Members */}
              <div>
                <label className="mb-1.5 block text-sm font-medium text-gray-700">
                  {anyone ? "Select Learners" : "Select Team Members"}
                </label>
                {teamMembers.length > 8 && (
                  <input
                    type="search"
                    value={memberSearch}
                    onChange={(e) => setMemberSearch(e.target.value)}
                    placeholder="Search people..."
                    aria-label="Search people"
                    className="mb-2 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                  />
                )}
                <div className="max-h-40 overflow-y-auto rounded-lg border border-gray-200">
                  {shownMembers.length === 0 && (
                    <p className="px-3 py-2 text-sm text-gray-500">
                      {teamMembers.length === 0
                        ? anyone
                          ? "There is nobody to assign to yet."
                          : "Nobody reports to you yet, so there is nobody to assign to."
                        : "Nobody matches that search."}
                    </p>
                  )}
                  {shownMembers.map((member) => (
                    <label
                      key={member.id}
                      className="flex items-center gap-3 px-3 py-2 text-sm transition-colors hover:bg-gray-50 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={selectedMembers.includes(member.id)}
                        onChange={() => toggleMemberSelect(member.id)}
                        className="h-4 w-4 rounded border-gray-300 text-primary-600 focus:ring-primary-500"
                      />
                      <span className="text-gray-700">{member.name}</span>
                    </label>
                  ))}
                </div>
                {selectedMembers.length > 0 && (
                  <p className="mt-1 text-xs text-primary-600">
                    {selectedMembers.length} member(s) selected
                  </p>
                )}
              </div>

              {/* Due Date */}
              <div>
                <label className="mb-1.5 block text-sm font-medium text-gray-700">
                  Due Date
                </label>
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
                />
              </div>

              {/* Priority */}
              <div>
                <label className="mb-1.5 block text-sm font-medium text-gray-700">
                  Priority
                </label>
                <select
                  value={priority}
                  onChange={(e) => setPriority(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                </select>
              </div>

              {/* Notes */}
              <div>
                <label className="mb-1.5 block text-sm font-medium text-gray-700">
                  Notes (optional)
                </label>
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Add any notes or instructions for the assignees..."
                  rows={3}
                  className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 resize-none"
                />
              </div>
            </div>
        </Modal>
      )}

      {/* Extend Deadline Modal */}
      {showExtendModal && (
        <Modal
          isOpen
          onClose={() => setShowExtendModal(false)}
          title="Extend Deadline"
          size="sm"
          footer={
            <>
              <Button variant="outline" onClick={() => setShowExtendModal(false)}>
                Cancel
              </Button>
              <Button
                onClick={handleExtendDeadline}
                disabled={!extendDate || actionLoading === "extend"}
              >
                {actionLoading === "extend" ? "Extending..." : "Extend Deadline"}
              </Button>
            </>
          }
        >
            <div className="space-y-4">
              <p className="text-sm text-gray-600">
                Select a new deadline for {extendTargetIds.length} assignment(s).
              </p>
              <div>
                <label className="mb-1.5 block text-sm font-medium text-gray-700">New Deadline</label>
                <input
                  type="date"
                  value={extendDate}
                  onChange={(e) => setExtendDate(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
                />
              </div>
            </div>
        </Modal>
      )}

      {/* Cancel Confirmation Modal */}
      <Modal
        isOpen={showCancelModal}
        onClose={() => setShowCancelModal(false)}
        title="Cancel Assignment"
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setShowCancelModal(false)}>
              Keep Assignments
            </Button>
            <Button
              variant="destructive"
              onClick={handleCancelAssignment}
              disabled={actionLoading === "cancel"}
            >
              {actionLoading === "cancel" ? "Cancelling..." : "Cancel Assignments"}
            </Button>
          </>
        }
      >
        <div className="flex items-center gap-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
          <AlertTriangle className="h-5 w-5 shrink-0" />
          <p>
            Are you sure you want to cancel {cancelTargetIds.length} assignment(s)? This action cannot be undone.
          </p>
        </div>
      </Modal>
    </div>
  );
}
