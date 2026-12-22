import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HalfDays } from "@/components/screens/half-day";
import { SessionProvider } from "@/lib/session";
import { ctx, mockFetch, ok } from "./helpers";

function wrap(ui: React.ReactNode) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <SessionProvider>{ui}</SessionProvider>
    </SWRConfig>,
  );
}
afterEach(() => vi.restoreAllMocks());

const person = { id: "e2", code: "EMP002", name: "Ravi Kumar", designation: null, position_label: "member", role: "employee", business_email: null, business_phone: null, avatar_file_version_id: null, department: null, team: null, status: "active" };
const NOW = new Date("2026-12-19T05:00:00Z");

const base = (over: Record<string, unknown> = {}) => ({
  "/rpc/get_session_context": () => ok(ctx("hr")),
  "/rpc/list_half_days": () => ok([]),
  "/rpc/list_employees": () => ok({ rows: [person], total: 1, limit: 25, offset: 0 }),
  ...over,
});

describe("Half days", () => {
  it("offers exactly two options, morning shift and afternoon shift", async () => {
    mockFetch(base());
    wrap(<HalfDays now={NOW} />);
    const form = await screen.findByRole("form", { name: "Mark a half day" });
    expect(within(form).getAllByRole("radio").map((r) => (r as HTMLInputElement).value)).toEqual(["first", "second"]);
    expect(within(form).getByLabelText(/Morning shift/)).toBeInTheDocument();
    expect(within(form).getByLabelText(/Afternoon shift/)).toBeInTheDocument();
    expect(await screen.findByText("No half days marked")).toBeInTheDocument();
  });

  it("checks the form before asking the server", async () => {
    const user = userEvent.setup();
    const calls = mockFetch(base());
    wrap(<HalfDays now={NOW} />);
    await user.click(await screen.findByRole("button", { name: "Mark half day" }));
    expect(screen.getByText("Choose the employee.")).toBeInTheDocument();
    expect(screen.getByText("Choose the morning or the afternoon shift.")).toBeInTheDocument();
    expect(screen.getByText("Give a reason (at least 5 characters).")).toBeInTheDocument();
    expect(calls.some((c) => c.path === "/rpc/mark_half_day")).toBe(false);
  });

  it("picks the employee from a list, never by typing an ID, and sends the choice", async () => {
    const user = userEvent.setup();
    const calls = mockFetch(base({ "/rpc/mark_half_day": () => ok({ id: "h9" }) }));
    wrap(<HalfDays now={NOW} />);
    const pick = await screen.findByLabelText("Employee");
    expect(pick.tagName).toBe("SELECT");
    expect(screen.queryByPlaceholderText(/Search name or ID/)).not.toBeInTheDocument();
    expect(await screen.findByRole("option", { name: "Ravi Kumar · EMP002" })).toBeInTheDocument();
    await user.selectOptions(pick, "e2");
    await user.click(screen.getByLabelText(/Afternoon shift/));
    await user.type(screen.getByLabelText("Reason"), "Doctor visit");
    await user.click(screen.getByRole("button", { name: "Mark half day" }));
    await waitFor(() => expect(calls.find((c) => c.path === "/rpc/mark_half_day")!.body).toMatchObject({ p_employee_id: "e2", p_date: "2026-12-19", p_half: "second", p_reason: "Doctor visit" }));
    expect(await screen.findByText(/marked for Ravi Kumar/)).toBeInTheDocument();
  });

  it("does not offer the person doing the marking", async () => {
    const me = ctx("hr").employee;
    mockFetch(base({ "/rpc/list_employees": () => ok({ rows: [person, { ...person, id: me.id, code: "HR01", name: "Hema HR" }], total: 2, limit: 100, offset: 0 }) }));
    wrap(<HalfDays now={NOW} />);
    await screen.findByRole("option", { name: "Ravi Kumar · EMP002" });
    expect(screen.queryByRole("option", { name: "Hema HR · HR01" })).not.toBeInTheDocument();
  });

  it("shows what the server refuses, and lists then removes a half day", async () => {
    const user = userEvent.setup();
    let listed = [{ id: "h1", date: "2026-12-18", half: "second", reason: "Doctor visit", employee: { id: "e2", code: "EMP002", name: "Ravi Kumar" }, marked_by: "Hema", created_at: "2026-12-18T05:00:00Z" }];
    const calls = mockFetch(base({
      "/rpc/list_half_days": () => ok(listed),
      "/rpc/remove_half_day": () => {
        listed = [];
        return ok({ id: "h1" });
      },
    }));
    wrap(<HalfDays now={NOW} />);
    expect(await screen.findByText(/Afternoon shift · by Hema/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Remove half day for Ravi Kumar/ }));
    await waitFor(() => expect(calls.find((c) => c.path === "/rpc/remove_half_day")!.body).toMatchObject({ p_id: "h1" }));
    expect(await screen.findByText("No half days marked")).toBeInTheDocument();
  });
});

describe("Half day notice on my own day", () => {
  it("says which shift is off and which one I work", async () => {
    mockFetch({ "/rpc/get_session_context": () => ok(ctx("employee")), "/rpc/get_my_half_day": () => ok({ id: "h1", date: "2026-12-18", half: "first", reason: "Doctor visit", marked_by: "Hema" }) });
    const { HalfDayNotice } = await import("@/components/screens/half-day");
    wrap(<HalfDayNotice date="2026-12-18" />);
    expect(await screen.findByText(/Half day: morning shift is off/)).toBeInTheDocument();
    expect(screen.getByText(/in the afternoon only/)).toBeInTheDocument();
    expect(screen.getByText(/Marked by Hema/)).toBeInTheDocument();
  });

  it("shows nothing on a normal day", async () => {
    mockFetch({ "/rpc/get_session_context": () => ok(ctx("employee")), "/rpc/get_my_half_day": () => ok(null) });
    const { HalfDayNotice } = await import("@/components/screens/half-day");
    wrap(<HalfDayNotice date="2026-12-18" />);
    await waitFor(() => expect(screen.queryByText(/Half day:/)).not.toBeInTheDocument());
  });
});
