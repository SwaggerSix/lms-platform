import { getAccessToken } from "./auth";
import type {
  GemsConfig,
  GemsEventFilter,
  GemsTrainingEvent,
} from "./types";

// ─────────────────────────────────────────────────────────────────
// GEMS REST client — typed, read-only access to /api/*.
//
// All calls attach an Azure AD bearer token. The client only issues
// GET (lookups, event detail) and the POST /api/TrainingEvent search
// (which is a read despite the verb); it never mutates GEMS data.
// ─────────────────────────────────────────────────────────────────

const DOTNET_DATE_MIN = "0001-01-01";

/**
 * A non-2xx answer from GEMS. The message keeps the "failed: <status>" text
 * callers already match on; `status` lets new code check it directly.
 */
export class GemsApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "GemsApiError";
  }
}

/**
 * A 2xx answer from GEMS whose body was not JSON. `html` is true when the
 * body is a web page: GEMS serves its own app page, with status 200, for an
 * /api path it does not have, so this is how a missing endpoint shows up.
 * The message never quotes the body.
 */
export class GemsNotJsonError extends Error {
  constructor(message: string, readonly html: boolean) {
    super(message);
    this.name = "GemsNotJsonError";
  }
}

/**
 * Parse a .NET ISO date string, treating DateTime.MinValue
 * ("0001-01-01T00:00:00") as null ("not set").
 */
export function parseGemsDate(value: unknown): Date | null {
  if (typeof value !== "string" || value.length === 0) return null;
  if (value.startsWith(DOTNET_DATE_MIN)) return null;
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

/**
 * Date portion (YYYY-MM-DD) of a GEMS date, or null if unset.
 *
 * Read from the string itself: GEMS sends wall-clock .NET DateTimes with no
 * offset ("2026-05-04T00:00:00"), and parsing one with Date reads it in the
 * server's time zone, which can move it a day.
 */
export function gemsDatePart(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  if (!m || m[1] === DOTNET_DATE_MIN) return null;
  return m[1];
}

/**
 * Time portion (HH:MM:SS) of a GEMS time, or null if unset.
 *
 * .NET often carries a time of day on DateTime.MinValue's date
 * ("0001-01-01T09:30:00"), so the date is ignored here: only a missing time
 * or a bare MinValue ("0001-01-01T00:00:00") reads as unset.
 */
export function gemsTimePart(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?/.exec(value);
  if (!m) return null;
  const time = `${m[2]}:${m[3] ?? "00"}`;
  if (m[1] === DOTNET_DATE_MIN && time === "00:00:00") return null;
  return time;
}

/** Deepest nesting kept when expanding references; GEMS's graph links back on itself. */
const MAX_REF_DEPTH = 8;

/**
 * Resolve .NET reference preservation (ReferenceHandler.Preserve). GEMS
 * writes each object once, tagged `"$id"`, and every later occurrence in the
 * same response as `{ "$ref": "<id>" }`: in one search most events' customer,
 * instructor and course product were bare references to an object written
 * under an earlier event. Resolve against the whole response before rows are
 * split up.
 *
 * Returns a plain tree: each reference becomes a copy of its target, `$id`
 * tags are dropped, and a link back to an object already on the path (the
 * graph is cyclic: customer -> its POs -> customer) or past MAX_REF_DEPTH
 * becomes null. A reference to an id the response never defines is left as is.
 */
export function resolveRefs(data: unknown): unknown {
  const byId = new Map<string, object>();
  const collect = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(collect);
    if (!node || typeof node !== "object") return;
    const o = node as Record<string, unknown>;
    if (typeof o.$id === "string") byId.set(o.$id, o);
    for (const v of Object.values(o)) collect(v);
  };
  collect(data);

  const expand = (node: unknown, path: Set<object>, depth: number): unknown => {
    if (Array.isArray(node)) return node.map((v) => expand(v, path, depth));
    if (!node || typeof node !== "object") return node;
    let o = node as Record<string, unknown>;
    if (typeof o.$ref === "string") {
      const target = byId.get(o.$ref);
      if (!target) return o;
      o = target as Record<string, unknown>;
    }
    if (path.has(o) || depth > MAX_REF_DEPTH) return null;
    const inner = new Set(path).add(o);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) if (k !== "$id") out[k] = expand(v, inner, depth + 1);
    return out;
  };
  return expand(data, new Set(), 0);
}

/**
 * GEMS endpoints return collections in a variety of envelopes:
 *   - bare JSON array
 *   - `{ "$id": "...", "$values": [...] }`  (ReferenceHandler.Preserve)
 *   - `{ "queryResults": { "$values": [...] }, "totalCount": N, ... }`
 *     (the POST /api/TrainingEvent search shape)
 *   - other common envelope keys (data/value/items/results)
 *
 * This helper unwraps any of those — and crucially, descends one level
 * deeper if it finds e.g. `queryResults` that is itself a `$values` wrapper.
 */
function asArray<T>(data: unknown): T[] {
  if (Array.isArray(data)) return data as T[];
  if (!data || typeof data !== "object") return [];
  const obj = data as Record<string, unknown>;
  // Direct array under a known key.
  for (const key of [
    "$values",
    "queryResults",
    "data",
    "value",
    "items",
    "results",
    "Items",
    "Data",
    "Value",
    "Results",
  ]) {
    const v = obj[key];
    if (Array.isArray(v)) return v as T[];
    // Nested .NET wrapper: queryResults -> { $values: [...] }
    if (v && typeof v === "object") {
      const inner = (v as Record<string, unknown>).$values;
      if (Array.isArray(inner)) return inner as T[];
    }
  }
  return [];
}

/**
 * Best-effort decode of a JWT's payload (no signature validation; for
 * diagnostics only). Returns null if the string isn't a parseable JWT.
 */
export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
    const json = Buffer.from(b64 + pad, "base64").toString("utf8");
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Pluck the claims most relevant for diagnosing a GEMS 403: did we send
 * the right audience? scope? user identity? group membership?
 */
function summarizeClaims(claims: Record<string, unknown> | null): string {
  if (!claims) return "(unable to decode token)";
  const pick = (k: string) => {
    const v = claims[k];
    if (v === undefined) return null;
    if (Array.isArray(v)) {
      const arr = v as unknown[];
      return arr.length > 6 ? `[${arr.length} entries]` : JSON.stringify(arr);
    }
    return typeof v === "string" || typeof v === "number" || typeof v === "boolean"
      ? String(v)
      : JSON.stringify(v);
  };
  const fields = ["aud", "iss", "scp", "roles", "upn", "preferred_username", "oid", "appid", "groups"];
  return fields
    .map((f) => `${f}=${pick(f) ?? "—"}`)
    .filter((s) => !s.endsWith("=—"))
    .join(", ");
}

export class GemsClient {
  constructor(private readonly config: GemsConfig) {}

  private get base(): string {
    if (!this.config.api_base) {
      throw new Error("GEMS API URL is required");
    }
    return this.config.api_base.replace(/\/+$/, "");
  }

  private async authHeaders(): Promise<Record<string, string>> {
    const token = await getAccessToken(this.config);
    return {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    };
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${this.base}${path}`, {
      ...init,
      headers: { ...(await this.authHeaders()), ...(init?.headers ?? {}) },
    });
    if (!response.ok) {
      throw new GemsApiError(
        `GEMS API ${init?.method ?? "GET"} ${path} failed: ${response.status} ${response.statusText}`,
        response.status
      );
    }
    const body = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      const html = body.trimStart().startsWith("<");
      throw new GemsNotJsonError(
        `GEMS API ${init?.method ?? "GET"} ${path} answered with ${html ? "a web page instead of data" : "something that is not JSON"}`,
        html
      );
    }
    return resolveRefs(parsed) as T;
  }

  /**
   * Verify connectivity + auth. On 4xx responses, include a one-line
   * summary of the token's claims so an admin can see whether the right
   * `aud`, `scp`, `upn` etc. are being sent. Diagnostics only — the
   * token itself is never logged or returned.
   */
  async testConnection(): Promise<{ success: boolean; message: string }> {
    try {
      await this.searchTrainingEvents({});
      return { success: true, message: "Successfully connected to GEMS" };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      let diag = "";
      try {
        const token = await getAccessToken(this.config);
        diag = ` | Token claims: ${summarizeClaims(decodeJwtPayload(token))}`;
      } catch {
        diag = " | (token unavailable for diagnostics)";
      }
      return { success: false, message: `Connection failed: ${message}${diag}` };
    }
  }

  /** POST /api/TrainingEvent — search/filter the event list. */
  async searchTrainingEvents(
    filter: GemsEventFilter
  ): Promise<GemsTrainingEvent[]> {
    return (await this.searchTrainingEventsPage(filter)).events;
  }

  /**
   * Like searchTrainingEvents, plus GEMS's own `totalCount` when it reports
   * one. A totalCount above events.length means GEMS cut the list short.
   */
  async searchTrainingEventsPage(
    filter: GemsEventFilter
  ): Promise<{ events: GemsTrainingEvent[]; totalCount: number | null }> {
    const raw = await this.request<unknown>("/api/TrainingEvent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(filter),
    });
    const totalCount =
      raw && typeof raw === "object" && typeof (raw as Record<string, unknown>).totalCount === "number"
        ? ((raw as Record<string, unknown>).totalCount as number)
        : null;
    return { events: asArray<GemsTrainingEvent>(raw), totalCount };
  }

  /** GET /api/TrainingEvent/{eventId} — full event detail (eventId is an integer). */
  async getTrainingEvent(eventId: number | string): Promise<GemsTrainingEvent> {
    return this.request<GemsTrainingEvent>(
      `/api/TrainingEvent/${encodeURIComponent(String(eventId))}`
    );
  }

  // ─── Reference / lookup endpoints (all GET, JSON arrays) ───────

  /** GET any list endpoint (e.g. "/api/SIN"), unwrapped to its rows. */
  async getList(path: string): Promise<unknown[]> {
    return asArray<unknown>(await this.request<unknown>(path));
  }

  async getInstructors() {
    return asArray<unknown>(await this.request<unknown>("/api/Instructor"));
  }
  async getCustomers() {
    return asArray<unknown>(await this.request<unknown>("/api/Customer/"));
  }
  async getCourseProducts(): Promise<GemsCourseProductCatalog[]> {
    return asArray<GemsCourseProductCatalog>(
      await this.request<unknown>("/api/CourseProduct")
    );
  }
  async getCourseLocations() {
    return asArray<unknown>(await this.request<unknown>("/api/CourseLocation"));
  }
  async getDivisions() {
    return asArray<unknown>(await this.request<unknown>("/api/Division"));
  }
}

/**
 * GEMS course-catalog row as returned by GET /api/CourseProduct. Field
 * names mirror the TrainingEvent.courseProduct nested object.
 */
export interface GemsCourseProductCatalog {
  courseProductId: number;
  productDescription: string;
  productCode: string;
  min?: number;
  max?: number;
  sinnumber?: string;
}
