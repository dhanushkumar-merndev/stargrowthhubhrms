"use client";

// A month of attendance as dates with a status dot. Status is always in the
// accessible name and the tooltip; the dot only reinforces it.

import Link from "next/link";
import { useState } from "react";
import { type DayRow, addDays, dayStatus, monthRange } from "@/lib/attendance";
import { useRpc } from "@/lib/use-rpc";
import { Glyph } from "../glyphs";
import { Art, type Tone, cx } from "../ui";

function dotOf(r: DayRow | undefined): string {
  if (!r || r.status === "upcoming" || r.status === "weekly_off" || r.status === "day_off") return "bg-transparent";
  if (r.status === "holiday") return "bg-[#975ebc]";
  return { success: "bg-[#2c8a5a]", warning: "bg-[#e0a31f]", error: "bg-[#d2334b]", info: "bg-[#4f86c6]", neutral: "bg-transparent" }[dayStatus(r).tone];
}

const LEGEND: [string, string][] = [
  ["bg-[#2c8a5a]", "Present"],
  ["bg-[#e0a31f]", "Late / pending"],
  ["bg-[#d2334b]", "Absent / fix"],
  ["bg-[#4f86c6]", "Leave"],
  ["bg-[#975ebc]", "Holiday"],
];

export function CalendarDays({ from, rows, today, week = false }: { from: string; rows: DayRow[]; today: string; week?: boolean }) {
  const byDate = new Map(rows.map((r) => [r.shift_date, r]));
  const first = new Date(`${from}T00:00:00Z`);
  const days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7; // Monday first
  // `week`: on phones only the current week shows until the month is opened.
  const monday = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
  const sunday = addDays(monday, 6);
  return (
    <>
      <div className="grid grid-cols-7 text-center text-[12px] font-medium text-text-secondary" aria-hidden>
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
          <span key={d}>{d}</span>
        ))}
      </div>
      <div className="mt-2 grid grid-cols-7 gap-y-1.5">
        {Array.from({ length: days }, (_, i) => {
          const d = i + 1;
          const date = `${from.slice(0, 8)}${String(d).padStart(2, "0")}`;
          const r = byDate.get(date);
          const s: { label: string; tone: Tone } = r ? dayStatus(r) : { label: "No schedule", tone: "neutral" };
          const isToday = date === today;
          const off = r && ["weekly_off", "day_off"].includes(r.status);
          const props = {
            "aria-label": `${d}, ${s.label}`,
            title: s.label,
            "aria-current": isToday ? ("date" as const) : undefined,
            style: i === 0 ? { gridColumnStart: lead + 1 } : undefined,
            className: cx(
              "mx-auto flex h-11 w-full max-w-[46px] flex-col items-center justify-center gap-[5px] rounded-[13px] text-[15px] font-medium",
              isToday ? "bg-primary text-white" : off || !r ? "text-placeholder" : "text-text",
              r && !isToday && "hover:bg-sunken",
              week && (date < monday || date > sunday) && "max-md:hidden",
            ),
          };
          const body = (
            <>
              {d}
              <i aria-hidden className={cx("size-[7px] rounded-full", dotOf(r), isToday && r && dotOf(r) !== "bg-transparent" && "ring-1 ring-white")} />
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
      <ul className={cx("mt-4 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-border pt-3.5 text-[12px] text-text-secondary", week && "max-md:hidden")}>
        {LEGEND.map(([dot, label]) => (
          <li key={label} className="flex items-center gap-1.5">
            <i aria-hidden className={cx("size-2 rounded-full", dot)} />
            {label}
          </li>
        ))}
      </ul>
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
  const arrow = "press grid size-10 place-items-center rounded-full border border-border hover:bg-sunken disabled:opacity-35";
  return (
    <section aria-label="Attendance" className="panel p-4 sm:p-card">
      <div className="mb-4 flex items-center gap-2">
        <Art name="event_note" size={22} />
        <h2 className="flex-1 text-[19px] font-semibold tracking-[-0.03em]">
          <Link href="/attendance">Attendance</Link>
        </h2>
        <button type="button" aria-label="Previous month" className={arrow} onClick={() => setDelta(delta - 1)}>
          <Glyph name="chevron_right" size={20} className="rotate-180" />
        </button>
        <span className="min-w-[112px] text-center text-body-md font-semibold max-md:hidden" aria-live="polite">
          {range.label}
        </span>
        <button type="button" aria-expanded={!week} aria-label={`${open ? "Show this week" : "Show full month"} · ${range.label}`} onClick={() => setOpen(!open)} className="flex min-h-10 items-center gap-0.5 whitespace-nowrap px-1 text-body-md font-semibold md:hidden">
          {range.label.replace(/^(\w{3})\w*/, "$1")}
          {delta === 0 && <Glyph name="expand_more" size={18} className={cx("transition-transform", open && "rotate-180")} />}
        </button>
        <button type="button" aria-label="Next month" disabled={delta >= 0} className={arrow} onClick={() => setDelta(Math.min(0, delta + 1))}>
          <Glyph name="chevron_right" size={20} />
        </button>
      </div>
      <CalendarDays from={range.from} rows={q.data?.rows ?? []} today={today} week={week} />
    </section>
  );
}
