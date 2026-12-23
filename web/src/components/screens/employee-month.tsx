"use client";

// Employee page → "Attendance" tab (HR/Admin): monthly overview, daily
// punches, late marks, and the salary estimate. Figures come from
// get_month_summary, which counts machine punches, app check-ins, leave and
// the shift's grace. What a late arrival costs is set in Payroll.

import { useState } from "react";
import { duration, monthRange } from "@/lib/attendance";
import { useRpc } from "@/lib/use-rpc";
import { Glyph } from "../glyphs";
import { Art, ErrorState, KeyValue, LoadingState, SectionCard } from "../ui";
import { EmployeeAttendance } from "./employee-attendance";
import { PayCard, dayCount, lateRuleText } from "./month-pay";

export type MonthSummary = {
  month: string;
  counted_to: string;
  days_in_month: number;
  worked_days?: number;
  worked_seconds?: number;
  workdays_so_far?: number;
  present_days: number;
  late_days: number;
  excused_late_days: number;
  late_penalty_days: number;
  /** "four_lates_half": 4 late days cut half a day. "four_lates": 1 day. "time": only the time missed. "none": no cut. */
  late_rule?: "time" | "four_lates" | "four_lates_half" | "none";
  /** Half days beside half-day leave: marked by HR, or only one half worked. */
  half_days?: number;
  half_day_cut_days?: number | string;
  late_seconds?: number;
  permission_seconds?: number;
  permission_days?: number | string;
  additions?: number | string;
  other_cuts?: number | string;
  adjustments?: { id: string; label: string; amount: number | string }[];
  lates_until_next_cut: number | null;
  unpaid_with_permission_days: number;
  unpaid_without_permission_days: number;
  paid_leave_days: number;
  medical_leave_days: number;
  outside_days: number;
  wfh_days: number;
  cut_days: number;
  monthly_salary?: number | string | null;
  currency?: string;
  per_day_amount?: number | string | null;
  estimated_deduction?: number | string | null;
  estimated_pay?: number | string | null;
  /** Days counted so far (from joining, up to today) and those that are paid. */
  counted_days?: number;
  paid_days?: number | string;
  no_shift_days?: number;
  /** The final salary, once HR or an Admin set it or finalised the month. */
  final_amount?: number | string | null;
  final_edited?: boolean;
  final_note?: string | null;
  finalised_at?: string | null;
  /** What attendance gave when it was set, and (payroll only) what it gives now. */
  calculated_amount?: number | string | null;
  calculated_now?: number | string | null;
  final_version?: number;
  final_by?: string | null;
  earned_so_far?: number | string | null;
};

const num = (v: number | string | null | undefined) => (v == null ? 0 : Number(v));
const days = dayCount;

export function EmployeeMonth({ employeeId, today, canSeePay, own = false, canEdit = false }: { employeeId: string; today: string; canSeePay: boolean; own?: boolean; canEdit?: boolean }) {
  const [delta, setDelta] = useState(0);
  const m = monthRange(today, delta);
  const q = useRpc<MonthSummary>("get_month_summary", { p_employee_id: employeeId, p_month: m.from }, { keepPreviousData: false });
  const s = q.data;

  return (
    <>
      <div className="flex items-center py-2">
        <button type="button" aria-label="Previous month" onClick={() => setDelta((d) => d - 1)} className="grid size-10 place-items-center rounded-full bg-attendance-card text-text">
          <Glyph name="chevron_right" className="rotate-180" />
        </button>
        <div className="flex-1 text-center" aria-live="polite">
          <h2 className="text-[17px] font-bold">{m.label}</h2>
          {delta === 0 && <p className="text-[12px] text-text-secondary">This month</p>}
        </div>
        <button
          type="button"
          aria-label="Next month"
          disabled={delta >= 0}
          onClick={() => setDelta((d) => Math.min(0, d + 1))}
          className="grid size-10 place-items-center rounded-full bg-attendance-card text-text disabled:bg-sunken disabled:opacity-40"
        >
          <Glyph name="chevron_right" />
        </button>
      </div>
      {q.error ? (
        <ErrorState message="Could not load this month." onRetry={() => q.mutate()} />
      ) : !s ? (
        <LoadingState />
      ) : (
        <>
          <section aria-label="Attendance overview" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <AttendanceMetric art="event_available" label="Days worked" value={String(s.worked_days ?? s.present_days)} note={`${s.worked_days ?? s.present_days} of ${s.workdays_so_far ?? "—"} workdays`} />
            <AttendanceMetric art="timer" label="Hours worked" value={duration(s.worked_seconds ?? 0)} note={`Counted up to ${s.counted_to}`} />
            <AttendanceMetric art="schedule" label="Late arrivals" value={String(s.late_days + s.excused_late_days)} note={`${s.late_days} unexcused · ${s.excused_late_days} excused`} />
            <AttendanceMetric art="event_busy" label="Unpaid leave" value={days(num(s.unpaid_without_permission_days) + num(s.unpaid_with_permission_days))} note="Days without approved paid leave" />
          </section>
        </>
      )}
      <EmployeeAttendance employeeId={employeeId} from={m.from} to={m.to < today ? m.to : today} own={own} edit={canEdit ? { today, onChanged: () => void q.mutate() } : undefined} />
      {s && (
        <div className="grid items-start gap-3 lg:grid-cols-2">
          <SectionCard>
            <h3 className="mb-2 text-title-sm font-semibold">Leave and work arrangements</h3>
            {num(s.paid_leave_days) + num(s.medical_leave_days) > 0 && (
              <KeyValue k="Paid leave" v={days(num(s.paid_leave_days) + num(s.medical_leave_days))} />
            )}
            {num(s.unpaid_with_permission_days) > 0 && <KeyValue k="Unpaid leave, asked for" v={days(s.unpaid_with_permission_days)} />}
            {num(s.half_days) > 0 && <KeyValue k="Half days" v={String(s.half_days)} />}
            {num(s.permission_seconds) > 0 && <KeyValue k="Permission" v={duration(s.permission_seconds)} />}
            {num(s.outside_days) + num(s.wfh_days) > 0 && <KeyValue k="Outside work / WFH" v={days(num(s.outside_days) + num(s.wfh_days))} />}
            {num(s.paid_leave_days) + num(s.medical_leave_days) + num(s.unpaid_with_permission_days) + num(s.outside_days) + num(s.wfh_days) + num(s.permission_seconds) + num(s.half_days) === 0 && <p className="text-body-md text-text-secondary">No leave or outside-work days this month.</p>}
          </SectionCard>
          <SectionCard>
            <h3 className="mb-2 text-title-sm font-semibold">Late arrivals and deductions</h3>
            <KeyValue k="Unexcused late days" v={String(s.late_days)} />
            {s.excused_late_days > 0 && <KeyValue k="Excused (approved request)" v={String(s.excused_late_days)} />}
            <KeyValue k="Salary days cut for lates" v={days(s.late_penalty_days)} />
            <p className="mt-2 text-body-sm text-text-secondary">
              {lateRuleText(s.late_rule)}
              {s.lates_until_next_cut != null && s.late_days % 4 ? ` ${s.lates_until_next_cut} more until the next cut.` : ""}
            </p>
          </SectionCard>
          {canSeePay && <PayCard s={s} today={today} noSalary="No monthly salary is set. Add it in the Pay tab." />}
        </div>
      )}
    </>
  );
}

function AttendanceMetric({ art, label, value, note }: { art: string; label: string; value: string; note: string }) {
  return (
    <SectionCard>
      <div className="mb-3 flex items-center gap-2">
        <Art name={art} size={22} />
        <h3 className="text-body-md font-medium text-text-secondary">{label}</h3>
      </div>
      <p className="text-[25px] font-bold leading-tight">{value}</p>
      <p className="mt-1.5 text-body-sm text-text-secondary">{note}</p>
    </SectionCard>
  );
}
