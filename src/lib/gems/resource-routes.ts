import { NextRequest, NextResponse } from "next/server";
import type { z } from "zod";
import { createServiceClient } from "@/lib/supabase/service";
import { authorizeGems } from "./authorize-gems";
import { dbErrorResponse, jsonError, likePattern, paging, readBody } from "./http";
import type { GemsPermission } from "./permissions";
import { uuidParam } from "./schemas";

// ─────────────────────────────────────────────────────────────────
// List / create / update handlers shared by the simple GEMS records
// (customers, locations, contacts). They differ only in table, columns,
// filters and schema, so each route file is a short declaration.
//
// None of these records carries money, so reading needs gems.schedule or
// gems.finance.view, and writing needs gems.schedule. There is no delete:
// records are deactivated (is_active), so events keep their references.
// ─────────────────────────────────────────────────────────────────

const READ: GemsPermission[] = ["gems.schedule", "gems.finance.view"];
const WRITE: GemsPermission[] = ["gems.schedule"];

export interface GemsResource {
  table: "gems_customers" | "gems_locations" | "gems_contacts";
  /** Columns returned to callers. */
  columns: string;
  orderBy: string;
  /** Query parameters matched exactly against a column of the same name. */
  filters: readonly string[];
  /** Columns searched by ?q=. */
  search: readonly string[];
  createSchema: z.ZodType<Record<string, unknown>>;
  updateSchema: z.ZodType<Record<string, unknown>>;
}

type Ctx = { params: Promise<{ id: string }> };

export function listAndCreate(resource: GemsResource) {
  async function GET(request: NextRequest) {
    const auth = await authorizeGems(...READ);
    if (!auth.authorized) return jsonError(auth.error, auth.status);

    const params = request.nextUrl.searchParams;
    const { limit, offset } = paging(request);
    let query = createServiceClient()
      .from(resource.table)
      .select(resource.columns, { count: "exact" })
      .order(resource.orderBy, { ascending: true })
      .range(offset, offset + limit - 1);

    for (const column of resource.filters) {
      const value = params.get(column);
      if (value === null) continue;
      if (column.endsWith("_id") && !uuidParam.safeParse(value).success) {
        return jsonError(`${column} must be a UUID`, 400);
      }
      query = query.eq(column, value);
    }
    if (params.get("include_inactive") !== "true") query = query.eq("is_active", true);
    const q = params.get("q")?.trim();
    if (q && resource.search.length > 0) {
      // Commas and parentheses would break PostgREST's or() syntax.
      const safe = likePattern(q.replace(/[,()]/g, " "));
      query = query.or(resource.search.map((c) => `${c}.ilike.${safe}`).join(","));
    }

    const { data, error, count } = await query;
    if (error) return dbErrorResponse(`GEMS list ${resource.table}`, error);
    return NextResponse.json({ items: data ?? [], total: count ?? 0, limit, offset });
  }

  async function POST(request: NextRequest) {
    const auth = await authorizeGems(...WRITE);
    if (!auth.authorized) return jsonError(auth.error, auth.status);
    const body = await readBody(request, resource.createSchema);
    if (!body.ok) return body.response;

    const { data, error } = await createServiceClient()
      .from(resource.table)
      .insert({ ...body.data, created_by: auth.user.id, updated_by: auth.user.id })
      .select(resource.columns)
      .single();
    if (error) return dbErrorResponse(`GEMS create ${resource.table}`, error);
    return NextResponse.json({ item: data }, { status: 201 });
  }

  return { GET, POST };
}

export function updateOne(resource: GemsResource) {
  async function PATCH(request: NextRequest, { params }: Ctx) {
    const auth = await authorizeGems(...WRITE);
    if (!auth.authorized) return jsonError(auth.error, auth.status);
    const { id } = await params;
    if (!uuidParam.safeParse(id).success) return jsonError("Not found", 404);
    const body = await readBody(request, resource.updateSchema);
    if (!body.ok) return body.response;
    if (Object.keys(body.data).length === 0) return jsonError("Nothing to update", 400);

    const { data, error } = await createServiceClient()
      .from(resource.table)
      .update({ ...body.data, updated_by: auth.user.id })
      .eq("id", id)
      .select(resource.columns)
      .single();
    if (error) return dbErrorResponse(`GEMS update ${resource.table}`, error);
    return NextResponse.json({ item: data });
  }

  return { PATCH };
}
