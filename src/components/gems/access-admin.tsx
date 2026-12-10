"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Modal } from "@/components/ui/modal";
import { PageIntro } from "@/components/ui/page-intro";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import GemsTabs from "@/components/layout/gems-tabs";
import { errorMessage, gemsFetch } from "@/lib/gems/client";
import { GEMS_PERMISSIONS, GEMS_PERMISSION_LABELS, type GemsPermission } from "@/lib/gems/permissions";
import { formatDateTime, personName } from "./format";
import { nameMap, useGemsLookups } from "./use-gems-lookups";

// Who has GEMS access: grant a permission to a person, or revoke one.
// Grants are never deleted, so the list doubles as the record of who had
// access and when. Only a super admin may grant or revoke "Administer
// GEMS"; the API enforces that, and this screen hides the choice to match.

interface Grant {
  id: string;
  user_id: string;
  permission: GemsPermission;
  reason: string | null;
  granted_by: string | null;
  granted_at: string;
  revoked_by: string | null;
  revoked_at: string | null;
  user: { id: string; email: string; first_name: string | null; last_name: string | null; role: string } | null;
}

const LOOKUPS = ["people"] as const;
const NEW_GRANT = { user_id: "", permission: "gems.schedule" as GemsPermission, reason: "" };

export default function AccessAdmin({ isSuperAdmin }: { isSuperAdmin: boolean }) {
  const toast = useToast();
  const { people } = useGemsLookups(LOOKUPS);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showRevoked, setShowRevoked] = useState(false);
  const [busy, setBusy] = useState(false);

  const [granting, setGranting] = useState(false);
  const [draft, setDraft] = useState(NEW_GRANT);
  const [revoking, setRevoking] = useState<Grant | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await gemsFetch<{ grants: Grant[] }>("/api/gems/access");
      setGrants(r.grants);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const peopleNames = useMemo(() => nameMap(people, personName), [people]);
  const shown = showRevoked ? grants : grants.filter((g) => g.revoked_at === null);
  const mayChange = (permission: GemsPermission) => permission !== "gems.admin" || isSuperAdmin;

  async function run(request: () => Promise<unknown>, done: string, close: () => void) {
    setBusy(true);
    try {
      await request();
      toast.success(done);
      close();
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function grant() {
    if (!draft.user_id) return toast.error("Choose a person");
    return run(
      () =>
        gemsFetch("/api/gems/access", {
          method: "POST",
          body: {
            user_id: draft.user_id,
            permission: draft.permission,
            ...(draft.reason.trim() ? { reason: draft.reason.trim() } : {}),
          },
        }),
      "Access granted",
      () => setGranting(false)
    );
  }

  const revoke = (g: Grant) =>
    run(() => gemsFetch(`/api/gems/access?id=${g.id}`, { method: "DELETE" }), "Access revoked", () => setRevoking(null));

  return (
    <div>
      <GemsTabs />
      <PageIntro
        title="GEMS Access"
        description="GEMS access is given to each person by name. An LMS admin has none until it is granted here."
        actions={
          <Button
            onClick={() => {
              setDraft(NEW_GRANT);
              setGranting(true);
            }}
          >
            <Plus className="h-4 w-4" /> Grant access
          </Button>
        }
      />

      <label className="mt-6 flex items-center gap-2 text-sm text-gray-700">
        <input type="checkbox" checked={showRevoked} onChange={(e) => setShowRevoked(e.target.checked)} />
        Show revoked access
      </label>

      <div className="mt-4 rounded-lg border border-gray-200 bg-white">
        {loadError ? (
          <EmptyState title="Could not load GEMS access" description={loadError} />
        ) : shown.length === 0 ? (
          <EmptyState
            title="Nobody has been granted GEMS access"
            description="Super admins can always use GEMS. Everyone else needs a grant."
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Person</TableHead>
                <TableHead>Permission</TableHead>
                <TableHead>Granted</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-24" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((g) => (
                <TableRow key={g.id}>
                  <TableCell>
                    <div className="font-medium text-gray-900">{g.user ? personName(g.user) : "Deleted user"}</div>
                    {g.user && <div className="text-xs text-gray-500">{g.user.email}</div>}
                  </TableCell>
                  <TableCell>{GEMS_PERMISSION_LABELS[g.permission]?.label ?? g.permission}</TableCell>
                  <TableCell>
                    <div className="whitespace-nowrap">{formatDateTime(g.granted_at)}</div>
                    {g.granted_by && <div className="text-xs text-gray-500">by {peopleNames.get(g.granted_by) ?? "a former user"}</div>}
                  </TableCell>
                  <TableCell>{g.reason ?? ""}</TableCell>
                  <TableCell>
                    {g.revoked_at === null ? (
                      <Badge size="sm" variant="success">Active</Badge>
                    ) : (
                      <>
                        <Badge size="sm" variant="outline">Revoked</Badge>
                        <div className="mt-1 text-xs text-gray-500">
                          {formatDateTime(g.revoked_at)}
                          {g.revoked_by && ` by ${peopleNames.get(g.revoked_by) ?? "a former user"}`}
                        </div>
                      </>
                    )}
                  </TableCell>
                  <TableCell>
                    {g.revoked_at === null && mayChange(g.permission) && (
                      <Button size="sm" variant="outline-destructive" onClick={() => setRevoking(g)}>
                        Revoke
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <Modal
        isOpen={granting}
        onClose={() => setGranting(false)}
        title="Grant GEMS access"
        footer={
          <>
            <Button variant="outline" onClick={() => setGranting(false)}>
              Cancel
            </Button>
            <Button onClick={grant} loading={busy}>
              Grant access
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Select
            label="Person"
            placeholder="Choose a person"
            value={draft.user_id}
            options={people.map((p) => ({ label: `${personName(p)} (${p.email})`, value: p.id }))}
            onChange={(v) => setDraft((d) => ({ ...d, user_id: v }))}
          />
          <Select
            label="Permission"
            value={draft.permission}
            options={GEMS_PERMISSIONS.filter(mayChange).map((p) => ({ label: GEMS_PERMISSION_LABELS[p].label, value: p }))}
            onChange={(v) => setDraft((d) => ({ ...d, permission: v as GemsPermission }))}
          />
          <p className="text-sm text-gray-500">{GEMS_PERMISSION_LABELS[draft.permission].description}</p>
          <Textarea
            label="Reason (optional, kept with the grant)"
            rows={2}
            value={draft.reason}
            onChange={(e) => setDraft((d) => ({ ...d, reason: e.target.value }))}
          />
        </div>
      </Modal>

      <Modal
        isOpen={revoking !== null}
        onClose={() => setRevoking(null)}
        title="Revoke GEMS access"
        footer={
          <>
            <Button variant="outline" onClick={() => setRevoking(null)}>
              Cancel
            </Button>
            <Button variant="destructive" loading={busy} onClick={() => revoking && revoke(revoking)}>
              Revoke access
            </Button>
          </>
        }
      >
        {revoking && (
          <p className="text-sm text-gray-700">
            {revoking.user ? personName(revoking.user) : "This person"} will lose “
            {GEMS_PERMISSION_LABELS[revoking.permission]?.label ?? revoking.permission}” straight away. The grant stays in
            this list as a record, and access can be granted again later.
          </p>
        )}
      </Modal>
    </div>
  );
}
