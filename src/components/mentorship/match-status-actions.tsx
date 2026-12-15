"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";

// Staff controls for one match: pause it, bring it back, or end it early.
// Each asks for a reason, which the program report shows next to the status.

type Action = "inactive" | "active" | "terminated";

const ACTIONS: Record<Action, { button: string; title: string; body: string; confirm: string; reasonLabel: string }> = {
  inactive: {
    button: "Pause",
    title: "Pause this match",
    body: "The pair stay matched and the mentor keeps the place, but the match is reported as inactive and stops getting meeting reminders.",
    confirm: "Pause match",
    reasonLabel: "Reason (optional)",
  },
  active: {
    button: "Resume",
    title: "Resume this match",
    body: "The match goes back to active and is reported and reminded as before.",
    confirm: "Resume match",
    reasonLabel: "Note (optional)",
  },
  terminated: {
    button: "End early",
    title: "End this match early",
    body: "The match is reported as terminated and the mentor's place is freed. This cannot be undone: to pair these two again, make a new match.",
    confirm: "End match",
    reasonLabel: "Reason",
  },
};

export function availableActions(status: string): Action[] {
  if (status === "active") return ["inactive", "terminated"];
  if (status === "inactive") return ["active", "terminated"];
  return [];
}

export default function MatchStatusActions({
  matchId,
  status,
  pairLabel,
}: {
  matchId: string;
  status: string;
  /** "Mentee name and mentor name", so each button says which pair it acts on. */
  pairLabel: string;
}) {
  const router = useRouter();
  const [action, setAction] = useState<Action | null>(null);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const actions = availableActions(status);
  if (actions.length === 0) return null;

  function close() {
    setAction(null);
    setReason("");
    setError(null);
  }

  async function submit() {
    if (!action) return;
    if (action === "terminated" && !reason.trim()) {
      setError("Give a reason for ending the match.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/mentorship/requests/${matchId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: action, reason: reason.trim() || undefined }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "The change could not be saved");
      }
      close();
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The change could not be saved");
    } finally {
      setSaving(false);
    }
  }

  const current = action ? ACTIONS[action] : null;
  const reasonId = `match-reason-${matchId}`;

  return (
    <>
      <div className="flex flex-wrap justify-end gap-2">
        {actions.map((a) => (
          <Button
            key={a}
            size="sm"
            variant={a === "terminated" ? "outline-destructive" : "outline"}
            onClick={() => setAction(a)}
            aria-label={`${ACTIONS[a].button}: ${pairLabel}`}
          >
            {ACTIONS[a].button}
          </Button>
        ))}
      </div>

      {current && (
        <Modal
          isOpen
          onClose={close}
          title={current.title}
          size="md"
          footer={
            <>
              <Button variant="outline" onClick={close} disabled={saving}>
                Cancel
              </Button>
              <Button
                variant={action === "terminated" ? "destructive" : "default"}
                onClick={submit}
                disabled={saving}
              >
                {saving ? "Saving..." : current.confirm}
              </Button>
            </>
          }
        >
          <p className="text-sm font-medium text-gray-900">{pairLabel}</p>
          <p className="mt-2 text-sm text-gray-600">{current.body}</p>

          {error && (
            <div role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              {error}
            </div>
          )}

          <div className="mt-4">
            <label htmlFor={reasonId} className="mb-1 block text-sm font-medium text-gray-700">
              {current.reasonLabel}
            </label>
            <textarea
              id={reasonId}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={500}
              aria-required={action === "terminated"}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:ring-1 focus:ring-primary-500"
            />
            <p className="mt-1 text-xs text-gray-600">Shown on the program report next to the status.</p>
          </div>
        </Modal>
      )}
    </>
  );
}
