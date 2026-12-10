"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { PageIntro } from "@/components/ui/page-intro";
import { Select, type SelectOption } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import GemsTabs from "@/components/layout/gems-tabs";
import { errorMessage, gemsFetch } from "@/lib/gems/client";
import { formChanges } from "./format";
import { locationLabel, nameMap, optionsFor, useGemsLookups, type LookupName } from "./use-gems-lookups";

// ─────────────────────────────────────────────────────────────────
// One list-and-edit screen for the simple GEMS records (customers,
// locations, contacts). Each page passes a config naming its API
// endpoint, table columns and form fields; this component does the
// loading, searching, paging and the create/edit dialog.
// ─────────────────────────────────────────────────────────────────

export type Row = Record<string, unknown> & { id: string; is_active?: boolean };

export interface FieldDef {
  key: string;
  label: string;
  type?: "text" | "email" | "textarea" | "select" | "checkbox";
  required?: boolean;
  /** Fixed choices, or a customer or location picker. */
  options?: SelectOption[] | "customers" | "locations";
  /** Value a new record starts with. */
  initial?: string | boolean;
}

export interface ColumnDef {
  label: string;
  value: (row: Row, lookups: Lookups) => string;
}

export interface Lookups {
  customerName: (id: unknown) => string;
}

export interface RecordsConfig {
  title: string;
  description: string;
  /** e.g. "/api/gems/customers" */
  endpoint: string;
  singular: string;
  columns: ColumnDef[];
  fields: FieldDef[];
  /** Show a customer filter above the list. */
  filterByCustomer?: boolean;
}

const PAGE_SIZE = 100;
const NONE: SelectOption = { label: "— None —", value: "" };

export default function GemsRecords({ config, canEdit }: { config: RecordsConfig; canEdit: boolean }) {
  const toast = useToast();
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [includeInactive, setIncludeInactive] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [editing, setEditing] = useState<Row | "new" | null>(null);
  const [form, setForm] = useState<Record<string, string | boolean>>({});
  const [saving, setSaving] = useState(false);

  // Load only the pick lists this record's filter and form use.
  const needs = useMemo(() => {
    const names = new Set<LookupName>();
    if (config.filterByCustomer) names.add("customers");
    for (const f of config.fields) if (typeof f.options === "string") names.add(f.options);
    return [...names];
  }, [config]);
  const { customers, locations, error: lookupError } = useGemsLookups(needs);
  useEffect(() => {
    if (lookupError) toast.error(lookupError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookupError]);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
    if (search.trim()) params.set("q", search.trim());
    if (customerId) params.set("customer_id", customerId);
    if (includeInactive) params.set("include_inactive", "true");
    try {
      const r = await gemsFetch<{ items: Row[]; total: number }>(`${config.endpoint}?${params}`);
      setRows(r.items);
      setTotal(r.total);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [config.endpoint, offset, search, customerId, includeInactive]);

  // Wait briefly after typing so each keystroke is not its own request.
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  const lookups: Lookups = useMemo(() => {
    const byId = nameMap(customers, (c) => c.name);
    return { customerName: (id) => (typeof id === "string" ? byId.get(id) ?? "" : "") };
  }, [customers]);

  /** Dropdown choices for a form field, keeping the record's current pick. */
  function fieldOptions(f: FieldDef): SelectOption[] {
    const selected = String(form[f.key] ?? "");
    if (f.options === "customers") return optionsFor(customers, (c) => c.name, selected);
    if (f.options === "locations") return optionsFor(locations, locationLabel, selected);
    return f.options ?? [];
  }

  function open(target: Row | "new") {
    const values: Record<string, string | boolean> = {};
    for (const f of config.fields) {
      const current = target === "new" ? f.initial : target[f.key];
      values[f.key] = f.type === "checkbox" ? Boolean(current ?? false) : String(current ?? "");
    }
    setForm(values);
    setEditing(target);
  }

  async function save() {
    if (editing === null) return;
    const missing = config.fields.find((f) => f.required && form[f.key] === "");
    if (missing) return toast.error(`${missing.label} is required`);
    const body = formChanges(form, editing === "new" ? null : editing);
    if (Object.keys(body).length === 0) return setEditing(null);

    setSaving(true);
    try {
      if (editing === "new") await gemsFetch(config.endpoint, { method: "POST", body });
      else await gemsFetch(`${config.endpoint}/${editing.id}`, { method: "PATCH", body });
      toast.success(`${config.singular} saved`);
      setEditing(null);
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const set = (key: string, value: string | boolean) => setForm((f) => ({ ...f, [key]: value }));

  return (
    <div>
      <GemsTabs />
      <PageIntro
        title={config.title}
        description={config.description}
        actions={
          canEdit ? (
            <Button onClick={() => open("new")}>
              <Plus className="h-4 w-4" /> New {config.singular.toLowerCase()}
            </Button>
          ) : undefined
        }
      />

      <div className="mt-6 flex flex-wrap items-end gap-3">
        <div className="w-64">
          <Input
            label="Search"
            value={search}
            onChange={(e) => {
              setOffset(0);
              setSearch(e.target.value);
            }}
          />
        </div>
        {config.filterByCustomer && (
          <div className="w-64">
            <Select
              label="Customer"
              value={customerId}
              options={[{ label: "All customers", value: "" }, ...optionsFor(customers, (c) => c.name)]}
              onChange={(v) => {
                setOffset(0);
                setCustomerId(v);
              }}
            />
          </div>
        )}
        <label className="flex h-10 items-center gap-2 text-sm text-gray-700">
          <input
            type="checkbox"
            checked={includeInactive}
            onChange={(e) => {
              setOffset(0);
              setIncludeInactive(e.target.checked);
            }}
          />
          Show inactive
        </label>
      </div>

      <div className="mt-4 rounded-lg border border-gray-200 bg-white">
        {loadError ? (
          <EmptyState title={`Could not load ${config.title.toLowerCase()}`} description={loadError} />
        ) : !loading && rows.length === 0 ? (
          <EmptyState
            title={`No ${config.title.toLowerCase()} found`}
            description={canEdit ? `Add one with "New ${config.singular.toLowerCase()}".` : undefined}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {config.columns.map((c) => (
                  <TableHead key={c.label}>{c.label}</TableHead>
                ))}
                <TableHead>Status</TableHead>
                {canEdit && <TableHead className="w-20" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  {config.columns.map((c) => (
                    <TableCell key={c.label}>{c.value(row, lookups)}</TableCell>
                  ))}
                  <TableCell>
                    <Badge size="sm" variant={row.is_active === false ? "outline" : "success"}>
                      {row.is_active === false ? "Inactive" : "Active"}
                    </Badge>
                  </TableCell>
                  {canEdit && (
                    <TableCell>
                      <Button size="sm" variant="outline" onClick={() => open(row)}>
                        Edit
                      </Button>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      {total > PAGE_SIZE && (
        <div className="mt-3 flex items-center justify-between text-sm text-gray-600">
          <span>
            {offset + 1}–{Math.min(offset + PAGE_SIZE, total)} of {total}
          </span>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
              Previous
            </Button>
            <Button size="sm" variant="outline" disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>
              Next
            </Button>
          </div>
        </div>
      )}

      <Modal
        isOpen={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === "new" ? `New ${config.singular.toLowerCase()}` : `Edit ${config.singular.toLowerCase()}`}
        size="lg"
        footer={
          <>
            <Button variant="outline" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button onClick={save} loading={saving}>
              Save
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {config.fields.map((f) => {
            const label = f.required ? `${f.label} *` : f.label;
            // An id of its own: the shared inputs derive theirs from the label,
            // which a filter above may share (both are called "Customer").
            const id = `record-${f.key}`;
            if (f.type === "checkbox") {
              return (
                <label key={f.key} className="flex items-center gap-2 text-sm text-gray-700 sm:col-span-2">
                  <input type="checkbox" checked={form[f.key] === true} onChange={(e) => set(f.key, e.target.checked)} />
                  {f.label}
                </label>
              );
            }
            if (f.type === "select") {
              const options = fieldOptions(f);
              return (
                <Select
                  key={f.key}
                  id={id}
                  label={label}
                  value={String(form[f.key] ?? "")}
                  options={f.required ? options : [NONE, ...options]}
                  onChange={(v) => set(f.key, v)}
                />
              );
            }
            if (f.type === "textarea") {
              return (
                <div key={f.key} className="sm:col-span-2">
                  <Textarea id={id} label={label} rows={3} value={String(form[f.key] ?? "")} onChange={(e) => set(f.key, e.target.value)} />
                </div>
              );
            }
            return (
              <Input
                key={f.key}
                id={id}
                label={label}
                type={f.type === "email" ? "email" : "text"}
                value={String(form[f.key] ?? "")}
                onChange={(e) => set(f.key, e.target.value)}
              />
            );
          })}
        </div>
      </Modal>
    </div>
  );
}
