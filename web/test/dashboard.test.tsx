import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Gate } from "@/components/gate";
import { Home } from "@/components/screens/home";
import { bareFrame } from "@/components/shell";
import { type Dashboard, hoursLabel, pct } from "@/lib/dashboard";
import { activeHref, navFor, placeName, quickFor } from "@/lib/nav";
import { dropPrefetched, prefetchHome, takePrefetched } from "@/lib/prefetch";
import { caps } from "@/lib/roles";
import { SessionProvider } from "@/lib/session";
import { ctx, fail, mockFetch, ok } from "./helpers";

let path = "/home";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }), usePathname: () => path, useSearchParams: () => new URLSearchParams() }));

function wrap(ui: React.ReactNode) {
  return render(ui, {
    wrapper: ({ children }) => (
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <SessionProvider>{children}</SessionProvider>
      </SWRConfig>
    ),
  });
}
function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}
beforeEach(() => {
  Object.defineProperty(window, "localStorage", { value: memoryStorage(), configurable: true });
  path = "/home";
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  dropPrefetched();
  vi.unstubAllGlobals();
});

const week = (mins: (number | null)[]) => mins.map((m, i) => ({ date: `2026-11-${String(10 + i).padStart(2, "0")}`, worked_minutes: m, in: m !== null }));
const dash = (over: Partial<Dashboard> = {}): Dashboard => ({
  date: "2026-11-16",
  has_machines: true,
  me: {
    today: { first_in_at: "2026-11-16T03:35:00Z", out_at: null, out_source: null, worked_minutes: null, outdoor: null },
    month: { days: 10, worked_minutes: 4800, missed_out: 1 },
    outdoor_days: 2,
    week: week([480, 500, null, null, 470, 455, null]),
    tasks: { open: 3, overdue: 1, due_today: 1 },
    report_minutes_today: 0,
    report_entries_today: 0,
    open_requests: 1,
    pending_fixes: 1,
  },
  team: null,
  org: null,
  ...over,
});
const people = { total: 20, punched_in: 14, in_now: 12, outdoor: 2, on_leave: 1, reports: 9 };

describe("dashboard helpers", () => {
  it("percent and hours", () => {
    expect(pct(3, 4)).toBe(75);
    expect(pct(1, 0)).toBe(0);
    expect(hoursLabel(0)).toBe("0 h");
    expect(hoursLabel(90)).toBe("1.5 h");
    expect(hoursLabel(4800)).toBe("80 h");
  });
  it("the menu shows Administration links only to the roles that can open them", () => {
    const admin = (role: "employee" | "hr" | "admin") => navFor(caps(ctx(role))).admin.map((l) => l.href);
    expect(admin("employee")).toEqual([]);
    expect(admin("hr")).toEqual(expect.arrayContaining(["/employees", "/approvals", "/devices"]));
    expect(admin("admin")).toEqual(expect.arrayContaining(["/employees", "/approvals", "/devices"]));
    expect(quickFor(caps(ctx("employee"))).map((l) => l.href)).toEqual(["/home", "/attendance", "/leave"]);
    expect(quickFor(caps(ctx("hr"))).map((l) => l.href)).toEqual(["/home", "/attendance", "/approvals"]);
  });
  it("marks the closest link as current", () => {
    const { workspace } = navFor(caps(ctx("employee")));
    expect(activeHref("/attendance/today", workspace)).toBe("/attendance/today");
    expect(activeHref("/attendance/2026-11-13", workspace)).toBe("/attendance");
    expect(activeHref("/requests/abc", workspace)).toBe("/leave");
    expect(activeHref("/corrections/new", workspace)).toBe("/attendance");
    expect(activeHref("/attendance/outdoor/new", workspace)).toBe("/attendance/today");
    expect(activeHref("/work", workspace)).toBe("/tasks");
    expect(activeHref("/requestsx", workspace)).toBeNull();
    const all = Object.values(navFor(caps(ctx("admin")))).flat();
    expect(activeHref("/attendance/outdoor", all)).toBe("/approvals");
    expect(activeHref("/payroll/uploads", all)).toBe("/payroll");
    expect(placeName("/admin/teams", all)).toBe("More tools");
    expect(placeName("/settings", workspace)).toBe("Settings");
  });
  it("print and password pages stay full-bleed", () => {
    expect(bareFrame("/attendance/print")).toBe(true);
    expect(bareFrame("/password-change")).toBe(true);
    expect(bareFrame("/tasks")).toBe(false);
  });
});

describe("Home dashboard", () => {
  it("an employee sees their day, month and what is due", async () => {
    mockFetch({
      "/rpc/get_session_context": () => ok(ctx("employee")),
      "/rpc/get_dashboard": () => ok(dash()),
    });
    wrap(<Home now={new Date("2026-11-16T05:30:00Z")} />);
    expect(await screen.findByText("Punched in at 9:05 am · 1 h 55 m so far")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Today" })).getByRole("link", { name: "Punch out" })).toHaveAttribute("href", "/attendance/today");
    const month = screen.getByRole("region", { name: "This month" });
    expect(within(month).getByText("12")).toBeInTheDocument(); // 10 machine + 2 outdoor
    expect(within(month).getByText("80 h")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /1 task is overdue/ })).toHaveAttribute("href", "/tasks");
    expect(screen.queryByText("My team today")).not.toBeInTheDocument();
    expect(screen.queryByText("Team today")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Dashboard view" })).not.toBeInTheDocument();
    // The menu's links are not repeated on the page.
    expect(screen.queryByRole("navigation", { name: "Quick actions" })).not.toBeInTheDocument();
    // The status dot is never the only signal: the calendar and panels are named.
    expect(screen.getByRole("region", { name: "Attendance" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "My requests" })).toBeInTheDocument();
  });

  it("a team leader sees their own team", async () => {
    mockFetch({
      "/rpc/get_session_context": () => ok(ctx("employee")),
      "/rpc/get_dashboard": () => ok(dash({ team: { ...people, total: 5, punched_in: 3, outdoor: 0, on_leave: 0, reports: 2, open_tasks: 4, overdue_tasks: 2 } })),
    });
    wrap(<Home now={new Date("2026-11-16T05:30:00Z")} />);
    expect(await screen.findByText("My team today")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "In 3, Outdoor 0, On leave 0, Not in 2" })).toBeInTheDocument();
  });

  it("HR sees everyone and what waits", async () => {
    const person = (id: string, name: string, status: string, first_in_at: string | null = null) => ({ employee: { id, code: id.toUpperCase(), name }, pins: [], status, first_in_at, out_at: null });
    const calls = mockFetch({
      "/rpc/get_session_context": () => ok(ctx("hr")),
      "/rpc/list_attendance_day": () =>
        ok({ date: "2026-11-16", is_today: true, settings: {}, rows: [person("e2", "Ravi Kumar", "in_office", "2026-11-16T03:35:00Z"), person("e3", "Meera Shah", "not_in"), person("e4", "John Paul", "outdoor"), person("e5", "Sara Ali", "absent")] }),
      "/rpc/list_request_center": () =>
        ok([
          { id: "r1", kind: "leave", state: "submitted", employee: { id: "e2", code: "E2", name: "Ravi Kumar" }, start_date: "2026-11-20", end_date: "2026-11-20", created_at: "2026-11-15T00:00:00Z" },
          { id: "r2", kind: "outdoor", state: "submitted", employee: { id: "e3", code: "E3", name: "Meera Shah" }, start_date: "2026-11-16", end_date: "2026-11-16", created_at: "2026-11-16T00:00:00Z" },
        ]),
      "/rpc/get_dashboard": () =>
        ok(
          dash({
            team: { ...people, total: 5, punched_in: 3, outdoor: 0, on_leave: 0, reports: 2, open_tasks: 4, overdue_tasks: 2 },
            org: {
              ...people,
              waiting: { requests: 3, punch_fixes: 2, outdoor_today: 2, machine_people: 0 },
              week: week([1, 1, 1, 1, 1, 1, 1]).map((w, i) => ({ date: w.date, punched_in: 10 + i, outdoor: 1, on_leave: 1 })),
            },
          }),
        ),
    });
    wrap(
      <Gate>
        <Home now={new Date("2026-11-16T05:30:00Z")} />
      </Gate>,
    );
    const team = await screen.findByRole("region", { name: "Team today" });
    const list = await within(team).findByRole("list", { name: "Team members" });
    expect(within(team).getByRole("img", { name: "Present 1, Outdoor 1, Not in yet 1, Absent 1" })).toBeInTheDocument();
    expect(within(list).getByRole("link", { name: /Ravi Kumar.*9:05 am.*In office/ })).toHaveAttribute("href", "/employees/e2");
    await userEvent.click(within(team).getByRole("button", { name: /Not in yet/ }));
    expect(within(team).getAllByRole("listitem")).toHaveLength(1);
    await userEvent.type(within(team).getByRole("searchbox", { name: "Find team member" }), "ravi");
    expect(within(team).getByText(/No matches/)).toBeInTheDocument();
    await userEvent.click(within(team).getByRole("button", { name: "Show everyone" }));
    expect(within(team).getAllByRole("listitem")).toHaveLength(4);
    const waiting = screen.getByRole("region", { name: "Awaiting approval" });
    expect(await within(waiting).findByRole("link", { name: /Ravi Kumar/ })).toHaveAttribute("href", "/approvals/r1");
    expect(within(waiting).getByRole("link", { name: /Meera Shah/ })).toHaveAttribute("href", "/attendance/outdoor");
    expect(screen.queryByText("My team today")).not.toBeInTheDocument(); // HR already sees everyone
    // Their own day is one tap away, and asks for nothing about the team.
    expect(calls.some((x) => x.path === "/rpc/list_my_requests")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "My day" }));
    expect(await screen.findByRole("heading", { name: "This month" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Team today" })).not.toBeInTheDocument();
  });

  it("an outdoor day and a missing dashboard are handled", async () => {
    mockFetch({
      "/rpc/get_session_context": () => ok(ctx("employee")),
      "/rpc/get_dashboard": () => ok(dash({ me: { ...dash().me, today: { first_in_at: null, out_at: null, out_source: null, worked_minutes: null, outdoor: "counted" } } })),
    });
    wrap(<Home now={new Date("2026-11-16T05:30:00Z")} />);
    expect(await screen.findByText("Outdoor work today. No punch-in needed.")).toBeInTheDocument();
  });

  it("without a machine it follows the phone shift: check in, exceptions, approvals, payslip and holidays", async () => {
    const summary = {
      today: "2026-11-16",
      org: { name: "Acme", timezone: "Asia/Kolkata" },
      shift: { shift_date: "2026-11-16", kind: "workday", is_required: true, start_at: "2026-11-16T04:30:00Z", end_at: "2026-11-16T13:30:00Z", next_action: "IN", blocked_reason: null, session_state: null },
      team: { on_time: 4, late: 1, not_yet_in: 2, out_of_office: 1, total: 8 },
      upcoming_holidays: [{ date: "2026-12-25", name: "Christmas" }, { date: "2027-01-01", name: "New Year" }],
      extras: { admin_tasks: [], latest_payslip: { salary_month: "2026-10-01" } },
      exception_days: 2,
      pending_reviews: 3,
      unassigned_reviews: 1,
    };
    mockFetch({
      "/rpc/get_session_context": () => ok(ctx("hr")),
      "/rpc/get_dashboard": () => ok(dash({ has_machines: false })),
      "/rpc/get_home_summary": () => ok(summary),
    });
    wrap(<Home now={new Date("2026-11-16T05:30:00Z")} />);
    const today = await screen.findByRole("region", { name: "Today" });
    expect(await within(today).findByRole("link", { name: "Punch in" })).toHaveAttribute("href", "/punch");
    expect(screen.getByText("Monday, 16 November 2026")).toBeInTheDocument();
    expect(within(today).getByText("Office shift · 10:00 am – 7:00 pm")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /2 days need a punch fix/ })).toHaveAttribute("href", "/attendance?filter=needs_correction");
    expect(screen.getByRole("link", { name: /1 request needs an approver assigned/ })).toHaveAttribute("href", "/approvals?scope=unassigned");
    const who = screen.getByRole("region", { name: "Team today" });
    expect(within(who).getByRole("link", { name: "Team hours" })).toHaveAttribute("href", "/reports/hours");
    expect(within(who).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["4On time", "1Late", "2Not in yet", "1Away"]);
    expect(screen.getByRole("link", { name: /Oct 2026 payslip is ready/ })).toHaveAttribute("href", "/salary");
    const holidays = screen.getByRole("region", { name: "Upcoming holidays" });
    expect(within(holidays).getAllByRole("listitem").map((li) => li.textContent)).toEqual([expect.stringContaining("Christmas"), expect.stringContaining("New Year")]);
  });
});

describe("sidebar", () => {
  it("signed-in pages get the sidebar, with the current page marked", async () => {
    path = "/tasks";
    mockFetch({ "/rpc/get_session_context": () => ok(ctx("hr")) });
    wrap(<Gate>tasks page</Gate>);
    expect(await screen.findByText("tasks page")).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Sidebar" });
    expect(within(nav).getByRole("link", { name: "Home" })).toHaveAttribute("href", "/home");
    expect(within(nav).getByRole("link", { name: "My work" })).toHaveAttribute("aria-current", "page");
    expect(within(within(nav).getByRole("list", { name: "Administration" })).getByRole("link", { name: "Approvals" })).toHaveAttribute("href", "/approvals");
  });
  it("employees get no Administration section", async () => {
    mockFetch({ "/rpc/get_session_context": () => ok(ctx("employee")) });
    wrap(<Gate>home page</Gate>);
    await screen.findByText("home page");
    expect(screen.queryByText("Administration")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "People" })).not.toBeInTheDocument();
  });
  it("on phones the menu slides out, closes with Escape and gives the page back", async () => {
    mockFetch({ "/rpc/get_session_context": () => ok(ctx("employee")) });
    wrap(<Gate>home page</Gate>);
    await screen.findByText("home page");
    await userEvent.click(screen.getByRole("button", { name: "Open menu" }));
    const menu = screen.getByRole("navigation", { name: "Menu" });
    expect(within(menu).getByRole("link", { name: "Payslips" })).toHaveAttribute("href", "/salary");
    expect(within(menu).getByRole("button", { name: "Close menu" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("navigation", { name: "Menu" })).not.toBeInTheDocument();
  });
  it("on phones the menu closes when the page already open is tapped, and on Back", async () => {
    path = "/employees";
    mockFetch({ "/rpc/get_session_context": () => ok(ctx("hr")) });
    wrap(<Gate>people page</Gate>);
    await screen.findByText("people page");
    const open = async () => {
      await userEvent.click(screen.getByRole("button", { name: "Open menu" }));
      return screen.getByRole("navigation", { name: "Menu" });
    };
    const people = within(await open()).getByRole("link", { name: "People" });
    people.addEventListener("click", (e) => e.preventDefault());
    await userEvent.click(people);
    expect(screen.queryByRole("navigation", { name: "Menu" })).not.toBeInTheDocument();
    expect(screen.getByText("people page").closest("[inert]")).toBeNull();
    await open();
    act(() => void window.dispatchEvent(new PopStateEvent("popstate")));
    expect(screen.queryByRole("navigation", { name: "Menu" })).not.toBeInTheDocument();
  });
  it("print pages have no sidebar", async () => {
    path = "/attendance/print";
    mockFetch({ "/rpc/get_session_context": () => ok(ctx("hr")) });
    wrap(<Gate>printable</Gate>);
    expect(await screen.findByText("printable")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Sidebar" })).not.toBeInTheDocument();
  });
});

const WORKSPACE = ["/home", "/attendance/today", "/attendance", "/leave", "/holidays", "/salary", "/tasks", "/documents"];

// Flush the old deferred usage read too, so these tests catch a reorder that
// happens just after the initial render rather than passing on the first frame.
const settled = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const hrefs = (element: HTMLElement) => within(element).getAllByRole("link").map((a) => a.getAttribute("href"));

describe("menu positions", () => {
  it.each(["employee", "hr", "admin"] as const)("keeps sidebar links fixed for %s across page changes and reloads", async (role) => {
    window.localStorage.setItem("hrms.usage.v1", JSON.stringify({ "/holidays": 40, "/devices": 30, "/requests": 20 }));
    mockFetch({ "/rpc/get_session_context": () => ok(ctx(role)) });
    const expected = WORKSPACE;
    const sidebarLinks = () => within(screen.getByRole("navigation", { name: "Sidebar" })).getByRole("list", { name: "My workspace" });
    const view = wrap(<Gate>current page</Gate>);
    await screen.findByText("current page");
    await settled();
    expect(hrefs(sidebarLinks())).toEqual(expected);

    for (const next of ["/leave", "/holidays", "/tasks", "/home"]) {
      path = next;
      view.rerender(<Gate>current page</Gate>);
      await settled();
      expect(hrefs(sidebarLinks())).toEqual(expected);
      expect(within(sidebarLinks()).getAllByRole("link").find((a) => a.getAttribute("href") === next)).toHaveAttribute("aria-current", "page");
    }

    view.unmount();
    window.localStorage.setItem("hrms.usage.v1", JSON.stringify({ "/salary": 100 }));
    wrap(<Gate>reloaded page</Gate>);
    await screen.findByText("reloaded page");
    await settled();
    expect(hrefs(sidebarLinks())).toEqual(expected);
  });
});

describe("starting on Home", () => {
  const started = (calls: { path: string }[]) => calls.map((x) => x.path);
  it("asks for Home's data together with the session check, and only once", async () => {
    window.localStorage.setItem("hrms.signed-in", "1");
    window.history.replaceState(null, "", "/home");
    let confirm = () => {};
    const calls = mockFetch({
      "/rpc/get_session_context": () => new Promise((done) => (confirm = () => done(ok(ctx("employee"))))),
      "/rpc/get_dashboard": () => ok(dash()),
      "/rpc/get_home_summary": () => ok({ today: "2026-11-16", shift: null, team: null, upcoming_holidays: [], exception_days: 0, pending_reviews: 0, unassigned_reviews: 0 }),
    });
    wrap(
      <Gate>
        <Home now={new Date("2026-11-16T05:30:00Z")} />
      </Gate>,
    );
    await waitFor(() => expect(started(calls)).toEqual(expect.arrayContaining(["/rpc/get_session_context", "/rpc/get_dashboard", "/rpc/get_home_summary"])));
    // Nothing personal is drawn before the server has confirmed the session.
    expect(screen.queryByRole("region", { name: "Today" })).not.toBeInTheDocument();
    await act(async () => confirm());
    expect(await screen.findByText("Punched in at 9:05 am · 1 h 55 m so far")).toBeInTheDocument();
    expect(started(calls).filter((x) => x === "/rpc/get_dashboard")).toHaveLength(1);
  });
  it("a visitor who never signed in here makes only the session check", async () => {
    window.history.replaceState(null, "", "/home");
    const calls = mockFetch({ "/rpc/get_session_context": () => fail(401, "AUTH_REQUIRED") });
    wrap(<Gate>home page</Gate>);
    await settled();
    expect(started(calls)).toEqual(["/rpc/get_session_context"]);
  });
  it("early answers never outlive the session they were asked in", async () => {
    mockFetch({ "/rpc/get_dashboard": () => ok("first person"), "/rpc/get_home_summary": () => ok("first person") });
    prefetchHome();
    dropPrefetched(); // sign-out and sign-in both do this
    expect(takePrefetched("get_dashboard", {})).toBeNull();
    prefetchHome();
    await expect(takePrefetched("get_dashboard", {})).resolves.toBe("first person");
    expect(takePrefetched("get_dashboard", {})).toBeNull(); // used once
  });
});
