"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";

// Staff side of mentorship programs: create a program, set its dates and
// rules, and decide who is in it (mentors, mentees, and the people who may
// only view its report).

export interface PanelProgramMember {
  user_id: string;
  role: "mentor" | "mentee" | "viewer";
  name: string;
  email: string | null;
}

export interface PanelProgram {
  id: string;
  name: string;
  sponsor: string | null;
  description: string | null;
  start_date: string | null;
  end_date: string | null;
  status: "draft" | "active" | "closed";
  inactivity_days: number;
  ai_matching_enabled: boolean;
  members: PanelProgramMember[];
}

interface PanelUser {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}

const STATUS_VARIANT: Record<PanelProgram["status"], NonNullable<BadgeProps["variant"]>> = {
  draft: "outline",
  active: "success",
  closed: "default",
};

const STATUS_LABEL: Record<PanelProgram["status"], string> = {
  draft: "Draft",
  active: "Active",
  closed: "Closed",
};

const ROLE_SECTIONS: Array<{ role: PanelProgramMember["role"]; title: string; empty: string }> = [
  { role: "mentor", title: "Mentors", empty: "No mentors yet." },
  { role: "mentee", title: "Mentees", empty: "No mentees yet." },
  { role: "viewer", title: "Report viewers", empty: "No report viewers yet." },
];

const FIELD =
  "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:ring-1 focus:ring-primary-500";
const LABEL = "mb-1 block text-sm font-medium text-gray-700";

interface FormState {
  name: string;
  sponsor: string;
  description: string;
  start_date: string;
  end_date: string;
  status: PanelProgram["status"];
  inactivity_days: number;
  ai_matching_enabled: boolean;
}

const EMPTY_FORM: FormState = {
  name: "",
  sponsor: "",
  description: "",
  start_date: "",
  end_date: "",
  status: "draft",
  inactivity_days: 21,
  ai_matching_enabled: false,
};

function formFrom(p: PanelProgram): FormState {
  return {
    name: p.name,
    sponsor: p.sponsor ?? "",
    description: p.description ?? "",
    start_date: p.start_date ?? "",
    end_date: p.end_date ?? "",
    status: p.status,
    inactivity_days: p.inactivity_days,
    ai_matching_enabled: p.ai_matching_enabled,
  };
}

function userLabel(u: PanelUser): string {
  const name = `${u.first_name ?? ""} ${u.last_name ?? ""}`.trim();
  return name ? `${name} (${u.email ?? "no email"})` : (u.email ?? "Unknown");
}

function dateRange(p: PanelProgram): string {
  if (!p.start_date && !p.end_date) return "No dates set";
  return `${p.start_date ?? "No start date"} to ${p.end_date ?? "no end date"}`;
}

async function readError(res: Response, fallback: string): Promise<string> {
  const data = await res.json().catch(() => ({}));
  return typeof data.error === "string" ? data.error : fallback;
}

export default function ProgramsPanel({
  programs,
  users,
}: {
  programs: PanelProgram[];
  users: PanelUser[];
}) {
  const router = useRouter();
  // "new" for the create dialog, a program id for the edit dialog.
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newMemberId, setNewMemberId] = useState("");
  const [newMemberRole, setNewMemberRole] = useState<PanelProgramMember["role"]>("mentee");

  const current = editing && editing !== "new" ? programs.find((p) => p.id === editing) ?? null : null;

  function open(program: PanelProgram | null) {
    setEditing(program ? program.id : "new");
    setForm(program ? formFrom(program) : EMPTY_FORM);
    setError(null);
    setNewMemberId("");
  }

  function close() {
    setEditing(null);
    setError(null);
  }

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  async function save() {
    if (!form.name.trim()) {
      setError("Give the program a name.");
      return;
    }
    setSaving(true);
    setError(null);
    const body = {
      name: form.name.trim(),
      sponsor: form.sponsor.trim() || null,
      description: form.description.trim() || null,
      start_date: form.start_date || null,
      end_date: form.end_date || null,
      status: form.status,
      inactivity_days: form.inactivity_days,
      ai_matching_enabled: form.ai_matching_enabled,
    };
    try {
      const res = await fetch(
        editing === "new" ? "/api/mentorship/programs" : `/api/mentorship/programs/${editing}`,
        {
          method: editing === "new" ? "POST" : "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      );
      if (!res.ok) throw new Error(await readError(res, "The program could not be saved"));
      if (editing === "new") {
        // Stay in the dialog so people can be added straight away.
        const created = await res.json();
        setEditing(created.id);
      } else {
        close();
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The program could not be saved");
    } finally {
      setSaving(false);
    }
  }

  async function changeMember(method: "POST" | "DELETE", userId: string, role: PanelProgramMember["role"]) {
    if (!current) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/mentorship/programs/${current.id}/members`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: userId, role }),
      });
      if (!res.ok) throw new Error(await readError(res, "The change could not be saved"));
      if (method === "POST") setNewMemberId("");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The change could not be saved");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="mentorship-programs" className="mb-8">
      <div className="mb-3 flex items-center justify-between gap-4">
        <div>
          <h2 id="mentorship-programs" className="text-sm font-semibold text-gray-900">
            Programs
          </h2>
          <p className="text-xs text-gray-600">
            A program groups mentors, mentees and their matches so they can be reported on together.
          </p>
        </div>
        <Button size="sm" onClick={() => open(null)}>
          New program
        </Button>
      </div>

      {programs.length === 0 ? (
        <p className="rounded-xl border border-dashed border-gray-300 bg-gray-50 p-6 text-center text-sm text-gray-600">
          No programs yet. Create one to report on a group of mentors and mentees together.
        </p>
      ) : (
        <ul className="grid gap-4 lg:grid-cols-2">
          {programs.map((p) => {
            const count = (role: PanelProgramMember["role"], one: string, many: string) => {
              const n = p.members.filter((m) => m.role === role).length;
              return `${n} ${n === 1 ? one : many}`;
            };
            return (
              <li key={p.id} className="rounded-xl border border-gray-200 bg-white p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="truncate text-base font-semibold text-gray-900">{p.name}</h3>
                    <p className="text-sm text-gray-600">
                      {[p.sponsor, dateRange(p)].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <Badge variant={STATUS_VARIANT[p.status]} size="sm">
                    {STATUS_LABEL[p.status]}
                  </Badge>
                </div>
                <p className="mt-3 text-sm text-gray-700">
                  {count("mentor", "mentor", "mentors")}, {count("mentee", "mentee", "mentees")},{" "}
                  {count("viewer", "report viewer", "report viewers")}
                </p>
                <p className="mt-1 text-xs text-gray-600">
                  Flags a pair after {p.inactivity_days} days without meeting. AI-assisted matching is{" "}
                  {p.ai_matching_enabled ? "on" : "off"}.
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Link
                    href={`/learn/mentorship/programs/${p.id}`}
                    className={buttonVariants({ variant: "outline", size: "sm" })}
                    aria-label={`Open report: ${p.name}`}
                  >
                    Open report
                  </Link>
                  <Button variant="outline" size="sm" onClick={() => open(p)} aria-label={`Manage: ${p.name}`}>
                    Manage
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {editing && (
        <Modal
          isOpen
          onClose={close}
          title={editing === "new" ? "New program" : `Manage ${current?.name ?? "program"}`}
          size="lg"
          footer={
            <>
              <Button variant="outline" onClick={close} disabled={saving}>
                Close
              </Button>
              <Button onClick={save} disabled={saving}>
                {saving ? "Saving..." : editing === "new" ? "Create program" : "Save settings"}
              </Button>
            </>
          }
        >
          {error && (
            <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              {error}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label htmlFor="program-name" className={LABEL}>
                Program name
              </label>
              <input
                id="program-name"
                value={form.name}
                onChange={(e) => set("name", e.target.value)}
                maxLength={200}
                aria-required="true"
                className={FIELD}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="program-sponsor" className={LABEL}>
                Sponsor (optional)
              </label>
              <input
                id="program-sponsor"
                value={form.sponsor}
                onChange={(e) => set("sponsor", e.target.value)}
                maxLength={200}
                className={FIELD}
              />
              <p className="mt-1 text-xs text-gray-600">The client or office the program is run for. Shown on reports.</p>
            </div>
            <div>
              <label htmlFor="program-start" className={LABEL}>
                Start date
              </label>
              <input
                id="program-start"
                type="date"
                value={form.start_date}
                onChange={(e) => set("start_date", e.target.value)}
                className={FIELD}
              />
            </div>
            <div>
              <label htmlFor="program-end" className={LABEL}>
                End date
              </label>
              <input
                id="program-end"
                type="date"
                value={form.end_date}
                onChange={(e) => set("end_date", e.target.value)}
                className={FIELD}
              />
            </div>
            <div>
              <label htmlFor="program-status" className={LABEL}>
                Status
              </label>
              <select
                id="program-status"
                value={form.status}
                onChange={(e) => set("status", e.target.value as PanelProgram["status"])}
                className={FIELD}
              >
                <option value="draft">Draft</option>
                <option value="active">Active</option>
                <option value="closed">Closed</option>
              </select>
              <p className="mt-1 text-xs text-gray-600">
                New mentor requests from the program&apos;s mentees join it only while it is active.
              </p>
            </div>
            <div>
              <label htmlFor="program-inactivity" className={LABEL}>
                Days without meeting before a pair is flagged
              </label>
              <input
                id="program-inactivity"
                type="number"
                min={1}
                max={365}
                value={form.inactivity_days}
                onChange={(e) => set("inactivity_days", Math.min(365, Math.max(1, Number(e.target.value) || 1)))}
                className={FIELD}
              />
            </div>
            <div className="flex items-start gap-3 sm:col-span-2">
              <input
                id="program-ai"
                type="checkbox"
                checked={form.ai_matching_enabled}
                onChange={(e) => set("ai_matching_enabled", e.target.checked)}
                className="mt-1 h-4 w-4 rounded border-gray-300 text-primary-600 focus:ring-primary-500"
              />
              <label htmlFor="program-ai" className="text-sm text-gray-700">
                Use AI-assisted matching
                <span className="block text-xs text-gray-600">
                  When on, a mentee&apos;s goals and each candidate mentor&apos;s profile are sent to an outside AI
                  service to refine the ranking. When off, matching uses the platform&apos;s own scoring only.
                </span>
              </label>
            </div>
          </div>

          {current && (
            <div className="mt-6 border-t border-gray-200 pt-5">
              <h3 className="text-sm font-semibold text-gray-900">People</h3>
              <p className="mt-1 text-xs text-gray-600">
                Report viewers can open this program&apos;s report and exports and nothing else. Changes here save
                straight away.
              </p>

              <div className="mt-3 flex flex-wrap items-end gap-2">
                <div className="min-w-[14rem] flex-1">
                  <label htmlFor="program-member-user" className={LABEL}>
                    Person
                  </label>
                  <select
                    id="program-member-user"
                    value={newMemberId}
                    onChange={(e) => setNewMemberId(e.target.value)}
                    className={FIELD}
                  >
                    <option value="">Select a person...</option>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {userLabel(u)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="program-member-role" className={LABEL}>
                    Add as
                  </label>
                  <select
                    id="program-member-role"
                    value={newMemberRole}
                    onChange={(e) => setNewMemberRole(e.target.value as PanelProgramMember["role"])}
                    className={FIELD}
                  >
                    <option value="mentee">Mentee</option>
                    <option value="mentor">Mentor</option>
                    <option value="viewer">Report viewer</option>
                  </select>
                </div>
                <Button
                  variant="outline"
                  onClick={() => changeMember("POST", newMemberId, newMemberRole)}
                  disabled={saving || !newMemberId}
                >
                  Add
                </Button>
              </div>

              <div className="mt-4 grid gap-4 sm:grid-cols-3">
                {ROLE_SECTIONS.map(({ role, title, empty }) => {
                  const members = current.members.filter((m) => m.role === role);
                  return (
                    <div key={role}>
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-600">
                        {title} ({members.length})
                      </h4>
                      {members.length === 0 ? (
                        <p className="mt-2 text-sm text-gray-600">{empty}</p>
                      ) : (
                        <ul className="mt-2 space-y-1">
                          {members.map((m) => (
                            <li key={m.user_id} className="flex items-center justify-between gap-2 text-sm">
                              <span className="min-w-0 truncate text-gray-800" title={m.email ?? undefined}>
                                {m.name}
                              </span>
                              <button
                                type="button"
                                onClick={() => changeMember("DELETE", m.user_id, role)}
                                disabled={saving}
                                aria-label={`Remove ${m.name} from ${title.toLowerCase()}`}
                                className="shrink-0 rounded text-xs font-medium text-red-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-50"
                              >
                                Remove
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </Modal>
      )}
    </section>
  );
}
