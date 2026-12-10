import { NextRequest, NextResponse } from "next/server";
import type { z } from "zod";

// Shared request/response helpers for the GEMS API routes.

export function jsonError(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

/** Parse and validate a JSON body; returns a 400 response on failure. */
export async function readBody<T>(
  request: NextRequest,
  schema: z.ZodType<T>
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  const raw = await request.json().catch(() => undefined);
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { ok: true, data: parsed.data };
  const detail = parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join(", ");
  return { ok: false, response: jsonError(detail, 400) };
}

interface DbError {
  code?: string;
  message: string;
}

/**
 * Turn a database error into a response. The database enforces the GEMS
 * rules (locked events, unique codes, valid references), so its refusals
 * are the caller's to fix and are passed on; anything else is logged and
 * answered as a plain 500 with no detail.
 */
export function dbErrorResponse(context: string, error: DbError) {
  switch (error.code) {
    case "23503":
      return jsonError("A referenced record does not exist, or this record is still in use", 400);
    case "23505":
      return jsonError("That value is already in use", 409);
    case "23514":
    case "22023":
      return jsonError(error.message, 400);
    case "P0001": // raised by a GEMS rule, e.g. "Event 2027-001 is locked"
      return jsonError(error.message, 409);
    case "P0002":
    case "PGRST116": // no row matched
      return jsonError("Not found", 404);
    default:
      console.error(`${context} failed`, error);
      return jsonError("Internal server error", 500);
  }
}

/**
 * A page size and offset from ?limit=&offset=, bounded. The ceiling is
 * 1000 so a screen can load a whole pick list (customers, locations) in
 * one call; lists default to 50.
 */
export function paging(request: NextRequest, max = 1000): { limit: number; offset: number } {
  const p = request.nextUrl.searchParams;
  const int = (v: string | null, fallback: number) => {
    const n = v === null ? NaN : Number(v);
    return Number.isInteger(n) && n >= 0 ? n : fallback;
  };
  return { limit: Math.min(Math.max(int(p.get("limit"), 50), 1), max), offset: int(p.get("offset"), 0) };
}

/** Escape a user's search text for use inside an ilike pattern. */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
