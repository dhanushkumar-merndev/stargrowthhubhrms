import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmployeeMonth, type MonthSummary } from "@/components/screens/employee-month";
import type { DayRow } from "@/lib/attendance";
import { ctx, fail, mockFetch, ok } from "./helpers";

const summary: MonthSummary = {
  month: "2026-11-01", counted_to: "2026-11-14", days_in_month: 30,
  worked_days: 9, worked_seconds: 275400, workdays_so_far: 10, present_days: 9,
  late_days: 2, excused_late_days: 1, late_penalty_days: 0, lates_until_next_cut: 2,
  unpaid_with_permission_days: 0, unpaid_without_permission_days: 1,
  paid_leave_days: 0, medical_leave_days: 0, outside_days: 0, wfh_days: 1,
  cut_days: 1, monthly_salary: 30000, estimated_pay: 29000,
};

const day = (date: string, extra: Partial<DayRow> = {}): DayRow => ({
  employee_id: "e2", shift_date: date, instance_id: `shift-${date}`, kind: "workday", is_required: true,
  status: "present", start_at: `${date}T04:30:00Z`, end_at: `${date}T13:00:00Z`, timezone: "Asia/Kolkata",
  session_id: null, session_state: "closed", effective_in_at: `${date}T04:25:00Z`, effective_out_at: `${date}T13:00:00Z`,
  effective_source: "device", leave_slots: 0, required_seconds: 30600, presence_seconds: 30900,
  credited_seconds: 30600, shortfall_seconds: 0, extra_seconds: 0,
  is_late: false, late_seconds: 0, is_early_departure: false, early_seconds: 0, late_excused: false,
  ...extra,
});

const records = [
  day("2026-11-11"),
  day("2026-11-13", { is_late: true, late_seconds: 2700, effective_in_at: "2026-11-13T05:15:00Z", credited_seconds: 27900 }),
  day("2026-11-12", { is_late: true, late_seconds: 900, late_excused: true, effective_in_at: "2026-11-12T04:45:00Z" }),
  day("2026-11-10", { status: "absent", effective_in_at: null, effective_out_at: null, presence_seconds: 0, credited_seconds: 0 }),
  day("2026-11-14", { status: "in_progress", session_state: "open", effective_out_at: null, is_late: true, late_seconds: 30 }),
  day("2026-11-15", { status: "upcoming", effective_in_at: null, effective_out_at: null }),
];

function wrap(ui: React.ReactNode) {
  const cache = new Map();
  return render(ui, { wrapper: ({ children }) => <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>{children}</SWRConfig> });
}

function routes(rows = records) {
  return {
    "/rpc/get_month_summary": () => ok(summary),
    "/rpc/get_hours_report_days": () => ok({ employee_id: "e2", rows }),
  };
}

const dashboard = (employeeId = "e2", canSeePay = true) => <EmployeeMonth employeeId={employeeId} today="2026-11-14" canSeePay={canSeePay} />;
const list = () => screen.getByRole("list", { name: "Daily attendance records" });
afterEach(() => vi.unstubAllGlobals());

describe("Employee attendance dashboard", () => {
  it("uses the own-attendance API when HR opens their own employee record", async () => {
    const calls = mockFetch({
      "/rpc/get_month_summary": () => ok(summary),
      "/rpc/list_my_attendance": () => ok({ rows: records }),
      "/rpc/get_hours_report_days": () => fail(403, "ACCESS_DENIED"),
    });
    wrap(<EmployeeMonth employeeId="e2" today="2026-11-14" canSeePay own />);
    expect(await screen.findByRole("list", { name: "Daily attendance records" })).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/list_my_attendance")?.body).toEqual({ p_from: "2026-11-01", p_to: "2026-11-14" });
    expect(calls.some((c) => c.path === "/rpc/get_hours_report_days")).toBe(false);
  });

  it("shows the selected employee's daily punches in shift time, newest first, through today", async () => {
    const calls = mockFetch(routes());
    wrap(dashboard());
    const daily = await screen.findByRole("list", { name: "Daily attendance records" });
    const rows = within(daily).getAllByRole("listitem");
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveAccessibleName("Sat, 14 Nov");
    const late = within(daily).getByRole("listitem", { name: "Fri, 13 Nov" });
    expect(within(late).getByText("10:45 AM")).toBeInTheDocument();
    expect(within(late).getByText("6:30 PM")).toBeInTheDocument();
    expect(within(late).getByText("7h 45m")).toBeInTheDocument();
    expect(within(late).getByText("45m")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/get_hours_report_days")?.body).toEqual({ p_employee_id: "e2", p_from: "2026-11-01", p_to: "2026-11-14" });
  });

  it("includes excused and in-progress lates in the overview and late filter", async () => {
    const user = userEvent.setup();
    mockFetch(routes());
    wrap(dashboard());
    const overview = await screen.findByRole("region", { name: "Attendance overview" });
    expect(within(overview).getByText("3")).toBeInTheDocument();
    expect(within(overview).getByText("2 unexcused · 1 excused")).toBeInTheDocument();
    await screen.findByRole("list", { name: "Daily attendance records" });
    await user.click(screen.getByRole("tab", { name: /^Late arrivals/ }));
    expect(within(list()).getAllByRole("listitem")).toHaveLength(3);
    expect(within(list()).queryByRole("listitem", { name: "Wed, 11 Nov" })).toBeNull();
    const excused = within(list()).getByRole("listitem", { name: "Thu, 12 Nov" });
    expect(within(excused).getByText("15m")).toBeInTheDocument();
    expect(within(excused).getByText("Excused")).toBeInTheDocument();
    const open = within(list()).getByRole("listitem", { name: "Sat, 14 Nov" });
    expect(within(open).getByText("<1m")).toBeInTheDocument();
    expect(within(open).getByText("Still in")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /^All days/ }));
    expect(within(list()).getAllByRole("listitem")).toHaveLength(5);
  });

  it("loads a complete previous month and clears the previous month's daily records while loading", async () => {
    const user = userEvent.setup();
    let finish: ((result: [number, unknown]) => void) | undefined;
    const calls = mockFetch({
      ...routes(),
      "/rpc/get_hours_report_days": (body) => (body as { p_from: string }).p_from === "2026-11-01"
        ? ok({ rows: records })
        : new Promise<[number, unknown]>((resolve) => { finish = resolve; }),
    });
    wrap(dashboard());
    await screen.findByRole("list", { name: "Daily attendance records" });
    await user.click(screen.getByRole("button", { name: "Previous month" }));
    await waitFor(() => expect(calls.filter((c) => c.path === "/rpc/get_hours_report_days").at(-1)?.body).toEqual({ p_employee_id: "e2", p_from: "2026-10-01", p_to: "2026-10-31" }));
    expect(screen.queryByRole("list", { name: "Daily attendance records" })).toBeNull();
    finish!(ok({ rows: [day("2026-10-28")] }));
    expect(await screen.findByRole("listitem", { name: "Wed, 28 Oct" })).toBeInTheDocument();
    expect(screen.queryByRole("listitem", { name: "Fri, 13 Nov" })).toBeNull();
  });

  it("requests new records when the selected employee changes", async () => {
    const calls = mockFetch({
      ...routes(),
      "/rpc/get_hours_report_days": (body) => ok({ rows: (body as { p_employee_id: string }).p_employee_id === "e2" ? records : [day("2026-11-09", { employee_id: "e3" })] }),
    });
    const view = wrap(dashboard());
    await screen.findByRole("list", { name: "Daily attendance records" });
    view.rerender(dashboard("e3"));
    await screen.findByRole("listitem", { name: "Mon, 9 Nov" });
    expect(within(list()).getAllByRole("listitem")).toHaveLength(1);
    expect(calls.filter((c) => c.path === "/rpc/get_hours_report_days").at(-1)?.body).toMatchObject({ p_employee_id: "e3" });
  });

  it("keeps overview totals visible and retries a failed daily-record request", async () => {
    const user = userEvent.setup();
    let down = true;
    mockFetch({ ...routes(), "/rpc/get_hours_report_days": () => down ? fail(503, "UNAVAILABLE", "Daily records are unavailable.") : ok({ rows: records }) });
    wrap(dashboard());
    expect(await screen.findByRole("region", { name: "Attendance overview" })).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("Daily records are unavailable.");
    down = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("list", { name: "Daily attendance records" })).toBeInTheDocument();
  });

  it("keeps daily records available if the monthly summary fails", async () => {
    mockFetch({ ...routes(), "/rpc/get_month_summary": () => fail(503, "UNAVAILABLE") });
    wrap(dashboard());
    expect(await screen.findByRole("list", { name: "Daily attendance records" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load this month.");
  });

  it("shows an empty state when the employee has no daily records", async () => {
    mockFetch(routes([]));
    wrap(dashboard());
    expect(await screen.findByText("No attendance records")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Daily attendance records" })).toBeNull();
  });

  it("shows no late arrivals without hiding the on-time records permanently", async () => {
    const user = userEvent.setup();
    mockFetch(routes([day("2026-11-11")]));
    wrap(dashboard());
    await screen.findByRole("list", { name: "Daily attendance records" });
    await user.click(screen.getByRole("tab", { name: /^Late arrivals/ }));
    expect(screen.getByText("No late arrivals")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /^All days/ }));
    expect(within(list()).getAllByRole("listitem")).toHaveLength(1);
  });

  it("uses each shift's timezone and distinguishes absent days from synthetic WFH punches", async () => {
    mockFetch(routes([
      day("2026-11-11", { timezone: "UTC" }),
      day("2026-11-10", { status: "absent", effective_in_at: null, effective_out_at: null, credited_seconds: 0 }),
      day("2026-11-09", { effective_source: "wfh", effective_in_at: "2026-11-09T04:30:00Z" }),
    ]));
    wrap(dashboard());
    await screen.findByRole("list", { name: "Daily attendance records" });
    expect(within(screen.getByRole("listitem", { name: "Wed, 11 Nov" })).getByText("4:25 AM")).toBeInTheDocument();
    const absent = within(screen.getByRole("listitem", { name: "Tue, 10 Nov" }));
    expect(absent.getByText("Unpaid leave")).toBeInTheDocument();
    expect(absent.getAllByText("—").length).toBeGreaterThanOrEqual(2);
    const wfh = within(screen.getByRole("listitem", { name: "Mon, 9 Nov" }));
    expect(wfh.getByText("Work from home")).toBeInTheDocument();
    expect(wfh.queryByText("10:00 AM")).toBeNull();
    expect(wfh.getByText("8h 30m")).toBeInTheDocument();
  });

  it("HR changes a day's times, marks a missed day as leave and takes leave back", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({
      ...routes([
        day("2026-11-11"),
        day("2026-11-10", { status: "absent", effective_in_at: null, effective_out_at: null }),
        day("2026-11-09", { status: "leave", leave_slots: 3, leave_category: "medical", effective_in_at: null, effective_out_at: null, leave_request: { id: "r1", state: "approved", category: "medical", name: "Medical leave" } } as Partial<DayRow>),
      ]),
      "/rpc/get_session_context": () => ok(ctx("hr")),
      "/rpc/list_leave_types": () => ok([{ id: "pl", name: "Paid leave" }]),
      "/rpc/set_attendance_day": () => ok({}),
      "/rpc/record_leave": () => ok({}),
      "/rpc/remove_leave": () => ok({}),
    });
    wrap(<EmployeeMonth employeeId="e2" today="2026-11-14" canSeePay canEdit />);
    await user.click(await screen.findByRole("button", { name: "Change times on Wed, 11 Nov" }));
    let sheet = within(screen.getByRole("dialog", { name: "Change Wed, 11 Nov" }));
    expect(sheet.getByLabelText("Punch in")).toHaveValue("09:55");
    await user.click(sheet.getByRole("button", { name: "Save" }));
    expect(sheet.getByText("Give a reason.")).toBeInTheDocument();
    await user.type(sheet.getByLabelText("Reason"), "Machine was off");
    await user.click(sheet.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Wed, 11 Nov changed.")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/set_attendance_day")!.body).toEqual({ p_employee_id: "e2", p_date: "2026-11-11", p_in_time: "09:55", p_out_time: "18:30", p_reason: "Machine was off" });

    await user.click(await screen.findByRole("button", { name: "Mark leave on Tue, 10 Nov" }));
    sheet = within(screen.getByRole("dialog", { name: "Add leave" }));
    await user.selectOptions(await sheet.findByLabelText("Kind of leave"), "pl");
    await user.type(sheet.getByLabelText("Reason"), "Told us by phone");
    await user.click(sheet.getByRole("button", { name: "Save leave" }));
    await waitFor(() => expect(calls.find((c) => c.path === "/rpc/record_leave")?.body).toEqual({ p_employee_id: "e2", p_leave_type_id: "pl", p_start_date: "2026-11-10", p_end_date: "2026-11-10", p_half: null, p_reason: "Told us by phone" }));

    await user.click(await screen.findByRole("button", { name: "Remove leave on Mon, 9 Nov" }));
    sheet = within(screen.getByRole("dialog", { name: "Remove medical leave?" }));
    await user.type(sheet.getByLabelText("Reason"), "Came to work");
    await user.click(sheet.getByRole("button", { name: "Remove leave" }));
    await waitFor(() => expect(calls.find((c) => c.path === "/rpc/remove_leave")?.body).toEqual({ p_request_id: "r1", p_reason: "Came to work" }));
  });

  it("nobody else sees a way to change a day", async () => {
    mockFetch(routes());
    wrap(dashboard());
    await screen.findByRole("list", { name: "Daily attendance records" });
    expect(screen.queryByRole("button", { name: /Change times|Mark leave|Add leave|Remove leave/ })).toBeNull();
  });

  it("does not show payroll amounts when pay access is unavailable", async () => {
    mockFetch(routes());
    wrap(dashboard("e2", false));
    await screen.findByRole("region", { name: "Attendance overview" });
    expect(screen.queryByText("Salary estimate")).toBeNull();
    expect(screen.queryByText("₹29,000")).toBeNull();
  });
});
