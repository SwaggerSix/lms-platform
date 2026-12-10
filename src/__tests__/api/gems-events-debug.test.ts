import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/authorize", () => ({ authorize: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/integrations/gems/auth", () => ({ getAccessToken: vi.fn(async () => "test-token") }));

import { authorize } from "@/lib/auth/authorize";
import { createServiceClient } from "@/lib/supabase/service";
import { GET } from "@/app/api/integrations/gems/events-debug/route";

/**
 * A GEMS event carries customer, invoice and expense figures, and the GEMS
 * integration is not scoped to a tenant. This route must stay super-admin
 * only and must never echo a whole event back.
 */

const request = () => new NextRequest("http://localhost/api/integrations/gems/events-debug");

// Fictional event: the amount below must never appear in the response.
const FAKE_INVOICE_CENTS = 9876543;
const fakeEvent = {
  eventId: 1,
  eventCode: "TEST-0001",
  finalInvoiceAmount: FAKE_INVOICE_CENTS,
  customer: { customerName: "Example Agency" },
  instructor: { email: "instructor@example.test" },
  courseProduct: { productCode: "TST-101" },
  courseLocation: { isVirtual: true },
};

function mockIntegration() {
  const chain = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => ({
      data: { config: { api_base: "https://gems.example.test" }, is_active: true },
    }),
  };
  vi.mocked(createServiceClient).mockReturnValue({ from: () => chain } as never);
}

describe("GET /api/integrations/gems/events-debug", () => {
  beforeEach(() => {
    vi.mocked(authorize).mockReset();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ queryResults: { $values: [fakeEvent] } })))
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("asks for super_admin only, so a plain admin is refused", async () => {
    vi.mocked(authorize).mockResolvedValue({
      authorized: false,
      error: "Insufficient permissions",
      status: 403,
    } as never);

    const res = await GET(request());

    expect(authorize).toHaveBeenCalledWith("super_admin");
    expect(res.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns the event's shape but never the whole event or its money", async () => {
    vi.mocked(authorize).mockResolvedValue({ authorized: true } as never);
    mockIntegration();

    const res = await GET(request());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.first_event_keys).toContain("finalInvoiceAmount");
    expect(body).not.toHaveProperty("first_event_sample");
    const text = JSON.stringify(body);
    expect(text).not.toContain(String(FAKE_INVOICE_CENTS));
    expect(text).not.toContain("Example Agency");
  });
});
