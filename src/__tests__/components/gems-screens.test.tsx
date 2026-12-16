import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => "/gems/events",
  useRouter: () => ({ push }),
}));

import GemsRecords from "@/components/gems/gems-records";
import { RECORD_CONFIGS } from "@/components/gems/record-configs";
import EventsList from "@/components/gems/events-list";
import EventDetail from "@/components/gems/event-detail";
import AccessAdmin from "@/components/gems/access-admin";
import ImportAdmin from "@/components/gems/import-admin";
import EventsCalendar from "@/components/gems/events-calendar";
import MatchingAdmin from "@/components/gems/matching-admin";
import ComparisonAdmin from "@/components/gems/comparison-admin";
import PastPerformanceReportScreen from "@/components/gems/past-performance-report";

// The GEMS screens against a stand-in API: what they show, what they hide
// from someone who may only read, and exactly what they send. All data is
// fictional.

const EVENT = "bbbbbbbb-0000-4000-8000-000000000001";
const CUSTOMER = { id: "c-1", name: "Example Agency", customer_code: "EXA", city: "Springfield", state: "IL", phone: null, notes: null, is_active: true };
const PERSON = { id: "u-1", first_name: "Ada", last_name: "Example", email: "ada@example.test", role: "instructor" };
const REFERENCE = {
  statuses: [
    { code: "tentative", label: "Tentative", is_active: true },
    { code: "scheduled", label: "Scheduled", is_active: true },
  ],
  divisions: [],
  courses: [{ id: "course-1", title: "Sample Course", status: "published", slug: "sample-course", gems_course_code: "SC-101" }],
};
const EVENT_ITEM = {
  id: EVENT, event_code: "2027-014", status_code: "tentative", event_type: "course",
  course_id: "course-1", course_product_code: "SC-101", customer_id: "c-1",
  start_date: "2027-03-01", end_date: "2027-03-02", start_time: "09:00:00", end_time: null,
  expected_students: 10, length_days: 2, instructor_user_id: "u-1",
  deliver_materials_by_email: false, deliver_materials_by_print: true,
  locked: false, archived: false,
};

interface Sent { method: string; url: string; body: unknown }

/** Stand-in for fetch: answers by URL, and records every write. */
function api(overrides: Record<string, unknown> = {}) {
  const sent: Sent[] = [];
  const answers: Record<string, unknown> = {
    "/api/gems/me": { permissions: ["gems.schedule"] },
    "/api/gems/reference": REFERENCE,
    "/api/gems/people": { people: [PERSON] },
    "/api/gems/customers": { items: [CUSTOMER], total: 1 },
    "/api/gems/locations": { items: [], total: 0 },
    "/api/gems/contacts": { items: [], total: 0 },
    "/api/gems/events": { items: [{ ...EVENT_ITEM, customer: { id: "c-1", name: "Example Agency" } }], total: 1 },
    [`/api/gems/events/${EVENT}`]: { item: EVENT_ITEM, status_history: [], class_sessions: [] },
    "/api/gems/access": { grants: [] },
    ...overrides,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const path = input.split("?")[0];
      if (method !== "GET") {
        sent.push({ method, url: input, body: init?.body ? JSON.parse(init.body as string) : undefined });
        // A write is answered by an override keyed "POST /path", else as a saved event.
        const written = answers[`${method} ${path}`] ?? { item: { id: EVENT, event_code: "2027-015" } };
        return { ok: true, status: 200, json: async () => written };
      }
      return { ok: path in answers, status: path in answers ? 200 : 404, json: async () => answers[path] ?? { error: "Not found" } };
    })
  );
  return sent;
}

beforeEach(() => push.mockReset());
afterEach(() => vi.unstubAllGlobals());

describe("customers screen", () => {
  it("lists customers, and offers no New or Edit to someone who may only read", async () => {
    api();
    render(<GemsRecords config={RECORD_CONFIGS.customers} canEdit={false} />);
    expect(await screen.findByText("Example Agency")).toBeInTheDocument();
    expect(screen.getByText("Springfield, IL")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /new customer/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
  });

  it("sends only the fields that changed when a customer is edited", async () => {
    const sent = api();
    const user = userEvent.setup();
    render(<GemsRecords config={RECORD_CONFIGS.customers} canEdit />);
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await user.type(screen.getByLabelText("Phone"), "555-0100");
    await user.clear(screen.getByLabelText("City"));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "PATCH", url: "/api/gems/customers/c-1", body: { phone: "555-0100", city: null } });
  });

  it("offers the email, country and sponsor that come from GEMS", async () => {
    const sent = api();
    const user = userEvent.setup();
    render(<GemsRecords config={RECORD_CONFIGS.customers} canEdit />);
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await user.type(screen.getByLabelText("Email"), "office@example.test");
    await user.type(screen.getByLabelText("Country"), "Exampleland");
    await user.type(screen.getByLabelText("Sponsor"), "Example Sponsor");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ email: "office@example.test", country: "Exampleland", sponsor: "Example Sponsor" });
  });

  it("does not send a new customer without a name", async () => {
    const sent = api();
    const user = userEvent.setup();
    render(<GemsRecords config={RECORD_CONFIGS.customers} canEdit />);
    await user.click(await screen.findByRole("button", { name: /new customer/i }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(sent).toHaveLength(0);
    await user.type(screen.getByLabelText("Name *"), "Second Agency");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "POST", url: "/api/gems/customers", body: { name: "Second Agency", is_active: true } });
  });
});

describe("training events list", () => {
  it("shows each event with its customer, course, instructor and status", async () => {
    api();
    render(<EventsList canEdit={false} />);
    const link = await screen.findByRole("link", { name: "2027-014" });
    expect(link).toHaveAttribute("href", `/gems/events/${EVENT}`);
    const row = link.closest("tr")!;
    await waitFor(() => expect(within(row).getByText("Sample Course")).toBeInTheDocument());
    expect(within(row).getByText("Example Agency")).toBeInTheDocument();
    expect(within(row).getByText("Ada Example")).toBeInTheDocument();
    expect(within(row).getByText("Tentative")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /new event/i })).not.toBeInTheDocument();
  });

  it("creates an event with the course's product code and opens it", async () => {
    const sent = api();
    const user = userEvent.setup();
    render(<EventsList canEdit />);
    await screen.findByRole("link", { name: "2027-014" });
    await user.click(screen.getByRole("button", { name: /new event/i }));
    fireEvent.change(screen.getByLabelText("Start date *"), { target: { value: "2027-05-10" } });
    await user.selectOptions(screen.getByLabelText("Course", { selector: "#new-event-course" }), "course-1");
    await user.click(screen.getByRole("button", { name: "Create event" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/gems/events/${EVENT}`));
    expect(sent[0]).toEqual({
      method: "POST",
      url: "/api/gems/events",
      body: {
        start_date: "2027-05-10",
        end_date: "2027-05-10", // follows the start date until set
        event_type: "course",
        status_code: "tentative",
        course_id: "course-1",
        course_product_code: "SC-101",
      },
    });
  });
});

describe("event page", () => {
  it("saves only the changed fields, with numbers as numbers", async () => {
    const sent = api();
    const user = userEvent.setup();
    render(<EventDetail eventId={EVENT} canEdit />);
    const students = await screen.findByLabelText("Expected students");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.clear(students);
    await user.type(students, "12");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    // start_time came back as 09:00:00 and shows as 09:00; that is not a change.
    expect(sent[0]).toEqual({ method: "PATCH", url: `/api/gems/events/${EVENT}`, body: { expected_students: 12 } });
  });

  it("keeps status, lock and archive apart from unsaved edits", async () => {
    api();
    const user = userEvent.setup();
    render(<EventDetail eventId={EVENT} canEdit />);
    await user.type(await screen.findByLabelText("GEMS product code"), "X");
    for (const name of ["Change status", "Lock", "Archive"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
  });

  it("disables a locked event's fields and unlocks it with a request of its own", async () => {
    const sent = api({ [`/api/gems/events/${EVENT}`]: { item: { ...EVENT_ITEM, locked: true }, status_history: [], class_sessions: [] } });
    const user = userEvent.setup();
    render(<EventDetail eventId={EVENT} canEdit />);
    expect(await screen.findByLabelText("Expected students")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Change status" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Archive" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ locked: false });
  });

  it("changes status through the status route, with the reason", async () => {
    const sent = api();
    const user = userEvent.setup();
    render(<EventDetail eventId={EVENT} canEdit />);
    await user.click(await screen.findByRole("button", { name: "Change status" }));
    const dialog = screen.getByRole("dialog");
    await user.selectOptions(within(dialog).getByLabelText("New status"), "scheduled");
    await user.type(within(dialog).getByLabelText(/reason/i), "Confirmed by customer");
    await user.click(within(dialog).getByRole("button", { name: "Change status" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      method: "POST",
      url: `/api/gems/events/${EVENT}/status`,
      body: { status_code: "scheduled", reason: "Confirmed by customer" },
    });
  });

  it("offers the customer's own and shared locations, and keeps the saved one whoever it belongs to", async () => {
    const location = (id: string, name: string, customer_id: string | null) => ({
      id, name, customer_id, location_type: "training", city: null, is_active: true,
    });
    api({
      "/api/gems/locations": {
        items: [
          location("l-own", "Agency Room 204", "c-1"),
          location("l-shared", "Shared Conference Center", null),
          location("l-other", "Another Customer Site", "c-2"),
          location("l-saved", "Saved Elsewhere Site", "c-2"),
        ],
        total: 4,
      },
      [`/api/gems/events/${EVENT}`]: {
        item: { ...EVENT_ITEM, training_location_id: "l-saved", instructor_user_id: "u-gone" },
        status_history: [],
        class_sessions: [],
      },
    });
    const user = userEvent.setup();
    render(<EventDetail eventId={EVENT} canEdit />);
    const picker = (await screen.findByLabelText("Training location")) as HTMLSelectElement;
    await waitFor(() => expect(picker.selectedOptions[0].textContent).toBe("Saved Elsewhere Site"));
    expect([...picker.options].map((o) => o.textContent)).toEqual([
      "— None —", "Agency Room 204", "Shared Conference Center", "Saved Elsewhere Site",
    ]);
    // Someone who has left is not in the staff list; the field still shows it is filled.
    await user.click(screen.getByRole("tab", { name: "People" }));
    const instructor = screen.getByLabelText("Instructor") as HTMLSelectElement;
    expect(instructor.selectedOptions[0].textContent).toBe("(no longer available)");
  });

  it("shows the event read-only to someone who may not edit", async () => {
    api();
    render(<EventDetail eventId={EVENT} canEdit={false} />);
    expect(await screen.findByLabelText("Expected students")).toBeDisabled();
    for (const name of ["Save", "Change status", "Lock", "Archive"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });

  describe("class sessions", () => {
    const SESSION = {
      ilt_session_id: "s-1", title: "Sample Course 2027-014", session_date: "2027-03-01",
      start_time: "09:00:00", end_time: "17:00:00", timezone: "America/New_York", status: "scheduled",
      course_id: "course-1", course_title: "Sample Course", on_roster: 8, attended: 6, absent: 1,
    };
    async function openTab(sessions: unknown[], isAdmin = false) {
      api({ [`/api/gems/events/${EVENT}`]: { item: EVENT_ITEM, status_history: [], class_sessions: sessions } });
      render(<EventDetail eventId={EVENT} canEdit={false} isAdmin={isAdmin} />);
      await userEvent.setup().click(await screen.findByRole("tab", { name: "Class sessions" }));
    }

    it("lists the linked sessions with how many are on the roster and attended", async () => {
      await openTab([SESSION]);

      expect(screen.getByText(/1 class session linked/)).toBeInTheDocument();
      const row = screen.getByRole("row", { name: /Sample Course 2027-014/ });
      expect(within(row).getAllByRole("cell").map((c) => c.textContent)).toEqual([
        "Mar 1, 2027", "09:00 – 17:00 America/New_York", "Sample Course 2027-014Course: Sample Course", "Scheduled", "8", "6", "1",
      ]);
      expect(screen.getByText("Expected students: 10.")).toBeInTheDocument();
      expect(screen.queryByText(/different LMS course/)).not.toBeInTheDocument();
      // Rosters are on admin pages: no link for someone who cannot open them.
      expect(screen.getByText(/which LMS administrators can open/)).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "open class sessions" })).not.toBeInTheDocument();
    });

    it("points out a session filed under another course, and gives an administrator the way to the rosters", async () => {
      await openTab([{ ...SESSION, course_id: "course-9", course_title: "Draft Course", status: "cancelled" }], true);

      const row = screen.getByRole("row", { name: /Sample Course 2027-014/ });
      expect(within(row).getByText("This session is under a different LMS course from the event.")).toBeInTheDocument();
      expect(within(row).getByText("Cancelled")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "open class sessions" })).toHaveAttribute("href", "/admin/ilt-sessions");
    });

    it("shows each day's own counts for an event with several sessions, with no total", async () => {
      await openTab([SESSION, { ...SESSION, ilt_session_id: "s-2", session_date: "2027-03-02", on_roster: 5 }]);
      expect(screen.getByText(/2 class sessions linked/)).toBeInTheDocument();
      const counts = screen.getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[4].textContent);
      expect(counts).toEqual(["8", "5"]);
      // The same students attend each day, so adding the days up would overstate them.
      expect(screen.queryByText(/13/)).not.toBeInTheDocument();
    });

    it("says when no session is linked yet", async () => {
      await openTab([]);
      expect(screen.getByText(/No LMS class session is linked to this event yet/)).toBeInTheDocument();
      expect(screen.queryByText(/class sessions? linked/)).not.toBeInTheDocument();
      expect(screen.queryByRole("table")).not.toBeInTheDocument();
    });
  });
});

describe("calendar", () => {
  const requests = () => vi.mocked(fetch).mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith("/api/gems/events?"));
  const NAME = "2027-014, Sample Course, Example Agency, Ada Example, Mar 1, 2027 – Mar 2, 2027, Tentative";
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("shows a month with each event on every day it covers, linked to the event", async () => {
    api();
    render(<EventsCalendar initialMonth="2027-03" />);

    expect(await screen.findByRole("heading", { name: "March 2027" })).toBeInTheDocument();
    // The event runs 1–2 March: one entry on each day, described in full for a screen reader.
    const entries = await screen.findAllByRole("link", { name: NAME });
    expect(entries).toHaveLength(2);
    expect(entries[0]).toHaveAttribute("href", `/gems/events/${EVENT}`);
    expect(entries[0]).toHaveTextContent("2027-014 Sample Course");
    const cells = screen.getAllByRole("cell");
    expect(cells).toHaveLength(35);
    expect(cells.filter((c) => within(c).queryByRole("link")).map((c) => c.textContent!.slice(0, 12))).toEqual(["1Mar 1, 2027", "2Mar 2, 2027"]);
    // Asks for the whole grid, 28 Feb to 3 Apr, including events already under way on its first day.
    expect(requests()).toEqual(["/api/gems/events?ends_from=2027-02-28&to=2027-04-03&limit=1000"]);
  });

  it("moves by month and by year, and keeps the month in the address", async () => {
    api();
    const user = userEvent.setup();
    render(<EventsCalendar initialMonth="2027-03" />);
    await screen.findByRole("heading", { name: "March 2027" });

    await user.click(screen.getByRole("button", { name: "Next month" }));
    expect(await screen.findByRole("heading", { name: "April 2027" })).toBeInTheDocument();
    expect(window.location.pathname + window.location.search).toBe("/gems/calendar?month=2027-04");
    await waitFor(() => expect(requests().at(-1)).toBe("/api/gems/events?ends_from=2027-03-28&to=2027-05-01&limit=1000"));

    await user.click(screen.getByRole("button", { name: "Previous year" }));
    expect(await screen.findByRole("heading", { name: "April 2026" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Previous month" }));
    await user.click(screen.getByRole("button", { name: "Next year" }));
    expect(await screen.findByRole("heading", { name: "March 2027" })).toBeInTheDocument();
    expect(window.location.search).toBe("?month=2027-03");
  });

  it("opens on this month when the address names none, and marks today", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2027, 2, 15, 9));
    try {
      api();
      const user = userEvent.setup();
      render(<EventsCalendar initialMonth={null} />);
      expect(await screen.findByRole("heading", { name: "March 2027" })).toBeInTheDocument();
      expect(screen.getByText("Mar 15, 2027, today")).toBeInTheDocument();
      expect(screen.getAllByText(/, today$/)).toHaveLength(1);

      await user.click(screen.getByRole("button", { name: "Next year" }));
      await screen.findByRole("heading", { name: "March 2028" });
      await user.click(screen.getByRole("button", { name: "Today" }));
      expect(await screen.findByRole("heading", { name: "March 2027" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("filters by status and customer", async () => {
    api();
    const user = userEvent.setup();
    render(<EventsCalendar initialMonth="2027-03" />);
    await screen.findAllByRole("link", { name: NAME });

    await user.selectOptions(screen.getByLabelText("Status"), "scheduled");
    await user.selectOptions(screen.getByLabelText("Customer"), "c-1");
    await waitFor(() =>
      expect(requests().at(-1)).toBe("/api/gems/events?ends_from=2027-02-28&to=2027-04-03&limit=1000&status=scheduled&customer_id=c-1")
    );
  });

  it("does not show an earlier month's events when its answer arrives late", async () => {
    api();
    const answer = (items: unknown[]) => ({ ok: true, status: 200, json: async () => ({ items, total: items.length }) });
    const march = { ...EVENT_ITEM, customer: null };
    const april = { ...EVENT_ITEM, id: "april-event", event_code: "2027-020", start_date: "2027-04-12", end_date: "2027-04-12", customer: null };
    let releaseMarch = () => {};
    const others = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((async (input: string, init?: RequestInit) => {
      if (!input.startsWith("/api/gems/events?")) return others(input, init);
      if (input.includes("ends_from=2027-02-28")) {
        await new Promise<void>((resolve) => (releaseMarch = resolve));
        return answer([march]);
      }
      return answer([april]);
    }) as never);
    const user = userEvent.setup();
    render(<EventsCalendar initialMonth="2027-03" />);
    await screen.findByRole("heading", { name: "March 2027" });

    await user.click(screen.getByRole("button", { name: "Next month" }));
    expect(await screen.findByRole("link", { name: /^2027-020/ })).toBeInTheDocument();
    releaseMarch();
    await new Promise((r) => setTimeout(r, 30));

    expect(screen.getByRole("link", { name: /^2027-020/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^2027-014/ })).not.toBeInTheDocument();
  });

  it("says so when a month has more events than it shows, and when it cannot load", async () => {
    api({ "/api/gems/events": { items: [{ ...EVENT_ITEM, customer: null }], total: 1200 } });
    const first = render(<EventsCalendar initialMonth="2027-03" />);
    expect(await screen.findByText(/Showing the first 1 of 1200 events/)).toBeInTheDocument();
    first.unmount();

    api();
    const others = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((async (input: string, init?: RequestInit) =>
      input.startsWith("/api/gems/events?")
        ? { ok: false, status: 500, json: async () => ({ error: "The database is unavailable" }) }
        : others(input, init)) as never);
    render(<EventsCalendar initialMonth="2027-03" />);
    expect(await screen.findByText("Could not load the calendar")).toBeInTheDocument();
    expect(screen.getByText("The database is unavailable")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});

describe("matching screen", () => {
  const lmsCourse = (id: string, title: string, status = "published") => ({ id, title, status, slug: `slug-${id}`, gems_course_code: null });
  const COURSES = [
    ...REFERENCE.courses,
    lmsCourse("course-2", "Example Leadership"),
    lmsCourse("course-3", "Example Leadership", "archived"),
    lmsCourse("course-4", "Advanced Example Writing"),
  ];
  const usage = (gems_id: number, name: string, over: Record<string, unknown> = {}) => ({
    gems_id, code: null, name, events: 6, linked_events: 0, match_id: null, ...over,
  });
  const MATCHES = {
    courses: [
      usage(7, "Sample Course", { code: "SC-101", events: 12, linked_events: 12 }),
      usage(9, "Example Leadership"),
      usage(11, "Writing For Examples", { events: 4, linked_events: 1 }),
      usage(12, "Already Chosen", { match_id: "course-4" }),
    ],
    instructors: [usage(4, "Example Instructor", { events: 5 })],
  };
  const answers = { "/api/gems/reference": { ...REFERENCE, courses: COURSES }, "/api/gems/matches": MATCHES };
  const rowOf = (text: string) => screen.getByText(text).closest("tr")!;

  it("lists what still needs matching, and everything when asked", async () => {
    api(answers);
    const user = userEvent.setup();
    render(<MatchingAdmin />);

    expect(await screen.findByText("Example Leadership")).toBeInTheDocument();
    expect(screen.getByText("Still to match: 2 of 4. Matched or linked: 2.")).toBeInTheDocument();
    expect(within(rowOf("Example Leadership")).getByText("Not matched")).toBeInTheDocument();
    expect(within(rowOf("Writing For Examples")).getByText("Partly linked")).toBeInTheDocument();
    expect(rowOf("Writing For Examples")).toHaveTextContent("4, 1 linked");
    // Fully linked by the import, or matched by hand: nothing to do, so not listed.
    expect(screen.queryByText("Sample Course (SC-101)")).not.toBeInTheDocument();
    expect(screen.queryByText("Already Chosen")).not.toBeInTheDocument();
    expect(within(rowOf("Example Instructor")).getByText("Not matched")).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Show"), "all");
    const linked = rowOf("Sample Course (SC-101)");
    expect(within(linked).getByText("Linked by the import")).toBeInTheDocument();
    // Its title is an LMS course's too, but there is nothing left to link.
    expect(within(linked).queryByRole("button", { name: /suggested/i })).not.toBeInTheDocument();
    const chosen = rowOf("Already Chosen");
    expect(within(chosen).getByText("Matched by hand")).toBeInTheDocument();
    expect(chosen).toHaveTextContent("Advanced Example Writing");
    expect(chosen).toHaveTextContent("The next import applies this to its events.");
    expect(within(chosen).getByRole("button", { name: "Change the match for Already Chosen" })).toBeInTheDocument();
  });

  it("offers the LMS course with the same title, and saves it only when asked", async () => {
    const sent = api(answers);
    const user = userEvent.setup();
    render(<MatchingAdmin />);
    await screen.findByText("Example Leadership");

    // Two LMS courses share the title; the published one is the suggestion.
    expect(rowOf("Example Leadership")).toHaveTextContent("Same title in the LMS: Example Leadership");
    expect(within(rowOf("Writing For Examples")).queryByRole("button", { name: /suggested/i })).not.toBeInTheDocument();
    expect(sent).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Use the suggested course for Example Leadership" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "PUT", url: "/api/gems/matches", body: { kind: "course", gems_id: 9, target_id: "course-2" } });
  });

  it("matches a course picked from the list, narrowed by typing", async () => {
    const sent = api(answers);
    const user = userEvent.setup();
    render(<MatchingAdmin />);
    await user.click(await screen.findByRole("button", { name: "Match Writing For Examples" }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("4 events use this GEMS course.");
    const save = within(dialog).getByRole("button", { name: "Save match" });
    expect(save).toBeDisabled();
    const offered = () => within(within(dialog).getByLabelText("LMS course")).getAllByRole("option").map((o) => o.textContent);
    expect(offered()).toEqual([
      "Choose a course", "Advanced Example Writing", "Example Leadership", "Sample Course (SC-101)", "Example Leadership [archived]",
    ]);

    await user.type(within(dialog).getByLabelText("Find a course"), "writ");
    expect(offered()).toEqual(["Choose a course", "Advanced Example Writing"]);
    expect(dialog).toHaveTextContent("1 of 4 shown");
    await user.selectOptions(within(dialog).getByLabelText("LMS course"), "course-4");
    await user.click(save);

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "PUT", url: "/api/gems/matches", body: { kind: "course", gems_id: 11, target_id: "course-4" } });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // The list is read again after a save.
    expect(vi.mocked(fetch).mock.calls.filter((c) => c[0] === "/api/gems/matches" && (c[1]?.method ?? "GET") === "GET")).toHaveLength(2);
  });

  it("removes a match, and matches an instructor to a member of staff", async () => {
    const sent = api(answers);
    const user = userEvent.setup();
    render(<MatchingAdmin />);
    await screen.findByText("Example Leadership");
    await user.selectOptions(screen.getByLabelText("Show"), "all");

    await user.click(screen.getByRole("button", { name: "Change the match for Already Chosen" }));
    // Opens on the present match, which cannot be saved again unchanged.
    expect(within(screen.getByRole("dialog")).getByLabelText("LMS course")).toHaveValue("course-4");
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Save match" })).toBeDisabled();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove match" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ kind: "course", gems_id: 12, target_id: null });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Match Example Instructor" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: "Remove match" })).not.toBeInTheDocument();
    expect(dialog).toHaveTextContent("Only active LMS staff are listed.");
    await user.selectOptions(within(dialog).getByLabelText("LMS user"), "u-1");
    await user.click(within(dialog).getByRole("button", { name: "Save match" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].body).toEqual({ kind: "instructor", gems_id: 4, target_id: "u-1" });
  });

  it("says so when there is nothing to match yet, and when the list cannot be read", async () => {
    api({ ...answers, "/api/gems/matches": { courses: [], instructors: [] } });
    const first = render(<MatchingAdmin />);
    expect(await screen.findByText(/No imported event has a GEMS course yet/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    first.unmount();

    api({ "/api/gems/matches": undefined });
    vi.mocked(fetch).mockImplementationOnce((async () => ({ ok: false, status: 500, json: async () => ({ error: "Internal server error" }) })) as never);
    render(<MatchingAdmin />);
    expect(await screen.findByText("Could not load the matches")).toBeInTheDocument();
  });
});

describe("events with no LMS course", () => {
  const UNLINKED = { ...EVENT_ITEM, course_id: null, course_product_code: null, gems_course_name: "Course Known Only To GEMS" };

  it("show what GEMS calls the course, in the list, on the calendar and on the event", async () => {
    api({
      "/api/gems/events": { items: [{ ...UNLINKED, customer: null }], total: 1 },
      [`/api/gems/events/${EVENT}`]: { item: UNLINKED, status_history: [], class_sessions: [] },
    });
    const list = render(<EventsList canEdit={false} />);
    expect(await screen.findByText("Course Known Only To GEMS")).toBeInTheDocument();
    list.unmount();

    const calendar = render(<EventsCalendar initialMonth="2027-03" />);
    expect((await screen.findAllByRole("link", { name: /^2027-014, Course Known Only To GEMS,/ })).length).toBe(2);
    calendar.unmount();

    render(<EventDetail eventId={EVENT} canEdit />);
    expect(await screen.findByText(/Course in GEMS: Course Known Only To GEMS\. No LMS course is linked to it/)).toBeInTheDocument();
  });
});

describe("access screen", () => {
  const grant = (permission: string) => ({
    id: `g-${permission}`, user_id: "u-1", permission, reason: null, granted_by: null,
    granted_at: "2027-01-05T15:00:00Z", revoked_by: null, revoked_at: null, user: PERSON,
  });
  const GRANTS = { "/api/gems/access": { grants: [grant("gems.schedule"), grant("gems.admin")] } };

  it("does not offer a GEMS administrator the gems.admin permission to grant or revoke", async () => {
    api(GRANTS);
    const user = userEvent.setup();
    render(<AccessAdmin isSuperAdmin={false} />);
    await screen.findByText("Administer GEMS");
    expect(screen.getAllByRole("button", { name: "Revoke" })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: /grant access/i }));
    const options = within(screen.getByLabelText("Permission")).getAllByRole("option").map((o) => o.textContent);
    expect(options).toEqual(["Schedule events", "View GEMS finance", "Edit GEMS finance"]);
  });

  it("offers a super admin all four, and revokes after a confirmation", async () => {
    const sent = api(GRANTS);
    const user = userEvent.setup();
    render(<AccessAdmin isSuperAdmin />);
    await screen.findByText("Administer GEMS");
    const revokes = screen.getAllByRole("button", { name: "Revoke" });
    expect(revokes).toHaveLength(2);
    await user.click(revokes[0]);
    expect(sent).toHaveLength(0); // nothing until confirmed
    await user.click(screen.getByRole("button", { name: "Revoke access" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "DELETE", url: "/api/gems/access?id=g-gems.schedule" });
  });
});

describe("import screen", () => {
  const stats = (created: number, skipped = 0) => ({
    in_gems: created + skipped, created, updated: 0, unchanged: 0, kept_lms: 0, skipped, blank: 0, gone: 0,
  });
  const RESULT = {
    run_id: null, dry_run: true, status: "completed", issues_not_listed: 0, sessions_linked: 0,
    stats: {
      division: stats(1), customer: stats(4), customer_division: stats(2, 1), location: stats(3), contact: stats(3), event: stats(12),
    },
    issues: ["Customer division (GEMS id 7) was not imported: its customer is not in the LMS"],
  };
  const IMPORT = {
    "/api/gems/import": {
      runs: [], schedule_enabled: false,
      last_mirror_run: { started_at: "2027-01-05T15:45:00Z", completed_at: null, status: "completed" },
    },
    "POST /api/gems/import": RESULT,
  };

  it("previews without writing: sends a dry run and shows what a run would do", async () => {
    const sent = api(IMPORT);
    const user = userEvent.setup();
    render(<ImportAdmin />);
    await screen.findByText("The import has not been run yet");

    await user.click(screen.getByRole("button", { name: "Preview" }));
    expect(await screen.findByText("Preview: what a run would do")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", url: "/api/gems/import", body: { dry_run: true } }]);
    expect(screen.getByText("Nothing was changed.")).toBeInTheDocument();
    const events = screen.getByRole("row", { name: /Training events/ });
    expect(within(events).getAllByRole("cell").map((c) => c.textContent)).toEqual(["Training events", "12", "12", "0", "0", "0", "0", "0", "0"]);
    expect(screen.getByText(/Customer division \(GEMS id 7\) was not imported/)).toBeInTheDocument();
    expect(screen.queryByText(/Class sessions/)).not.toBeInTheDocument();
  });

  it("shows blank GEMS events in a column of their own, and 0 for a result from before they were counted", async () => {
    const user = userEvent.setup();
    const older = { ...stats(4), blank: undefined };
    api({
      ...IMPORT,
      "POST /api/gems/import": {
        ...RESULT,
        stats: { ...RESULT.stats, customer: older, event: { ...stats(12, 2), in_gems: 150, blank: 136 } },
        issues: ["136 of GEMS's training events are blank (no event code, status, course or customer) and were not imported: GEMS ids between 9023 and 9161"],
      },
    });
    render(<ImportAdmin />);
    await screen.findByText("The import has not been run yet");
    await user.click(screen.getByRole("button", { name: "Preview" }));

    const events = await screen.findByRole("row", { name: /Training events/ });
    expect(screen.getByRole("columnheader", { name: "Blank in GEMS" })).toBeInTheDocument();
    expect(within(events).getAllByRole("cell").map((c) => c.textContent)).toEqual(["Training events", "150", "12", "0", "0", "0", "2", "136", "0"]);
    expect(within(screen.getByRole("row", { name: /^Customers/ })).getAllByRole("cell")[7]).toHaveTextContent("0");
    expect(screen.getByText(/^136 of GEMS's training events are blank/)).toBeInTheDocument();
  });

  it("says how many class sessions a run would link, or did", async () => {
    const user = userEvent.setup();
    api({ ...IMPORT, "POST /api/gems/import": { ...RESULT, sessions_linked: 3 } });
    render(<ImportAdmin />);
    await screen.findByText("The import has not been run yet");
    await user.click(screen.getByRole("button", { name: "Preview" }));
    expect(await screen.findByText("Class sessions to link to their event: 3.")).toBeInTheDocument();
  });

  it("says whether the hourly import is on, and which runs the schedule started", async () => {
    const pastRun = (id: string, scheduled: boolean) => ({
      id, scheduled, started_at: "2027-01-05T15:55:00Z", completed_at: "2027-01-05T15:55:20Z", status: "completed", stats: {}, issues: [],
    });
    api({ "/api/gems/import": { runs: [pastRun("run-2", true), pastRun("run-1", false)], last_mirror_run: null, schedule_enabled: true } });
    render(<ImportAdmin />);

    expect(await screen.findByText(/The hourly import is on/)).toBeInTheDocument();
    const startedBy = screen.getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[1].textContent);
    expect(startedBy).toEqual(["Schedule", "A person"]);
  });

  it("says when the hourly import is off", async () => {
    api(IMPORT);
    render(<ImportAdmin />);
    expect(await screen.findByText(/The hourly import is off/)).toBeInTheDocument();
  });

  it("runs the import only after a confirmation", async () => {
    const sent = api({ ...IMPORT, "POST /api/gems/import": { ...RESULT, dry_run: false, run_id: "run-1" } });
    const user = userEvent.setup();
    render(<ImportAdmin />);
    await screen.findByText("The import has not been run yet");

    await user.click(screen.getByRole("button", { name: "Run import" }));
    expect(sent).toHaveLength(0); // nothing until confirmed
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Run import" }));
    await waitFor(() => expect(sent).toEqual([{ method: "POST", url: "/api/gems/import", body: { dry_run: false } }]));
    expect(await screen.findByText("This run")).toBeInTheDocument();
  });
});

describe("compare screen", () => {
  const counts = (over: Record<string, number> = {}) => ({
    in_gems: 3, in_both: 3, same: 3, differ: 0, to_import: 0, refused: 0, blank: 0, gone: 0, made_in_lms: 0, ...over,
  });
  const run = (startedAt: string) => ({ started_at: startedAt, completed_at: null, status: "completed" });
  const COMPARISON = {
    compared_at: "2031-01-10T13:00:00Z",
    status: "completed",
    values_shown: true,
    types: {
      division: counts(), customer: counts({ same: 2, differ: 1 }), customer_division: counts({ in_gems: 4, refused: 1 }),
      location: counts(), contact: counts(),
      event: counts({ in_gems: 150, in_both: 12, same: 11, differ: 1, to_import: 1, refused: 1, blank: 136, made_in_lms: 2 }),
    },
    differences: [
      { target: "customer", record_id: "c-1", label: "Customer (GEMS id 1)", column: "city", kind: "lms", link: false, gems: "Exampleton", lms: "Newtown" },
      { target: "customer", record_id: "c-1", label: "Customer (GEMS id 1)", column: "email", kind: "waiting", link: false, gems: "office@example.test", lms: null },
      { target: "event", record_id: EVENT, label: "Event 2031-004", column: "training_location_id", kind: "both", link: true, gems: null, lms: null },
    ],
    differences_not_listed: 0,
    freshness: {
      last_mirror_run: run("2031-01-10T12:45:00Z"), last_import_run: run("2031-01-10T12:55:00Z"),
      oldest_event_read_at: "2031-01-02T09:45:00Z", catch_up_position: 400, catch_up_stalled: false,
    },
  };
  const show = (over: Record<string, unknown> = {}) => {
    const sent = api({ "/api/gems/me": { permissions: ["gems.admin"] }, "/api/gems/comparison": { ...COMPARISON, ...over } });
    render(<ComparisonAdmin />);
    return sent;
  };
  const cells = (row: HTMLElement) => within(row).getAllByRole("cell").map((c) => c.textContent);

  it("counts each record type: in GEMS, in both, agreeing, differing, and in one system only", async () => {
    show();
    const events = await screen.findByRole("row", { name: /Training events/ });
    expect(cells(events)).toEqual(["Training events", "150", "12", "11", "1", "1", "1", "136", "0", "2"]);
    expect(cells(screen.getByRole("row", { name: /Customer divisions/ }))).toEqual(["Customer divisions", "4", "3", "3", "0", "0", "1", "0", "0", "0"]);
    expect(screen.getByRole("columnheader", { name: "Blank in GEMS" })).toBeInTheDocument();
    expect(screen.getByText("The copy is being kept up to date.")).toBeInTheDocument();
    expect(screen.getByText("Moving, at GEMS event id 400")).toBeInTheDocument();
  });

  it("lists each differing field with both values and what the import does about it", async () => {
    show();
    const rows = within(await screen.findByRole("region", { name: "Differing fields" })).getAllByRole("row").slice(1);
    expect(rows.map(cells)).toEqual([
      ["Customer (GEMS id 1)", "city", "Exampleton", "Newtown", "Changed in the LMS. It stays as it is."],
      ["Customer (GEMS id 1)", "email", "office@example.test", "(empty)", "Changed in GEMS. The next import copies it to the LMS, unless the record is a locked event."],
      // A link's two ids say nothing to a reader, and are not sent.
      ["Event 2031-004", "training location", "Each system links this to a different record.", "Changed in both. The LMS value is kept."],
    ]);
    expect(screen.getByRole("link", { name: "Event 2031-004" })).toHaveAttribute("href", `/gems/events/${EVENT}`);
  });

  it("names differing fields without their values for someone who may not open GEMS records", async () => {
    const hidden = COMPARISON.differences.map((d) => ({ ...d, gems: null, lms: null }));
    show({ values_shown: false, differences: hidden });
    const rows = within(await screen.findByRole("region", { name: "Differing fields" })).getAllByRole("row").slice(1);
    expect(rows.map(cells).map((c) => c.slice(0, 3))).toEqual([
      ["Customer (GEMS id 1)", "city", "Not shown."],
      ["Customer (GEMS id 1)", "email", "Not shown."],
      ["Event 2031-004", "training location", "Each system links this to a different record."],
    ]);
    expect(screen.getByText(/shown only to someone who may also open GEMS records/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Access" })).toHaveAttribute("href", "/gems/access");
  });

  it("says so when every record agrees, and how many differing fields are not listed", async () => {
    show({ differences: [] });
    expect(await screen.findByText(/agrees with GEMS on every imported field/)).toBeInTheDocument();
    cleanup();

    show({ differences_not_listed: 12 });
    expect(await screen.findByText("12 more differing fields are not listed.")).toBeInTheDocument();
  });

  it("warns when the copy of GEMS is not being kept up to date", async () => {
    show({ freshness: { ...COMPARISON.freshness, catch_up_position: 9111, catch_up_stalled: true } });
    expect(await screen.findByText("Stopped, at GEMS event id 9111")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Needs attention" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "The catch-up through past events has stopped at GEMS event id 9111. Past events after it are not being read.",
    ]);
    expect(screen.queryByText("The copy is being kept up to date.")).not.toBeInTheDocument();
  });

  it("says when the comparison ran out of time, so short counts are not read as agreement", async () => {
    show({ status: "partial" });
    expect(await screen.findByRole("alert")).toHaveTextContent(/ran out of time/);
  });

  it("shows why when the comparison fails, and writes nothing either way", async () => {
    const sent = api({ "/api/gems/me": { permissions: ["gems.admin"] } });
    render(<ComparisonAdmin />);
    expect(await screen.findByText("Could not compare GEMS and the LMS")).toBeInTheDocument();
    expect(screen.getByText("Not found")).toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it("compares again on request", async () => {
    show();
    const user = userEvent.setup();
    await screen.findByRole("row", { name: /Training events/ });
    const asked = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/gems/comparison").length;
    expect(asked()).toBe(1);
    await user.click(screen.getByRole("button", { name: "Compare again" }));
    await waitFor(() => expect(asked()).toBe(2));
  });
});

describe("past performance report", () => {
  const PATH = "/api/gems/reports/past-performance";
  const YEAR = new Date().getFullYear();
  const average = (percent: number | null, counted: number, left_out = 0) => ({ percent, counted, left_out });
  const REPORT = {
    from: `${YEAR}-01-01`,
    to: `${YEAR}-12-31`,
    rows: [
      {
        id: EVENT, event_code: "2031-001", status_code: "scheduled", status_label: "Scheduled",
        start_date: "2031-03-01", end_date: "2031-03-02", customer_id: "c-1", customer: "Example Agency",
        description: "Sample Course", instructor_key: "g:7", instructor: "Ada Example", students: 12,
        instructor_score: 4.5, overall_score: 4, score_base: 5,
      },
      {
        id: "e-2", event_code: "2031-002", status_code: "tentative", status_label: "Tentative",
        start_date: "2031-04-10", end_date: "2031-04-10", customer_id: "c-2", customer: "Another Office",
        description: "Second Course", instructor_key: "u:u-1", instructor: "Ben Sample", students: null,
        instructor_score: null, overall_score: null, score_base: null,
      },
    ],
    summary: { events: 2, instructor: average(90, 1), overall: average(80, 1) },
    customers: [{ value: "c-2", label: "Another Office" }, { value: "c-1", label: "Example Agency" }],
    instructors: [{ value: "g:7", label: "Ada Example" }, { value: "u:u-1", label: "Ben Sample" }],
  };
  const show = (over: Record<string, unknown> = {}) => {
    const sent = api({ [PATH]: { ...REPORT, ...over } });
    render(<PastPerformanceReportScreen />);
    return sent;
  };
  const cells = (row: HTMLElement) => within(row).getAllByRole("cell").map((c) => c.textContent);
  /** The query of each request for the report, oldest first. */
  const asked = () =>
    vi.mocked(fetch).mock.calls
      .map(([url]) => String(url))
      .filter((url) => url.startsWith(`${PATH}?`))
      .map((url) => Object.fromEntries(new URLSearchParams(url.split("?")[1])));
  const exportLink = () => screen.getByRole("link", { name: "Export to Excel" });

  it("opens on the current calendar year and lists each event with its scores", async () => {
    const sent = show();
    expect(cells(await screen.findByRole("row", { name: /2031-001/ }))).toEqual([
      "Scheduled", "2031-001", "Mar 1, 2031", "Mar 2, 2031", "Example Agency", "Sample Course", "Ada Example", "12", "4.5", "4", "5",
    ]);
    expect(cells(screen.getByRole("row", { name: /2031-002/ }))).toEqual([
      "Tentative", "2031-002", "Apr 10, 2031", "Apr 10, 2031", "Another Office", "Second Course", "Ben Sample", "", "", "", "",
    ]);
    expect(screen.getByRole("link", { name: "2031-001" })).toHaveAttribute("href", `/gems/events/${EVENT}`);
    expect(asked()).toEqual([{ from: `${YEAR}-01-01`, to: `${YEAR}-12-31` }]);
    expect(screen.getByText("2 events")).toBeInTheDocument();
    expect(screen.getByText("Average instructor score: 90% of base, over 1 event.")).toBeInTheDocument();
    expect(screen.getByText("Average overall score: 80% of base, over 1 event.")).toBeInTheDocument();
    expect(screen.queryByText(/left out/)).not.toBeInTheDocument();
    expect(exportLink()).toHaveAttribute("href", `${PATH}?from=${YEAR}-01-01&to=${YEAR}-12-31&format=xlsx`);
    // Reading a report writes nothing.
    expect(sent).toEqual([]);
  });

  it("filters by customer, instructor and score, by id, and exports what is shown", async () => {
    show();
    const user = userEvent.setup();
    await screen.findByRole("row", { name: /2031-001/ });
    await user.selectOptions(screen.getByLabelText("Customer"), "c-2");
    await user.selectOptions(screen.getByLabelText("Instructor"), "g:7");
    await user.click(screen.getByLabelText("Only events with a score"));
    const period = { from: `${YEAR}-01-01`, to: `${YEAR}-12-31` };
    await waitFor(() => expect(asked().at(-1)).toEqual({ ...period, customer_id: "c-2", instructor: "g:7", scored: "true" }));
    // No name goes into an address: the choices are sent by id.
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url)).join(" ")).not.toMatch(/Another|Ada|Example/);
    expect(exportLink()).toHaveAttribute(
      "href",
      `${PATH}?from=${YEAR}-01-01&to=${YEAR}-12-31&customer_id=c-2&instructor=g%3A7&scored=true&format=xlsx`
    );
  });

  it("clears the customer and instructor when the period changes", async () => {
    show();
    const user = userEvent.setup();
    await screen.findByRole("row", { name: /2031-001/ });
    await user.selectOptions(screen.getByLabelText("Customer"), "c-2");
    await user.selectOptions(screen.getByLabelText("Instructor"), "g:7");
    fireEvent.change(screen.getByLabelText("From"), { target: { value: `${YEAR - 1}-01-01` } });
    await waitFor(() => expect(asked().at(-1)).toEqual({ from: `${YEAR - 1}-01-01`, to: `${YEAR}-12-31` }));
    expect(screen.getByLabelText("Customer")).toHaveValue("");
    expect(screen.getByLabelText("Instructor")).toHaveValue("");
  });

  it("asks for nothing, and offers no export, for a period that ends before it starts", async () => {
    show();
    await screen.findByRole("row", { name: /2031-001/ });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2001-01-01" } });
    expect(await screen.findByText("The end date cannot be before the start date.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Export to Excel" })).not.toBeInTheDocument();
    expect(screen.queryByRole("row", { name: /2031-001/ })).not.toBeInTheDocument();
    expect(asked()).toHaveLength(1);

    fireEvent.change(screen.getByLabelText("To"), { target: { value: "" } });
    expect(await screen.findByText("Choose a start and an end date.")).toBeInTheDocument();
    expect(asked()).toHaveLength(1);
  });

  it("says how many scores an average left out, and why", async () => {
    show({ summary: { events: 2, instructor: average(90, 1, 2), overall: average(null, 0, 1) } });
    expect(await screen.findByText("Average instructor score: 90% of base, over 1 event. 2 left out.")).toBeInTheDocument();
    expect(screen.getByText("No overall scores to average. 1 left out.")).toBeInTheDocument();
    expect(screen.getByText(/A score is left out when it has no base, or is above its base\./)).toBeInTheDocument();
  });

  it("says so when the period has no events, and offers no export", async () => {
    show({ rows: [], summary: { events: 0, instructor: average(null, 0), overall: average(null, 0) }, customers: [], instructors: [] });
    expect(await screen.findByText("No training events found")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Export to Excel" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Average/)).not.toBeInTheDocument();
  });

  it("shows why when the report cannot be loaded", async () => {
    api();
    render(<PastPerformanceReportScreen />);
    expect(await screen.findByText("Could not load the report")).toBeInTheDocument();
    expect(screen.getByText("Not found")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Export to Excel" })).not.toBeInTheDocument();
  });
});
