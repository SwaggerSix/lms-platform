// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * Publishing an update to a live course: POST /api/courses/[slug]/versions
 * takes apply_to. "everyone" also moves learners in progress to the new
 * version; "new_only" (and no body, the old behavior) leaves them. And
 * POST …/versions/move-learners moves them to the live version later.
 */

let moved: number | null = 3;
let currentVersion: string | null = "v9";
const snapshot = vi.fn(async () => "v9");
const move = vi.fn(async () => moved);

vi.mock("@/lib/auth/authorize-permission", () => ({
  authorizePermission: async () => ({ authorized: true, user: { id: "admin1", role: "admin" } }),
}));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/courses/versioning", () => ({
  snapshotCourseVersion: () => snapshot(),
  moveInProgressEnrollments: () => move(),
  getCurrentCourseVersionId: async () => currentVersion,
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: () => {
      const q: any = {};
      q.select = () => q;
      q.eq = () => q;
      q.maybeSingle = async () => ({ data: { id: "c1", created_by: "admin1", status: "published" } });
      q.single = async () => ({ data: null });
      return q;
    },
  }),
}));

import { POST } from "@/app/api/courses/[slug]/versions/route";
import { POST as MOVE } from "@/app/api/courses/[slug]/versions/move-learners/route";

const ctx = { params: Promise.resolve({ slug: "aop" }) };
const post = (body?: unknown) =>
  POST(
    new NextRequest("http://localhost/api/courses/aop/versions", {
      method: "POST",
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
    }),
    ctx
  );

beforeEach(() => {
  moved = 3;
  currentVersion = "v9";
  snapshot.mockClear();
  move.mockClear();
});

describe("POST versions with apply_to", () => {
  it("everyone: publishes and moves learners in progress", async () => {
    const res = await post({ apply_to: "everyone" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ apply_to: "everyone", learners_moved: 3 });
    expect(move).toHaveBeenCalledOnce();
  });
  it("new_only, or no body: publishes without moving anyone", async () => {
    for (const body of [{ apply_to: "new_only" }, undefined]) {
      const res = await post(body);
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ apply_to: "new_only", learners_moved: 0 });
    }
    expect(move).not.toHaveBeenCalled();
  });
  it("rejects anything else before publishing", async () => {
    const res = await post({ apply_to: "some" });
    expect(res.status).toBe(400);
    expect(snapshot).not.toHaveBeenCalled();
  });
  it("treats a failed move as a partial success: live for new learners, with a warning", async () => {
    moved = null;
    const res = await post({ apply_to: "everyone" });
    expect(res.status).toBe(201);
    const d = await res.json();
    expect(d.learners_moved).toBeNull();
    expect(d.warning).toMatch(/live for new learners/);
  });
});

describe("POST versions/move-learners", () => {
  it("moves learners in progress to the live version", async () => {
    const res = await MOVE(new NextRequest("http://localhost/x", { method: "POST" }), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ learners_moved: 3 });
  });
  it("refuses when the course has no published version", async () => {
    currentVersion = null;
    const res = await MOVE(new NextRequest("http://localhost/x", { method: "POST" }), ctx);
    expect(res.status).toBe(409);
  });
});
