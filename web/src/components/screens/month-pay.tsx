"use client";

// Pay worked out from attendance. The server does the sums
// (hrms.month_deductions): monthly salary ÷ days in the month × paid days.
//   PayCard        one person's month, in plain steps
//   MonthPay       the same with month arrows (Payslips page, and a person's Pay tab)
//   PayrollSalary  everyone's month, for HR and Admin (Payroll → Salary)

import Link from "next/link";
import { useMemo, useState } from "react";
import { duration, monthRange, todayIn } from "@/lib/attendance";
import { type Paged, money } from "@/lib/people";
import { useSession } from "@/lib/session";
import { rpc } from "@/lib/api";
import { useRpc } from "@/lib/use-rpc";
import { type Cell, buildXlsx } from "@/lib/xlsx";
import { Banner, Button, EmptyState, ErrorState, KeyValue, LinkTabs, LoadingState, PageTitle, SectionCard, Sheet, StatusChip, TextField } from "../ui";
import { useAction } from "../forms";
import type { MonthSummary } from "./employee-month";
import { AdjustPaySheet, LateRuleCard } from "./hr-edit";
import { MonthNav } from "./month-calendar";

export const PAYROLL_PAGES = [
  { href: "/payroll", label: "Salary" },
  { href: "/payroll/uploads", label: "Payslips" },
] as const;

const num = (v: number | string | null | undefined) => (v == null ? 0 : Number(v));
export const dayCount = (v: number | string | null | undefined) => {
  const n = num(v);
  return `${Number(n.toFixed(2))} ${n === 1 ? "day" : "days"}`;
};
/** What a late arrival costs, in plain words. */
export function lateRuleText(rule: MonthSummary["late_rule"]): string {
  if (rule === "time") return "Coming late cuts only the time missed.";
  if (rule === "none") return "Coming late does not cut salary.";
  return rule === "four_lates_half" ? "Every 4 late days cut half a day." : "Every 4 late days cut 1 day.";
}

/** Pay for the days so far; a server without the figure still sends the month's estimate. */
export const payOf = (s: MonthSummary) => s.earned_so_far ?? s.estimated_pay ?? null;

export function PayCard({ s, today, title = "Pay", noSalary, onRemove }: { s: MonthSummary; today: string; title?: string; noSalary: string; onRemove?: (id: string) => void }) {
  if (s.monthly_salary == null) {
    return (
      <SectionCard>
        <h2 className="mb-1 text-title-sm font-semibold">{title}</h2>
        <p className="text-body-md text-text-secondary">{noSalary}</p>
      </SectionCard>
    );
  }
  const open = s.month.slice(0, 7) === today.slice(0, 7);
  const cur = s.currency;
  const cuts: [string, number][] = [
    ["Unpaid leave", num(s.unpaid_without_permission_days) + num(s.unpaid_with_permission_days)],
    ["Half days", num(s.half_day_cut_days)],
    [`Permission (${duration(s.permission_seconds)})`, num(s.permission_days)],
    [s.late_rule === "time" ? `Late (${duration(s.late_seconds)})` : `Late cut (${s.late_days} late)`, num(s.late_penalty_days)],
  ];
  return (
    <SectionCard>
      <h2 className="text-body-md font-medium text-text-secondary">{open ? `${title} so far this month` : title}</h2>
      <p className="text-headline-sm font-bold">{money(payOf(s), cur)}</p>
      {s.paid_days != null && (
        <p className="text-body-md text-text-secondary">
          {dayCount(s.paid_days)} × {money(s.per_day_amount, cur)} a day
        </p>
      )}
      <div className="mt-3 border-t border-border">
        <KeyValue k="Monthly salary" v={money(s.monthly_salary, cur)} />
        <KeyValue k="Days worked" v={dayCount(s.worked_days ?? s.present_days)} />
        {s.counted_days != null && <KeyValue k={open ? "Days so far, with days off" : "Days in the month"} v={dayCount(s.counted_days)} />}
        {cuts.filter(([, n]) => n > 0).map(([k, n]) => (
          <KeyValue key={k} k={k} v={<span className="text-error">− {dayCount(n)}</span>} />
        ))}
        {(s.adjustments ?? []).map((a) => (
          <KeyValue key={a.id} k={a.label} v={<span className={num(a.amount) < 0 ? "text-error" : "text-success"}>{num(a.amount) < 0 ? "− " : "+ "}{money(Math.abs(num(a.amount)), cur)}</span>} />
        ))}
        {onRemove && (s.adjustments ?? []).map((a) => (
          <button key={a.id} type="button" onClick={() => onRemove(a.id)} className="mr-4 inline-flex min-h-10 items-center text-body-md font-semibold text-primary">
            Remove {a.label}
          </button>
        ))}
        {open && <KeyValue k="If no more days are missed" v={money(s.estimated_pay, cur)} />}
      </div>
      {num(s.no_shift_days) > 0 && (
        <p className="mt-2 text-body-sm text-error">No shift was set for {dayCount(s.no_shift_days)}, so they are counted as paid.</p>
      )}
      <p className="mt-2 text-body-sm text-text-secondary">Weekly offs, holidays and paid or medical leave are paid. {lateRuleText(s.late_rule)}</p>
    </SectionCard>
  );
}

/** One person's pay, month by month; without an id, the signed-in person's own. */
export function MonthPay({ employeeId = null, now, canEdit = false }: { employeeId?: string | null; now?: Date; canEdit?: boolean }) {
  const { context } = useSession();
  const today = todayIn(context?.org.timezone ?? "Asia/Kolkata", now);
  const [delta, setDelta] = useState(0);
  const m = monthRange(today, delta);
  const q = useRpc<MonthSummary>("get_month_summary", { p_employee_id: employeeId, p_month: m.from });
  const [adding, setAdding] = useState(false);
  const a = useAction();
  const remove = (id: string) =>
    void a.run(async () => {
      await rpc("remove_pay_adjustment", { p_id: id });
      await q.mutate();
    }, "Could not remove it.");
  return (
    <section aria-label="Pay for the month" className="flex flex-col gap-2">
      <div className="flex items-center justify-end gap-1">
        <MonthNav label={m.label} onPrev={() => setDelta((d) => d - 1)} onNext={() => setDelta((d) => Math.min(0, d + 1))} nextDisabled={delta >= 0} />
      </div>
      {q.error ? (
        <ErrorState message="Could not work out this month." onRetry={() => q.mutate()} />
      ) : !q.data ? (
        <LoadingState />
      ) : (
        <PayCard s={q.data} today={today} title={employeeId ? "Pay" : "My pay"} noSalary={employeeId ? "Set the monthly salary to see the pay." : "Your monthly salary is not set yet. Ask HR."} onRemove={employeeId && canEdit ? remove : undefined} />
      )}
      {a.error && <Banner>{a.error}</Banner>}
      {employeeId && canEdit && q.data?.monthly_salary != null && (
        <Button variant="outlined" onClick={() => setAdding(true)}>
          Add a bonus or a cut
        </Button>
      )}
      {employeeId && adding && (
        <AdjustPaySheet
          employeeId={employeeId}
          month={m.from}
          monthLabel={m.label}
          onClose={() => setAdding(false)}
          onSaved={async () => {
            setAdding(false);
            await q.mutate();
          }}
        />
      )}
    </section>
  );
}

type PayRow = MonthSummary & {
  employee: { id: string; code: string; name: string; status: string };
  payslip_published?: boolean;
  paid_amount?: number | string | null;
};
type PaySheet = Paged<PayRow> & { totals?: { earned_so_far?: number | string; estimated_pay?: number | string; no_salary?: number } };

export function salaryRows(rows: PayRow[]): Cell[][] {
  return [
    ["ID", "Name", "Monthly salary", "Days worked", "Paid leave", "Unpaid leave", "Half days", "Permission", "Late", "Paid days", "Added", "Other cuts", "Pay"],
    ...rows.map((r): Cell[] => [
      r.employee.code,
      r.employee.name,
      r.monthly_salary == null ? "Not set" : num(r.monthly_salary),
      num(r.worked_days ?? r.present_days),
      num(r.paid_leave_days) + num(r.medical_leave_days),
      num(r.unpaid_with_permission_days) + num(r.unpaid_without_permission_days),
      num(r.half_day_cut_days),
      num(r.permission_days),
      num(r.late_penalty_days),
      r.paid_days == null ? "" : num(r.paid_days),
      num(r.additions),
      num(r.other_cuts),
      payOf(r) == null ? "" : num(payOf(r)),
    ]),
  ];
}

export function PayrollSalary({ now }: { now?: Date }) {
  const { context } = useSession();
  const today = todayIn(context?.org.timezone ?? "Asia/Kolkata", now);
  const [delta, setDelta] = useState(0);
  const [find, setFind] = useState("");
  const [open, setOpen] = useState<PayRow | null>(null);
  const m = monthRange(today, delta);
  const q = useRpc<PaySheet>("get_month_deductions", { p_month: m.from, p_search: null, p_limit: 200, p_offset: 0 }, { keepPreviousData: false });
  const all = useMemo(() => [...(q.data?.rows ?? [])].sort((a, b) => a.employee.name.localeCompare(b.employee.name)), [q.data]);
  const term = find.trim().toLowerCase();
  const rows = term ? all.filter((r) => `${r.employee.name} ${r.employee.code}`.toLowerCase().includes(term)) : all;
  const unset = q.data?.totals?.no_salary ?? all.filter((r) => r.monthly_salary == null).length;
  const total = q.data?.totals?.earned_so_far ?? all.reduce((n, r) => n + num(payOf(r)), 0);
  const download = () => {
    const url = URL.createObjectURL(buildXlsx(m.label, salaryRows(all)));
    const a = document.createElement("a");
    a.href = url;
    a.download = `salary-${m.from.slice(0, 7)}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return (
    <>
      <PageTitle title="Payroll" back="/home" />
      <div className="mx-auto flex max-w-xl flex-col gap-4 p-page pt-0 md:max-w-3xl lg:max-w-none">
        <LinkTabs label="Payroll" tabs={PAYROLL_PAGES} current="/payroll" />
        <div className="flex flex-wrap items-center gap-2">
          <MonthNav label={m.label} onPrev={() => setDelta((d) => d - 1)} onNext={() => setDelta((d) => Math.min(0, d + 1))} nextDisabled={delta >= 0} />
          <span className="flex-1" />
          <Button variant="outlined" disabled={!all.length} onClick={download}>
            Download Excel
          </Button>
        </div>
        {q.error ? (
          <ErrorState message={q.error instanceof Error && q.error.message ? q.error.message : "Could not work out the salaries."} onRetry={() => q.mutate()} />
        ) : !q.data ? (
          <LoadingState />
        ) : all.length === 0 ? (
          <EmptyState art="groups" title="No one was employed this month" />
        ) : (
          <>
            <SectionCard>
              <p className="text-body-md text-text-secondary">{delta === 0 ? "Total to pay so far" : "Total to pay"}</p>
              <p className="text-headline-sm font-bold">{money(total)}</p>
              <p className="text-body-sm text-text-secondary">Salary ÷ days in the month × paid days. Tap a name to see how it is worked out.</p>
            </SectionCard>
            {unset > 0 && <Banner tone="info">{unset === 1 ? "1 person has" : `${unset} people have`} no monthly salary set. Set it in People → Pay.</Banner>}
            {(q.data.total ?? 0) > all.length && <Banner tone="info">Showing the first {all.length} of {q.data.total} people.</Banner>}
            <TextField label="Find a person" type="search" value={find} onChange={(e) => setFind(e.target.value)} />
            <ul aria-label="Salary list" className="panel divide-y divide-border overflow-hidden p-0">
              {rows.map((r) => (
                <li key={r.employee.id}>
                  <button type="button" onClick={() => setOpen(r)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-sunken sm:px-5">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{r.employee.name}</span>
                      <span className="block text-body-sm text-text-secondary">
                        Worked {dayCount(r.worked_days ?? r.present_days)}
                        {num(r.cut_days) > 0 ? ` · ${dayCount(r.cut_days)} not paid` : ""}
                      </span>
                    </span>
                    {r.payslip_published && <StatusChip label="Payslip sent" tone="success" />}
                    <span className="shrink-0 text-right font-bold">{r.monthly_salary == null ? <span className="font-medium text-text-secondary">Salary not set</span> : money(payOf(r), r.currency)}</span>
                  </button>
                </li>
              ))}
              {rows.length === 0 && <li className="px-5 py-6 text-center text-text-secondary">No one by that name.</li>}
            </ul>
            <LateRuleCard onSaved={() => void q.mutate()} />
          </>
        )}
      </div>
      {open && (
        <Sheet title={open.employee.name} onClose={() => setOpen(null)}>
          <div className="flex flex-col gap-3">
            <PayCard s={open} today={today} title={`Pay for ${m.label}`} noSalary="No monthly salary is set. Open the person and set it in Pay." />
            {open.paid_amount != null && <KeyValue k="Amount on the payslip" v={money(open.paid_amount, open.currency)} />}
            <Link href={`/employees/${open.employee.id}`} className="press inline-flex min-h-12 items-center justify-center rounded-button border border-border font-semibold text-primary">
              Open {open.employee.name}
            </Link>
          </div>
        </Sheet>
      )}
    </>
  );
}
