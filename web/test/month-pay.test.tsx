import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MonthPay, PayrollSalary, salaryRows } from "@/components/screens/month-pay";
import { jpegToPdf } from "@/lib/photo-pdf";
import { SessionProvider } from "@/lib/session";
import { ctx, mockFetch, ok } from "./helpers";

const NOW = new Date("2026-11-14T06:00:00Z");
const wrap = (ui: React.ReactNode) =>
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <SessionProvider>{ui}</SessionProvider>
    </SWRConfig>,
  );
const pay = (over: Record<string, unknown> = {}) => ({
  month: "2026-11-01", counted_to: "2026-11-14", days_in_month: 30, present_days: 8, worked_days: 8, late_days: 4, excused_late_days: 0, late_penalty_days: 1,
  lates_until_next_cut: 4, unpaid_with_permission_days: 0, unpaid_without_permission_days: 1, paid_leave_days: 1, medical_leave_days: 0, outside_days: 0, wfh_days: 0,
  cut_days: 2, monthly_salary: 30000, currency: "INR", per_day_amount: 1000, estimated_deduction: 2000, estimated_pay: 28000, counted_days: 14, paid_days: 12, earned_so_far: 12000, no_shift_days: 0, ...over,
});
const person = (code: string, name: string, over: Record<string, unknown> = {}) => ({ ...pay(over), employee: { id: code, code, name, status: "active" } }) as never;
afterEach(() => vi.unstubAllGlobals());

describe("Pay from days worked", () => {
  it("an employee sees the pay so far and why days are not paid", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({ "/rpc/get_session_context": () => ok(ctx("employee")), "/rpc/get_month_summary": () => ok(pay()) });
    wrap(<MonthPay now={NOW} />);
    expect(await screen.findByText("₹12,000")).toBeInTheDocument();
    expect(screen.getByText("12 days × ₹1,000 a day")).toBeInTheDocument();
    expect(screen.getByText("Late cut (4 late)")).toBeInTheDocument();
    expect(screen.getByText("Unpaid leave")).toBeInTheDocument();
    expect(screen.queryByText(/^Permission/)).not.toBeInTheDocument(); // nothing cut for it, so not listed
    expect(screen.queryByRole("button", { name: /Add a bonus/ })).not.toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/get_month_summary")!.body).toEqual({ p_employee_id: null, p_month: "2026-11-01" });
    await user.click(screen.getByRole("button", { name: "Previous month" }));
    expect(screen.getByText("October 2026")).toBeInTheDocument();
  });

  it("says when days had no shift, and works with a server that has no days figure", async () => {
    mockFetch({ "/rpc/get_session_context": () => ok(ctx("employee")), "/rpc/get_month_summary": () => ok(pay({ no_shift_days: 3, earned_so_far: undefined, paid_days: undefined, counted_days: undefined })) });
    wrap(<MonthPay now={NOW} />);
    expect(await screen.findByText(/No shift was set for 3 days/)).toBeInTheDocument();
    expect(screen.getAllByText("₹28,000")).toHaveLength(2);
  });

  it("HR sees everyone's pay, the total, and one person's steps", async () => {
    const user = userEvent.setup();
    mockFetch({
      "/rpc/get_session_context": () => ok(ctx("hr")),
      "/rpc/get_month_deductions": () => ok({ rows: [person("E2", "Ravi K"), person("E1", "Asha Rao", { monthly_salary: null, earned_so_far: null, estimated_pay: null })], total: 2, limit: 200, offset: 0, totals: { earned_so_far: 12000, no_salary: 1 } }),
    });
    wrap(<PayrollSalary now={NOW} />);
    const list = await screen.findByRole("list", { name: "Salary list" });
    expect(within(list).getAllByRole("button").map((b) => b.textContent)).toEqual([expect.stringContaining("Asha Rao"), expect.stringContaining("Ravi K")]);
    expect(within(list).getByText("Salary not set")).toBeInTheDocument();
    expect(screen.getByText(/1 person has no monthly salary/)).toBeInTheDocument();
    await user.click(within(list).getByRole("button", { name: /Ravi K/ }));
    expect(within(screen.getByRole("dialog", { name: "Ravi K" })).getByText("12 days × ₹1,000 a day")).toBeInTheDocument();
  });

  it("late and permission time cut only the time missed", async () => {
    mockFetch({ "/rpc/get_session_context": () => ok(ctx("employee")), "/rpc/get_month_summary": () => ok(pay({ late_rule: "time", late_seconds: 2700, late_penalty_days: 0.09, permission_seconds: 7200, permission_days: 0.25, unpaid_without_permission_days: 0 })) });
    wrap(<MonthPay now={NOW} />);
    expect(await screen.findByText("Late (45m)")).toBeInTheDocument();
    expect(screen.getByText("Permission (2h 00m)")).toBeInTheDocument();
    expect(screen.getByText("− 0.25 days")).toBeInTheDocument();
  });

  it("HR adds a bonus and removes it again", async () => {
    const user = userEvent.setup();
    let adjustments: unknown[] = [];
    const calls = mockFetch({
      "/rpc/get_session_context": () => ok(ctx("hr")),
      "/rpc/get_month_summary": () => ok(pay({ adjustments })),
      "/rpc/save_pay_adjustment": () => ((adjustments = [{ id: "a1", label: "Diwali bonus", amount: 1500 }]), ok({})),
      "/rpc/remove_pay_adjustment": () => ((adjustments = []), ok({})),
    });
    wrap(<MonthPay employeeId="e2" canEdit now={NOW} />);
    await user.click(await screen.findByRole("button", { name: "Add a bonus or a cut" }));
    const sheet = within(screen.getByRole("dialog"));
    await user.type(sheet.getByLabelText("For"), "Diwali bonus");
    await user.click(sheet.getByRole("button", { name: "Save" }));
    expect(sheet.getByText("Enter an amount, like 1500.")).toBeInTheDocument();
    await user.type(sheet.getByLabelText("Amount (₹)"), "1,500");
    await user.click(sheet.getByRole("button", { name: "Save" }));
    await user.click(await screen.findByRole("button", { name: "Remove Diwali bonus" }));
    expect(calls.find((c) => c.path === "/rpc/save_pay_adjustment")!.body).toEqual({ p_employee_id: "e2", p_month: "2026-11-01", p_label: "Diwali bonus", p_amount: 1500 });
    await screen.findByText("Unpaid leave");
    expect(calls.find((c) => c.path === "/rpc/remove_pay_adjustment")!.body).toEqual({ p_id: "a1" });
  });

  it("4 lates cut half a day, and half days have their own line", async () => {
    mockFetch({ "/rpc/get_session_context": () => ok(ctx("employee")), "/rpc/get_month_summary": () => ok(pay({ late_rule: "four_lates_half", late_penalty_days: 0.5, half_days: 1, half_day_cut_days: 0.5 })) });
    wrap(<MonthPay now={NOW} />);
    expect(await screen.findByText("Half days")).toBeInTheDocument();
    expect(screen.getByText(/Every 4 late days cut half a day/)).toBeInTheDocument();
  });

  it("HR changes one salary with a note, then finalises the month", async () => {
    const user = userEvent.setup();
    let row = person("E2", "Ravi K");
    let totals: Record<string, unknown> = { to_pay: 12000, not_final: 1, finalised: 0 };
    const calls = mockFetch({
      "/rpc/get_session_context": () => ok(ctx("hr")),
      "/rpc/get_month_deductions": () => ok({ rows: [row], total: 1, limit: 200, offset: 0, totals }),
      "/rpc/save_final_salary": () => ((row = person("E2", "Ravi K", { final_amount: 25000, final_edited: true, final_note: "Agreed", calculated_amount: 28000, final_version: 1 })), (totals = { to_pay: 25000, not_final: 1, finalised: 0 }), ok({})),
      "/rpc/finalise_pay_month": () => ((totals = { to_pay: 25000, not_final: 0, finalised: 1 }), ok({ finalised: 1 })),
    });
    wrap(<PayrollSalary now={NOW} />);
    await user.click(await screen.findByRole("button", { name: /Ravi K/ }));
    const form = within(screen.getByRole("form", { name: "Final salary" }));
    const amount = form.getByLabelText("Final salary (₹)");
    expect(amount).toHaveValue("28000");
    await user.clear(amount);
    await user.type(amount, "25,000");
    await user.click(form.getByRole("button", { name: "Save final salary" }));
    expect(form.getByText("Say why, in a few words.")).toBeInTheDocument();
    await user.type(form.getByLabelText("Why it is different"), "Agreed");
    await user.click(form.getByRole("button", { name: "Save final salary" }));
    expect(await screen.findByText("Worked out from attendance")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/save_final_salary")!.body).toEqual({ p_employee_id: "E2", p_month: "2026-11-01", p_amount: 25000, p_note: "Agreed", p_expected_version: 0 });
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: /^Finalise/ }));
    expect(screen.getByText(/This month is not over/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Finalise 1 salary" }));
    expect(await screen.findByText(/This month is final/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open the month again" })).not.toBeInTheDocument(); // Admin only
  });

  it("a final month shows the final salary, and takes no more bonuses", async () => {
    mockFetch({ "/rpc/get_session_context": () => ok(ctx("hr")), "/rpc/get_month_summary": () => ok(pay({ final_amount: 25000, final_edited: true, final_note: "Agreed", calculated_amount: 28000, finalised_at: "2026-12-01T05:00:00Z" })) });
    wrap(<MonthPay employeeId="e2" canEdit now={NOW} />);
    expect(await screen.findByText("Final salary")).toBeInTheDocument();
    expect(screen.getByText("₹25,000")).toBeInTheDocument();
    expect(screen.getByText("Agreed")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add a bonus or a cut" })).not.toBeInTheDocument();
  });

  it("the Excel rows carry numbers", () => {
    expect(salaryRows([person("E2", "Ravi K")])[1]).toEqual(["E2", "Ravi K", 30000, 8, 1, 1, 0, 0, 1, 12, 0, 0, 12000, 12000, ""]);
  });
});

describe("A photo as a PDF", () => {
  it("keeps the picture's bytes and points to every object", () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
    const out = jpegToPdf(jpeg, 1600, 900);
    const text = Buffer.from(out).toString("latin1");
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain("/MediaBox [0 0 842 595]");
    expect(text).toContain(Buffer.from(jpeg).toString("latin1"));
    const xref = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(xref, xref + 4)).toBe("xref");
    const offsets = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n/gm)].map((m) => Number(m[1]));
    offsets.forEach((o, i) => expect(text.slice(o, o + 7)).toBe(`${i + 1} 0 obj`));
    expect(offsets).toHaveLength(5);
  });
});
