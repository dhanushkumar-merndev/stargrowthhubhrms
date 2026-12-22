"use client";

// The Calendar page: holidays, and the person's own paid, unpaid and medical
// leave, half days and permissions, month by month. Every coloured day says in
// words what it is, on the day (wide screens) and in the list beside it.

import Link from "next/link";
import { useState } from "react";
import { satLabel } from "@/lib/admin";
import { DAY_KIND, type DayKind, type DayRow, addDays, clock, dayKinds, dayLabel, monthRange, todayIn } from "@/lib/attendance";
import { type HolidayYear, type LeaveType, SLOT_LABEL, splitHolidays } from "@/lib/leave";
import type { RequestRow } from "@/lib/requests";
import { useSession } from "@/lib/session";
import { useRpc } from "@/lib/use-rpc";
import { ErrorState, PageTitle, cx } from "../ui";
import { Legend, MonthNav, WEEKDAYS, monthDays } from "./month-calendar";

/** Days off in this calendar, in legend order. */
const OFF: DayKind[] = ["holiday", "paid", "unpaid", "medical", "half", "permission"];

export interface Mark {
  kind: DayKind;
  /** What the list says: "Diwali", "Afternoon shift", "10:00 AM – 12:00 PM". */
  detail: string;
}

/**
 * What each date of the month is. Attendance rows cover days up to a month
 * ahead; later leave comes from the approved requests themselves.
 */
export function monthMarks(a: { from: string; to: string; rows: DayRow[]; holidays: HolidayYear["holidays"]; leave: RequestRow[]; types: LeaveType[] }): Map<string, Mark[]> {
  const out = new Map<string, Mark[]>();
  const add = (date: string, m: Mark) => {
    if (date < a.from || date > a.to) return;
    const list = out.get(date) ?? [];
    if (!list.some((x) => x.kind === m.kind)) out.set(date, [...list, m]);
  };
  for (const h of a.holidays) if (h.state === "published") add(h.date.slice(0, 10), { kind: "holiday", detail: h.name + (h.office_name ? ` (${h.office_name} only)` : "") });
  const known = new Set<string>();
  for (const r of a.rows) {
    known.add(r.shift_date);
    for (const kind of dayKinds(r)) {
      if (!OFF.includes(kind)) continue;
      const half = r.leave_slots === 1 || r.half_day_mark === "first" ? SLOT_LABEL.AM : SLOT_LABEL.PM;
      const detail = kind === "half" ? [half, r.leave_category && DAY_KIND[r.leave_category].label.toLowerCase()].filter(Boolean).join(", ") : kind === "permission" && r.permission ? `${clock(r.permission.from_at, r.timezone)} – ${clock(r.permission.to_at, r.timezone)}` : "";
      add(r.shift_date, { kind, detail });
    }
  }
  for (const q of a.leave) {
    if (q.kind !== "leave" || q.state !== "approved" || !q.start_date) continue;
    const t = a.types.find((x) => x.id === q.leave_type?.id);
    const kind: DayKind = t && !t.paid ? "unpaid" : t?.attachment_class === "medical" ? "medical" : "paid";
    for (let d = q.start_date > a.from ? q.start_date : a.from; d <= (q.end_date ?? q.start_date) && d <= a.to; d = addDays(d, 1)) {
      if (known.has(d) || out.get(d)?.some((m) => m.kind === "holiday")) continue;
      add(d, { kind: q.units === 1 ? "half" : kind, detail: q.units === 1 ? (q.leave_type?.name ?? "") : "" });
    }
  }
  return out;
}

export function LeaveCalendar({ now = new Date() }: { now?: Date }) {
  const { context } = useSession();
  const today = todayIn(context?.org.timezone ?? "Asia/Kolkata", now);
  const [delta, setDelta] = useState(0);
  const range = monthRange(today, delta);
  const year = Number(range.from.slice(0, 4));
  const days = useRpc<{ rows: DayRow[] }>("list_my_attendance", { p_from: range.from, p_to: range.to });
  const holidays = useRpc<HolidayYear>("list_holidays", { p_year: year });
  const leave = useRpc<RequestRow[]>("list_my_requests", { p_kind: "leave", p_state: "approved", p_limit: 100 });
  const types = useRpc<LeaveType[]>("list_leave_types", { p_include_inactive: true });
  const marks = monthMarks({ from: range.from, to: range.to, rows: days.data?.rows ?? [], holidays: holidays.data?.holidays ?? [], leave: leave.data ?? [], types: types.data ?? [] });
  const { lead, dates } = monthDays(range.from);
  const listed = dates.flatMap((date) => (marks.get(date) ?? []).map((m) => ({ date, ...m })));
  // The next few from today, also across New Year.
  const thisYear = Number(today.slice(0, 4));
  const now1 = useRpc<HolidayYear>("list_holidays", { p_year: thisYear });
  const now2 = useRpc<HolidayYear>("list_holidays", { p_year: thisYear + 1 });
  const next = splitHolidays([...(now1.data?.holidays ?? []), ...(now2.data?.holidays ?? [])], today).upcoming.slice(0, 5);
  const failed = days.error ?? holidays.error;
  return (
    <>
      <PageTitle title="Calendar" back="/home" />
      <div className="mx-auto grid max-w-xl items-start gap-4 px-page pb-10 md:max-w-none lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] lg:gap-5">
        <section aria-label={range.label} className="panel p-3.5 sm:p-card">
          <div className="mb-4 flex items-center justify-between gap-2">
            <MonthNav label={range.label} onPrev={() => setDelta(delta - 1)} onNext={() => setDelta(delta + 1)} />
          </div>
          {failed && <ErrorState message={failed.message || "Could not load the calendar."} onRetry={() => (void days.mutate(), void holidays.mutate())} />}
          <div className="grid grid-cols-7 text-center text-[12px] font-medium text-text-secondary" aria-hidden>
            {WEEKDAYS.map((d) => (
              <span key={d}>{d}</span>
            ))}
          </div>
          <ol aria-label="Days" className="mt-2 grid grid-cols-7 gap-1 sm:gap-1.5">
            {dates.map((date, i) => {
              const m = marks.get(date) ?? [];
              const top = m[0];
              return (
                <li
                  key={date}
                  aria-current={date === today ? "date" : undefined}
                  aria-label={`${dayLabel(date)}${m.length ? `: ${m.map((x) => [DAY_KIND[x.kind].label, x.detail].filter(Boolean).join(", ")).join("; ")}` : ""}`}
                  style={i === 0 ? { gridColumnStart: lead + 1 } : undefined}
                  className={cx("flex min-h-[46px] min-w-0 flex-col rounded-[11px] p-1.5 text-[14px] font-medium max-md:items-center md:min-h-[76px] md:px-1.5 md:py-2", top ? DAY_KIND[top.kind].cell : "bg-background", date === today && "ring-2 ring-primary")}
                >
                  {i + 1}
                  {m.slice(0, 2).map((x) => (
                    <span key={x.kind} aria-hidden className="mt-1 flex min-w-0 max-w-full items-start gap-[3px] text-[11px] font-semibold leading-tight tracking-[-0.01em]">
                      <i className={cx("size-2 shrink-0 rounded-full md:mt-[3px]", DAY_KIND[x.kind].dot)} />
                      <span className="min-w-0 break-words max-md:hidden">{x.kind === "holiday" ? x.detail : DAY_KIND[x.kind].label}</span>
                    </span>
                  ))}
                </li>
              );
            })}
          </ol>
          <Legend kinds={OFF} className="mt-4 border-t border-border pt-3.5" />
        </section>
        <div className="flex flex-col gap-4">
          <section aria-label="This month" className="panel p-4 sm:p-card">
            <h2 className="mb-2 text-[18px] font-semibold tracking-[-0.03em]">{range.label.split(" ")[0]}</h2>
            {listed.length === 0 ? (
              <p className="py-3 text-body-md text-text-secondary">No holidays or leave this month.</p>
            ) : (
              <ul className="divide-y divide-border">
                {listed.map((x) => (
                  <li key={x.date + x.kind} className="flex items-center gap-3 py-2.5 text-body-md">
                    <i aria-hidden className={cx("size-2.5 shrink-0 rounded-full", DAY_KIND[x.kind].dot)} />
                    <span className="w-[92px] shrink-0 text-text-secondary">{dayLabel(x.date)}</span>
                    <span className="min-w-0 font-medium">
                      {x.kind === "holiday" ? x.detail : DAY_KIND[x.kind].label}
                      {x.kind !== "holiday" && x.detail && <span className="block text-body-sm font-normal text-text-secondary">{x.detail}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <Link href="/leave" className="mt-2 inline-flex min-h-11 items-center font-semibold text-primary">
              Apply for leave
            </Link>
          </section>
          <section aria-label="Next holidays" className="panel p-4 sm:p-card">
            <h2 className="mb-2 text-[18px] font-semibold tracking-[-0.03em]">Next holidays</h2>
            {next.length === 0 ? (
              <p className="py-3 text-body-md text-text-secondary">{now1.data ? "No holidays added yet." : "Loading…"}</p>
            ) : (
              <ul className="divide-y divide-border">
                {next.map((h) => (
                  <li key={h.id} className="flex gap-3 py-2.5 text-body-md">
                    <span className="w-[92px] shrink-0 text-text-secondary">{dayLabel(h.date)}</span>
                    <span className="min-w-0 font-medium">
                      {h.name}
                      {h.office_name && <span className="block text-body-sm font-normal text-text-secondary">{h.office_name} only</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {holidays.data && <p className="mt-2 text-body-sm text-text-secondary">Saturdays: {satLabel(holidays.data.saturday_off_weeks ?? 0)}.</p>}
            {holidays.data?.can_manage && (
              <Link href="/admin/leave-policies?tab=holidays" className="mt-1 inline-flex min-h-11 items-center font-semibold text-primary">
                Change holidays
              </Link>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
