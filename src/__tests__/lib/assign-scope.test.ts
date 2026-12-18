import { describe, it, expect } from "vitest";
import { assignScope, assignSoldBlocked, canEnrolOthers, selfEnrolBlocked } from "@/lib/enrollments/assign-scope";

describe("who can be picked on Assign Course", () => {
  it("a super admin can pick anyone", () => {
    expect(assignScope({ role: "super_admin", organization_id: null })).toEqual({ kind: "everyone" });
  });
  it("an org admin picks from their organization; without one, from their team", () => {
    expect(assignScope({ role: "admin", organization_id: "org1" })).toEqual({ kind: "organization", organizationId: "org1" });
    expect(assignScope({ role: "admin", organization_id: null })).toEqual({ kind: "team" });
  });
  it("a manager picks from their direct reports", () => {
    expect(assignScope({ role: "manager", organization_id: "org1" })).toEqual({ kind: "team" });
  });
  it("super admins, admins and managers may enrol someone else; learners and instructors may not", () => {
    expect(["super_admin", "admin", "manager"].every(canEnrolOthers)).toBe(true);
    expect(["learner", "instructor", "", null, undefined].some((r) => canEnrolOthers(r))).toBe(false);
  });
  it("a learner can't enrol themselves for free in a sold-or-assigned course; staff can, and open courses are unaffected", () => {
    expect(selfEnrolBlocked("assigned", "learner")).toBe(true);
    expect(selfEnrolBlocked("assigned", "instructor")).toBe(true);
    expect(selfEnrolBlocked("assigned", "super_admin")).toBe(false);
    expect(selfEnrolBlocked("assigned", "manager")).toBe(false);
    expect(selfEnrolBlocked("open", "learner")).toBe(false);
    expect(selfEnrolBlocked("approval", "learner")).toBe(false);
  });
  it("only a super admin can give someone a course that is sold in the store", () => {
    expect(assignSoldBlocked("assigned", "super_admin")).toBe(false);
    expect(assignSoldBlocked("assigned", "admin")).toBe(true);
    expect(assignSoldBlocked("assigned", "manager")).toBe(true);
    expect(assignSoldBlocked("open", "manager")).toBe(false);
    expect(assignSoldBlocked("approval", "admin")).toBe(false);
    expect(assignSoldBlocked(null, "manager")).toBe(false);
  });
});
