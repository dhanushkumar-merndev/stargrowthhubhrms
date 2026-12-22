"use client";

// Dashboard panels: leave balance, requests, holidays, the month in numbers,
// and for HR and Admin the team list and what is waiting.

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { type Dashboard, type DayPeople, hoursLabel } from "@/lib/dashboard";
import { type AttendanceDayBoard, DAY_STATUS, type DayStatus } from "@/lib/devices";
import type { Balances } from "@/lib/leave";
import { useLive } from "@/lib/live";
import { niceTime } from "@/lib/punch-day";
import { KIND_ART, type RequestRow, requestDates, requestTitle, stateOf } from "@/lib/requests";
import { useRpc } from "@/lib/use-rpc";
import { Glyph } from "../glyphs";
import { Art, Avatar, StatusChip, cx } from "../ui";
import type { HomeSummary } from "./home";

export function Panel({ title, art, action, children, className, label }: { title: string; art?: string; action?: ReactNode; children: ReactNode; className?: string; label?: string }) {
  return (
    <section aria-label={label ?? title} className={cx("panel min-w-0 p-4 sm:p-card", className)}>
      <div className="mb-3 flex min-h-9 items-center justify-between gap-3">
        <h2 className="flex min-w-0 items-center gap-2.5 text-[18px] font-semibold leading-tight tracking-[-0.03em]">
          {art && <Art name={art} size={21} />}
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function More({ href, children = "View all" }: { href: string; children?: ReactNode }) {
  return (
    <Link href={href} className="flex min-h-10 shrink-0 items-center gap-1 text-body-md font-medium text-primary hover:text-primary-deep">
      {children} <Glyph name="chevron_right" size={16} />
    </Link>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="border-t border-border px-1 py-7 text-center text-body-md text-text-secondary">{children}</p>;

export function Bone({ className }: { className?: string }) {
  return <div aria-hidden className={cx("animate-pulse rounded-row bg-sunken", className)} />;
}

/* ── My day ─────────────────────────────────────────────────────────────── */

const days = (units: number) => String(+(units / 2).toFixed(1));

export function BalanceCard() {
  const rows = useRpc<Balances>("get_leave_balances", { p_leave_year: null }).data?.balances;
  const paid = (rows ?? []).filter((r) => typeof r.available_units === "number");
  const sum = (k: "available_units" | "allocated_units" | "used_units") => paid.reduce((n, r) => n + (r[k] ?? 0), 0);
  const left = sum("available_units");
  const total = sum("allocated_units");
  const share = total > 0 ? Math.min(1, Math.max(0, left / total)) : 0;
  return (
    <Link href="/leave?tab=apply" aria-label={paid.length ? `Leave balance: ${days(left)} days left. Apply for leave` : "Leave balance. Apply for leave"} className="press lift flex items-center gap-4 rounded-card border border-[#f0d9cd] bg-primary-soft p-4 sm:p-card">
      <span className="relative grid size-[82px] shrink-0 place-items-center">
        <svg viewBox="0 0 120 120" className="absolute inset-0 -rotate-90" fill="none" strokeWidth="9" aria-hidden>
          <circle cx="60" cy="60" r="54" stroke="#f3cfc4" />
          {share > 0 && <circle cx="60" cy="60" r="54" stroke="var(--color-primary)" strokeLinecap="round" pathLength="100" strokeDasharray={`${share * 100} 100`} className="ring-draw" />}
        </svg>
        <span className="text-center text-[12px] font-medium leading-tight">
          <span className="block text-[23px] font-bold tracking-[-0.04em]">{paid.length ? days(left) : "—"}</span>
          days
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[18px] font-semibold tracking-[-0.03em]">Leave balance</span>
        <span className="mt-1 block text-body-md text-text-secondary">
          {paid.length ? (
            <>
              <b className="font-semibold text-text">{days(total)}</b> allotted · <b className="font-semibold text-text">{days(sum("used_units"))}</b> used
            </>
          ) : rows ? (
            "No paid leave set up yet"
          ) : (
            "Loading…"
          )}
        </span>
        <span className="mt-2 flex items-center gap-1 text-body-md font-semibold text-primary">
          Apply for leave <Glyph name="chevron_right" size={16} />
        </span>
      </span>
    </Link>
  );
}

const reviewHref = (r: RequestRow) => (r.kind === "outdoor" ? "/attendance/outdoor" : r.kind === "punch_fix" ? "/attendance/fixes" : `/approvals/${r.id}`);

/** The latest few requests: mine, or (for a reviewer) those waiting for a decision. */
export function RequestsCard({ review }: { review: boolean }) {
  const q = useRpc<RequestRow[]>(review ? "list_request_center" : "list_my_requests", { p_kind: null, p_state: null, p_limit: 3 });
  const rows = (q.data ?? []).slice(0, 3);
  return (
    <Panel title={review ? "Awaiting approval" : "My requests"} art="description" action={<More href={review ? "/approvals" : "/leave?tab=history"} />}>
      {q.error ? (
        <Empty>Could not load requests.</Empty>
      ) : !q.data ? (
        <Bone className="h-32" />
      ) : rows.length === 0 ? (
        <Empty>{review ? "No requests to review." : "Your requests will appear here."}</Empty>
      ) : (
        <ul className="divide-y divide-border border-t border-border">
          {rows.map((r) => {
            const s = stateOf(r.state);
            return (
              <li key={r.id}>
                <Link href={review ? reviewHref(r) : `/requests/${r.id}`} className="press flex items-center gap-3 py-3.5">
                  <span className={cx("grid size-[42px] shrink-0 place-items-center rounded-full", KIND_ART[r.kind]?.tile ?? "bg-approvals-card")}>
                    <Art name={KIND_ART[r.kind]?.art ?? "assignment"} size={20} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body-md font-semibold">
                      {review && `${r.employee.name} · `}
                      {requestTitle(r)}
                    </span>
                    <span className="mt-0.5 block truncate text-body-sm text-text-secondary">{requestDates(r) || "No dates"}</span>
                  </span>
                  <StatusChip label={s.label} tone={s.tone} />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

export function HolidaysCard({ holidays }: { holidays?: HomeSummary["upcoming_holidays"] }) {
  const at = (ymd: string, o: Intl.DateTimeFormatOptions) => new Date(`${ymd.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { ...o, timeZone: "UTC" });
  return (
    <Panel title="Upcoming holidays" art="beach" action={<More href="/holidays" />}>
      {!holidays ? (
        <Bone className="h-24" />
      ) : holidays.length === 0 ? (
        <Empty>No holidays scheduled.</Empty>
      ) : (
        <ul className="divide-y divide-border border-t border-border">
          {holidays.slice(0, 3).map((h) => (
            <li key={h.date} className="flex items-center gap-3.5 py-3">
              <span aria-hidden className="grid min-h-[52px] min-w-[48px] place-content-center rounded-xl border border-[#f3dccb] bg-salary-card text-center text-[11px] font-semibold uppercase leading-tight text-salary-action">
                <b className="block text-[19px] font-bold text-text">{at(h.date, { day: "numeric" })}</b>
                {at(h.date, { month: "short" })}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-body-md font-semibold">{h.name ?? "Holiday"}</span>
                <span className="mt-0.5 block text-body-sm text-text-secondary">{at(h.date, { weekday: "long", day: "numeric", month: "short", year: "numeric" })}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Stat({ label, value, sub, href, warn }: { label: string; value: string | number; sub?: string; href?: string; warn?: boolean }) {
  const inner = (
    <>
      <p className="text-body-sm text-text-secondary">{label}</p>
      <p className={cx("mt-0.5 text-[22px] font-semibold tracking-[-0.03em]", warn && "text-error")}>{value}</p>
      {sub && <p className="text-[12px] text-text-secondary">{sub}</p>}
    </>
  );
  const cls = "block rounded-row bg-background px-3.5 py-3";
  return href ? (
    <Link href={href} className={cx(cls, "press hover:bg-sunken")}>
      {inner}
    </Link>
  ) : (
    <div className={cls}>{inner}</div>
  );
}

export function MonthCard({ d }: { d?: Dashboard }) {
  const m = d?.me.month;
  return (
    <Panel title="This month" art="insights">
      {!d || !m ? (
        <Bone className="h-[168px]" />
      ) : (
        <div className="grid grid-cols-2 gap-2.5">
          <Stat label="Days present" value={m.days + d.me.outdoor_days} sub={d.me.outdoor_days ? `${d.me.outdoor_days} outdoor` : undefined} href="/attendance" />
          <Stat label="Hours worked" value={hoursLabel(m.worked_minutes)} sub={m.days ? `${hoursLabel(Math.round(m.worked_minutes / m.days))} a day` : undefined} />
          <Stat label="Missed punch-outs" value={m.missed_out} warn={m.missed_out > 0} href="/attendance/today" />
          <Stat label="Open requests" value={d.me.open_requests + d.me.pending_fixes} href="/leave?tab=history" />
        </div>
      )}
    </Panel>
  );
}

const Aside = ({ children }: { children: ReactNode }) => <span className="shrink-0 text-body-md text-text-secondary">{children}</span>;

/* ── Team ───────────────────────────────────────────────────────────────── */

type Group = "Present" | "Outdoor" | "Off" | "Unmarked";

/** Which count a person's machine day falls under. */
export function teamGroup(s: DayStatus): Group {
  if (s === "outdoor") return "Outdoor";
  if (s === "absent") return "Off";
  if (s === "not_in") return "Unmarked";
  return "Present";
}
const GROUP: Record<string, string> = { Present: "bg-[#2c8a5a]", Outdoor: "bg-[#e0a31f]", Off: "bg-[#d2334b]", Unmarked: "bg-[#cdbfae]" };

function Split({ parts }: { parts: { label: string; n: number; dot: string }[] }) {
  return (
    <div className="mb-4 mt-2 flex h-2 overflow-hidden rounded-full bg-sunken" role="img" aria-label={parts.map((x) => `${x.label} ${x.n}`).join(", ")}>
      {parts.map((x) => (
        <i key={x.label} className={cx("transition-[flex-grow] duration-300", x.dot)} style={{ flexGrow: x.n }} />
      ))}
    </div>
  );
}

/** Everyone's day from the machines: counts that filter, search, live updates. */
export function TeamToday({ tz }: { tz: string }) {
  const q = useRpc<AttendanceDayBoard>("list_attendance_day", { p_date: null });
  useLive(["device.day", "device.punch"], () => void q.mutate(), 600);
  const [group, setGroup] = useState<Group | null>(null);
  const [text, setText] = useState("");
  const all = (q.data?.rows ?? []).map((r) => ({ r, g: teamGroup(r.status) }));
  const count = (g: Group) => all.filter((x) => x.g === g).length;
  const groups: { g: Group; label: string }[] = [
    { g: "Present", label: "Present" },
    { g: "Outdoor", label: "Outdoor" },
    { g: "Unmarked", label: "Not in yet" },
    { g: "Off", label: "Absent" },
  ];
  const needle = text.trim().toLowerCase();
  const rows = all.filter((x) => (!group || x.g === group) && `${x.r.employee.name} ${x.r.employee.code}`.toLowerCase().includes(needle));
  return (
    <Panel title="Team today" art="groups" action={<More href="/devices">Day board</More>}>
      {q.error ? (
        <Empty>
          {q.error.message}{" "}
          <button type="button" className="font-semibold text-primary" onClick={() => void q.mutate()}>
            Try again
          </button>
        </Empty>
      ) : !q.data ? (
        <Bone className="h-80" />
      ) : (
        <>
          <div className="grid grid-cols-4 gap-1" role="group" aria-label="Filter today's attendance">
            {groups.map(({ g, label }) => (
              <button key={g} type="button" aria-pressed={group === g} onClick={() => setGroup(group === g ? null : g)} className="press rounded-button py-2.5 text-center text-body-sm text-text-secondary hover:bg-sunken aria-pressed:bg-primary-soft aria-pressed:text-primary">
                <b className="block text-[26px] font-semibold leading-tight tracking-[-0.045em] text-text">{count(g)}</b>
                {label}
              </button>
            ))}
          </div>
          <Split parts={groups.map(({ g, label }) => ({ label, n: count(g), dot: GROUP[g] }))} />
          <label className="flex items-center gap-2 rounded-input border border-rim bg-white pl-3.5 focus-within:outline-2 focus-within:outline-primary">
            <Glyph name="search" size={20} className="text-text-secondary" />
            <input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Name or ID" aria-label="Find team member" className="min-h-11 min-w-0 flex-1 bg-transparent pr-3 outline-none placeholder:text-placeholder max-md:text-[16px]" />
          </label>
          {rows.length === 0 ? (
            <p className="py-8 text-center text-body-md text-text-secondary">
              No matches.{" "}
              <button
                type="button"
                className="min-h-10 font-semibold text-primary"
                onClick={() => {
                  setGroup(null);
                  setText("");
                }}
              >
                Show everyone
              </button>
            </p>
          ) : (
            <ul className="mt-1 max-h-[480px] divide-y divide-border overflow-y-auto overscroll-contain max-md:max-h-[340px]" aria-label="Team members">
              {rows.map(({ r }) => {
                const s = DAY_STATUS[r.status] ?? { label: r.status, tone: "neutral" as const };
                return (
                  <li key={r.employee.id}>
                    <Link href={`/employees/${r.employee.id}`} className="press flex items-center gap-3 py-3 pr-1">
                      <Avatar name={r.employee.name} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body-md font-semibold">{r.employee.name}</span>
                        <span className="mt-0.5 block truncate text-body-sm tabular-nums text-text-secondary">
                          {r.employee.code}
                          {r.first_in_at && ` · ${niceTime(r.first_in_at, tz)}${r.out_at ? ` – ${niceTime(r.out_at, tz)}` : ""}`}
                        </span>
                      </span>
                      <StatusChip label={s.label} tone={s.tone} />
                      <Glyph name="chevron_right" size={18} className="shrink-0 text-placeholder max-sm:hidden" />
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </Panel>
  );
}

/** Offices without a machine: counts from phone check-ins. */
export function PhoneTeamToday({ t }: { t: NonNullable<HomeSummary["team"]> }) {
  const parts = [
    { label: "On time", n: t.on_time, dot: GROUP.Present },
    { label: "Late", n: t.late, dot: GROUP.Outdoor },
    { label: "Not in yet", n: t.not_yet_in, dot: GROUP.Unmarked },
    { label: "Away", n: t.out_of_office, dot: GROUP.Off },
  ];
  return (
    <Panel title="Team today" art="groups" action={<More href="/reports/hours">Team hours</More>}>
      <ul className="grid grid-cols-4 gap-1">
        {parts.map((p) => (
          <li key={p.label} className="py-2.5 text-center text-body-sm text-text-secondary">
            <b className="block text-[26px] font-semibold leading-tight tracking-[-0.045em] text-text">{p.n}</b>
            {p.label}
          </li>
        ))}
      </ul>
      <Split parts={parts} />
      <p className="text-body-md text-text-secondary">
        {t.on_time + t.late} of {t.total} teammates have arrived.
      </p>
    </Panel>
  );
}

/** A team leader's own people. `bar` also shows who is in. */
export function MyTeamCard({ t }: { t: NonNullable<Dashboard["team"]> }) {
  const p: DayPeople = t;
  const parts = [
    { label: "In", n: p.punched_in, dot: GROUP.Present },
    { label: "Outdoor", n: p.outdoor, dot: GROUP.Outdoor },
    { label: "On leave", n: p.on_leave, dot: "bg-[#4f86c6]" },
    { label: "Not in", n: Math.max(0, p.total - p.punched_in - p.outdoor - p.on_leave), dot: GROUP.Unmarked },
  ];
  return (
    <Panel title="My team today" art="groups" action={<Aside>{t.total} people</Aside>}>
      <Split parts={parts} />
      <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-body-sm text-text-secondary">
        {parts.map((x) => (
          <li key={x.label} className="flex items-center gap-1.5">
            <i aria-hidden className={cx("size-2 rounded-full", x.dot)} />
            {x.label} <b className="font-semibold text-text">{x.n}</b>
          </li>
        ))}
      </ul>
      <div className="grid grid-cols-2 gap-2.5">
        <Stat label="Reports written" value={`${t.reports}/${t.total}`} href="/work?tab=team" />
        <Stat label="Open tasks" value={t.open_tasks} sub={t.overdue_tasks ? `${t.overdue_tasks} overdue` : undefined} warn={t.overdue_tasks > 0} href="/tasks?scope=team" />
      </div>
    </Panel>
  );
}
