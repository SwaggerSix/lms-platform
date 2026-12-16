import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/lib/gems/authorize-gems", () => ({ authorizeGems: vi.fn() }));
vi.mock("next/navigation", () => ({
  // Like Next's own redirect(), this never returns.
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
  usePathname: () => "/gems/events",
}));

import { authorizeGems } from "@/lib/gems/authorize-gems";
import { requireGemsPage } from "@/lib/gems/page-guard";

// Who a GEMS page lets in, and which GEMS tabs each person is shown.

beforeEach(() => vi.mocked(authorizeGems).mockReset());
afterEach(() => vi.unstubAllGlobals());

describe("requireGemsPage", () => {
  it("sends someone who is not signed in to the login page", async () => {
    vi.mocked(authorizeGems).mockResolvedValue({ authorized: false, error: "Not authenticated", status: 401 } as never);
    await expect(requireGemsPage("gems.schedule")).rejects.toThrow("redirect:/login");
  });

  it("sends someone without the GEMS permission to their dashboard", async () => {
    vi.mocked(authorizeGems).mockResolvedValue({ authorized: false, error: "Insufficient permissions", status: 403 } as never);
    await expect(requireGemsPage("gems.schedule")).rejects.toThrow("redirect:/dashboard");
  });

  it("fails closed when access cannot be checked", async () => {
    vi.mocked(authorizeGems).mockResolvedValue({ authorized: false, error: "Internal server error", status: 500 } as never);
    await expect(requireGemsPage("gems.schedule")).rejects.toThrow("redirect:/dashboard");
  });

  it("asks for exactly the permissions the page names, and returns the caller's", async () => {
    vi.mocked(authorizeGems).mockResolvedValue({
      authorized: true,
      user: { id: "u-1", role: "manager" },
      gems: new Set(["gems.schedule"]),
    } as never);
    expect(await requireGemsPage("gems.schedule", "gems.finance.view")).toEqual({
      permissions: ["gems.schedule"],
      role: "manager",
    });
    expect(authorizeGems).toHaveBeenCalledWith("gems.schedule", "gems.finance.view");
  });
});

describe("GEMS tab bar", () => {
  // The tab bar caches the user's permissions for the page load, so each
  // case loads the modules afresh.
  async function renderTabs(permissions: string[]) {
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ permissions }) })));
    const { default: GemsTabs } = await import("@/components/layout/gems-tabs");
    render(<GemsTabs />);
  }

  it("shows a scheduler the record tabs but not Import or Access", async () => {
    await renderTabs(["gems.schedule"]);
    expect(await screen.findByRole("link", { name: "Customers" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Calendar" })).toHaveAttribute("href", "/gems/calendar");
    expect(screen.getByRole("link", { name: "Past Performance" })).toHaveAttribute("href", "/gems/reports/past-performance");
    expect(screen.queryByRole("link", { name: "Access" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Import" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Matching" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Compare" })).not.toBeInTheDocument();
  });

  it("shows someone who only administers GEMS the Import and Access tabs alone", async () => {
    await renderTabs(["gems.admin"]);
    expect(await screen.findByRole("link", { name: "Access" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Import" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Matching" })).toHaveAttribute("href", "/gems/matching");
    expect(screen.getByRole("link", { name: "Compare" })).toHaveAttribute("href", "/gems/comparison");
    expect(screen.queryByRole("link", { name: "Training Events" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Calendar" })).not.toBeInTheDocument();
    // The report is made of records, which administering GEMS alone does not open.
    expect(screen.queryByRole("link", { name: "Past Performance" })).not.toBeInTheDocument();
  });

  it("shows no tabs to someone with no GEMS permission", async () => {
    await renderTabs([]);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });
});
