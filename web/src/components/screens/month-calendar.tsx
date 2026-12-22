"use client";

// A month of days with coloured dots. The kind of day is always in the
// accessible name and the tooltip; the dot only reinforces it.

import Link from "next/link";
import { useState } from "react";
import { DAY_KIND, type DayKind, type DayRow, addDays, dayKinds, dayStatus, monthRange } from "@/lib/attendance";
import { useRpc } from "@/lib/use-rpc";
import { Glyph } from "../glyphs";
import { Art, cx } from "../ui";

export function Legend({ kinds, className }: { kinds: DayKind[]; className?: string }) {
  return (
    <ul aria-label="Colours" className={cx("flex flex-wrap gap-x-4 gap-y-1.5 text-body-sm text-text-secondary", className)}>
      {kinds.map((k) => (
        <li key={k} className="flex items-center gap-1.5">
          <i aria-hidden className={cx("size-2.5 rounded-full", DAY_KIND[k].dot)} />
          {DAY_KIND[k].label}
        </li>
      ))}
    </ul>
  );
}

/** Left and right around a month's name. */
export function MonthNav({ label, onPrev, onNext, nextDisabled, middle }: { label: string; onPrev: () => void; onNext: () => void; nextDisabled?: boolean; middle?: React.ReactNode }) {
  const arrow = "press grid size-10 place-items-center rounded-full border border-border hover:bg-sunken disabled:opacity-35";
  return (
    <>
      <button type="button" aria-label="Previous month" className={arrow} onClick={onPrev}>
        <Glyph name="chevron_right" size={20} className="rotate-180" />
      </button>
      {middle ?? (
        <span className="min-w-[124px] text-center font-semibold" aria-live="polite">
          {label}
        </span>
      )}
      <button type="button" aria-label="Next month" disabled={nextDisabled} className={arrow} onClick={onNext}>
        <Glyph name="chevron_right" size={20} />
      </button>
    </>
  );
}

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Dates of the month with the empty places before the 1st (Monday first). */
export function monthDays(from: string): { lead: number; dates: string[] } {
  const first = new Date(`${from}T00:00:00Z`);
  const n = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return { lead: (first.getUTCDay() + 6) % 7, dates: Array.from({ length: n }, (_, i) => `${from.slice(0, 8)}${String(i + 1).padStart(2, "0")}`) };
}

export function CalendarDays({ from, rows, today, week = false }: { from: string; rows: DayRow[]; today: string; week?: boolean }) {
  const byDate = new Map(rows.map((r) => [r.shift_date, r]));
  const { lead, dates } = monthDays(from);
  // `week`: on phones only the current week shows until the month is opened.
  const monday = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
  const sunday = addDays(monday, 6);
  const seen = new Set(rows.flatMap(dayKinds));
  return (
    <>
      <div className="grid grid-cols-7 text-center text-[12px] font-medium text-text-secondary" aria-hidden>
        {WEEKDAYS.map((d) => (
          <span key={d}>{d}</span>
        ))}
      </div>
      <div className="mt-2 grid grid-cols-7 gap-y-1.5">
        {dates.map((date, i) => {
          const r = byDate.get(date);
          const kinds = r ? dayKinds(r) : [];
          const off = kinds.filter((k) => ["half", "permission"].includes(k)).map((k) => DAY_KIND[k].label);
          const label = r ? [dayStatus(r).label, ...off].join(", ") : "No schedule";
          const isToday = date === today;
          const quiet = !r || ["weekly_off", "day_off"].includes(r.status);
          const props = {
            "aria-label": `${i + 1}, ${label}`,
            title: label,
            "aria-current": isToday ? ("date" as const) : undefined,
            style: i === 0 ? { gridColumnStart: lead + 1 } : undefined,
            className: cx(
              "mx-auto flex h-11 w-full max-w-[46px] flex-col items-center justify-center gap-[5px] rounded-[13px] text-[15px] font-medium",
              isToday ? "bg-primary text-white" : quiet ? "text-placeholder" : "text-text",
              r && !isToday && "hover:bg-sunken",
              week && (date < monday || date > sunday) && "max-md:hidden",
            ),
          };
          const body = (
            <>
              {i + 1}
              <span aria-hidden className="flex h-[7px] gap-[3px]">
                {kinds.slice(0, 2).map((k) => (
                  <i key={k} className={cx("size-[7px] rounded-full", DAY_KIND[k].dot, isToday && "ring-1 ring-white")} />
                ))}
              </span>
            </>
          );
          return r ? (
            <Link key={date} href={`/attendance/${date}`} {...props}>
              {body}
            </Link>
          ) : (
            <span key={date} {...props}>
              {body}
            </span>
          );
        })}
      </div>
      {seen.size > 0 && <Legend kinds={(Object.keys(DAY_KIND) as DayKind[]).filter((k) => seen.has(k))} className={cx("mt-4 border-t border-border pt-3.5", week && "max-md:hidden")} />}
    </>
  );
}

/** The dashboard's calendar: this month, with arrows to earlier months. */
export function MonthCalendar({ today }: { today: string }) {
  const [delta, setDelta] = useState(0);
  const [open, setOpen] = useState(false);
  const range = monthRange(today, delta);
  const q = useRpc<{ rows: DayRow[] }>("list_my_attendance", { p_from: range.from, p_to: range.to });
  const week = delta === 0 && !open;
  return (
    <section aria-label="Attendance" className="panel p-4 sm:p-card">
      <div className="mb-4 flex items-center gap-2">
        <Art name="event_note" size={22} />
        <h2 className="flex-1 text-[19px] font-semibold tracking-[-0.03em]">
          <Link href="/attendance">Attendance</Link>
        </h2>
        <MonthNav
          label={range.label}
          onPrev={() => setDelta(delta - 1)}
          onNext={() => setDelta(Math.min(0, delta + 1))}
          nextDisabled={delta >= 0}
          middle={
            <>
              <span className="min-w-[112px] text-center text-body-md font-semibold max-md:hidden" aria-live="polite">
                {range.label}
              </span>
              <button type="button" aria-expanded={!week} aria-label={`${open ? "Show this week" : "Show full month"} · ${range.label}`} onClick={() => setOpen(!open)} className="flex min-h-10 items-center gap-0.5 whitespace-nowrap px-1 text-body-md font-semibold md:hidden">
                {range.label.replace(/^(\w{3})\w*/, "$1")}
                {delta === 0 && <Glyph name="expand_more" size={18} className={cx("transition-transform", open && "rotate-180")} />}
              </button>
            </>
          }
        />
      </div>
      <CalendarDays from={range.from} rows={q.data?.rows ?? []} today={today} week={week} />
    </section>
  );
}
