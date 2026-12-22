"use client";

// Dashboard. Everyone gets "My day"; HR and Admin open on "Team" and can
// switch. The banner carries the live office clock and the one thing to do
// now: where the office has a machine, punching in happens there.

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Dashboard } from "@/lib/dashboard";
import { niceTime } from "@/lib/punch-day";
import { useSession } from "@/lib/session";
import { minutesLabel } from "@/lib/tasks";
import { useQueryState } from "@/lib/url-state";
import { useRpc } from "@/lib/use-rpc";
import { Glyph } from "../glyphs";
import { Art, ErrorState, cx } from "../ui";
import { CelebrationsCard } from "./celebrations";
import { BalanceCard, HolidaysCard, MonthCard, MyTeamCard, OrgWeek, PhoneTeamToday, RequestsCard, TeamToday, WaitingCard, WeekCard, WorkCard } from "./home-cards";
import { MonthCalendar } from "./month-calendar";
import { TwoStepNudge } from "./two-step";

/** get_home_summary, the same call the Android Home uses. */
export interface HomeSummary {
  today: string;
  org: { name: string; timezone: string };
  shift: {
    shift_date?: string;
    kind?: string;
    is_required?: boolean;
    start_at?: string;
    end_at?: string;
    next_action?: "IN" | "OUT" | null;
    blocked_reason?: string | null;
    session_state?: string | null;
    effective_in_at?: string | null;
    effective_out_at?: string | null;
    credited_seconds?: number | null;
    is_late?: boolean;
    checkin_opens_at?: string | null;
    outside_reason?: string | null;
  } | null;
  team: { on_time: number; late: number; not_yet_in: number; out_of_office: number; total: number } | null;
  upcoming_holidays: { date: string; name: string | null }[];
  extras?: { admin_tasks?: { kind: string; title?: string }[]; latest_payslip?: { salary_month?: string } | null };
  exception_days: number;
  pending_reviews: number;
  unassigned_reviews: number;
}

export function greetingFor(minutes: number): string {
  return minutes < 12 * 60 ? "Good morning" : minutes < 17 * 60 ? "Good afternoon" : "Good evening";
}

export function firstName(name: string | undefined): string {
  return (name ?? "").trim().split(/\s+/)[0] ?? "";
}

/** The wall clock in the organisation's time zone. */
export function orgClock(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true, weekday: "long", day: "numeric", month: "long", year: "numeric" }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const hour12 = Number(get("hour")) % 12;
  const pm = get("dayPeriod").toUpperCase() === "PM";
  return {
    time: `${get("hour").padStart(2, "0")}:${get("minute")}`,
    seconds: get("second"),
    period: pm ? "PM" : "AM",
    minutes: (hour12 + (pm ? 12 : 0)) * 60 + Number(get("minute")),
    weekday: get("weekday"),
    date: `${get("day")} ${get("month")} ${get("year")}`,
  };
}

/** Ticks on its own, so the rest of the page does not redraw every second. */
function useNow(fixed: Date | undefined, everyMs: number): Date {
  const [tick, setTick] = useState(() => fixed ?? new Date());
  useEffect(() => {
    if (fixed) return;
    const id = setInterval(() => setTick(new Date()), everyMs);
    return () => clearInterval(id);
  }, [fixed, everyMs]);
  return fixed ?? tick;
}

const COLUMN = "grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 lg:gap-5";

export function Home({ now }: { now?: Date }) {
  const { context, caps } = useSession();
  const home = useRpc<HomeSummary>("get_home_summary");
  const dash = useRpc<Dashboard>("get_dashboard");
  const [view, setView] = useQueryState("view", null, "team");
  const at = useNow(now, 30_000);
  const tz = context?.org.timezone ?? "Asia/Kolkata";
  const c = orgClock(at, tz);
  const team = caps.isHrOrAdmin && view !== "me";
  const d = dash.data;
  const h = home.data;
  const today = h?.today?.slice(0, 10) ?? new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(at);
  const holidays = <HolidaysCard holidays={h ? h.upcoming_holidays : home.error ? [] : undefined} />;
  return (
    <div className="px-page pt-5 md:pt-8">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-body-md text-text-secondary">
            <Art name="wb_sunny" size={18} />
            {c.weekday}, {c.date}
          </p>
          <h1 className="display mt-2 text-[clamp(31px,3.3vw,46px)]">
            {greetingFor(c.minutes)}, {firstName(context?.employee.name)}
          </h1>
          <p className="mt-1 text-body-md text-text-secondary">
            {context?.org.name} · {context?.employee.code}
          </p>
        </div>
        {caps.isHrOrAdmin && (
          <div className="flex rounded-[13px] bg-[#f0e4d3] p-1 max-md:w-full" role="group" aria-label="Dashboard view">
            {(
              [
                ["team", "Team"],
                ["me", "My day"],
              ] as const
            ).map(([k, label]) => (
              <button key={k} type="button" aria-pressed={(k === "team") === team} onClick={() => setView(k)} className="press min-h-10 flex-1 whitespace-nowrap rounded-[10px] px-5 text-body-md font-semibold text-text-secondary aria-pressed:bg-surface aria-pressed:text-primary aria-pressed:shadow-sm">
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      <Banner at={at} now={now} tz={tz} home={h} dash={d} failed={Boolean(home.error && dash.error)} />
      <Shortcuts team={team} />
      <Notices h={h} staff={caps.isHrOrAdmin} />

      {dash.error && (
        <div className="panel mb-4">
          <ErrorState message={dash.error.message || "Could not load your numbers."} onRetry={() => void dash.mutate()} />
        </div>
      )}
      {/* Two columns from tablets up. On phones the left column's cards come
          first, except that My day opens with the leave balance. */}
      <div className="grid items-start gap-4 max-md:grid-cols-[minmax(0,1fr)] md:grid-cols-2 lg:grid-cols-[minmax(0,1.13fr)_minmax(0,1fr)] lg:gap-5">
        {team ? (
          <>
            <div className={COLUMN}>
              {d && !d.has_machines ? h?.team && <PhoneTeamToday t={h.team} /> : <TeamToday tz={tz} />}
              {d?.org && <OrgWeek o={d.org} />}
              {d?.team && <MyTeamCard t={d.team} />}
            </div>
            <div className={COLUMN}>
              <RequestsCard review />
              {d?.org && <WaitingCard o={d.org} />}
              {holidays}
              <CelebrationsCard />
            </div>
          </>
        ) : (
          <>
            <div className={cx(COLUMN, "max-md:order-2")}>
              <MonthCalendar today={today} />
              <WeekCard d={d} />
              <MonthCard d={d} />
              {d?.team && !caps.isHrOrAdmin && <MyTeamCard t={d.team} />}
            </div>
            <div className="contents md:grid md:grid-cols-[minmax(0,1fr)] md:gap-4 lg:gap-5">
              <BalanceCard />
              <div className={cx(COLUMN, "max-md:order-3")}>
                <RequestsCard review={false} />
                <WorkCard d={d} />
                {holidays}
                <CelebrationsCard />
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/* ── Banner: the clock and the next step ────────────────────────────────── */

interface NextStep {
  line: string;
  /** Dot beside the line. */
  tone: "good" | "wait" | "off";
  actions: { href: string; label: string; art: string }[];
}

const elapsed = (from: string, at: Date) => minutesLabel(Math.max(0, Math.floor((at.getTime() - new Date(from).getTime()) / 60000))) || "0 m";
const OUTSIDE = { href: "/attendance/outdoor/new", label: "Outdoor punch-in", art: "location" };
const WFH = { href: "/leave?tab=wfh", label: "Work from home", art: "home" };
const DETAILS = { href: "/attendance/today", label: "Today's details", art: "event_note" };
const FIX = { href: "/corrections/new", label: "Request a change", art: "edit_calendar" };

function blockedLine(blocked: string | null | undefined, s: HomeSummary["shift"], tz: string): string {
  switch (blocked) {
    case "outside_work":
      return `Outside work today${s?.outside_reason ? ` (${s.outside_reason})` : ""}. No check-in needed.`;
    case "work_from_home":
      return "Working from home today (approved). No check-in needed.";
    case "on_leave":
      return "You are on approved leave today.";
    case "weekly_off":
      return "Today is your weekly off.";
    case "day_off":
      return "Today is a day off.";
    case "no_office":
      return "No office is assigned to you yet.";
    case "not_open_yet":
      return `Check-in opens at ${niceTime(s?.checkin_opens_at, tz)}.`;
    case "window_closed":
      return "The check-in window has closed for today.";
    case "completed":
      return "You have completed today's shift.";
    case "needs_correction":
      return "This shift needs a punch correction.";
    default:
      return s ? "Check-in is currently unavailable." : "No shift is scheduled for you today.";
  }
}

/** What today looks like and the one or two things worth doing about it. */
export function nextStep(home: HomeSummary | undefined, dash: Dashboard | undefined, tz: string, at: Date): NextStep {
  const s = home?.shift ?? null;
  const t = dash?.me.today;
  const blocked = s?.blocked_reason ?? null;
  if (dash?.has_machines && t) {
    if (t.first_in_at && t.out_at)
      return { tone: "good", line: `Done for today · ${niceTime(t.first_in_at, tz)} – ${niceTime(t.out_at, tz)}${t.worked_minutes ? ` · ${minutesLabel(t.worked_minutes)} worked` : ""}`, actions: [DETAILS] };
    if (t.first_in_at)
      return { tone: "good", line: `Punched in at ${niceTime(t.first_in_at, tz)} · ${elapsed(t.first_in_at, at)} so far`, actions: [{ href: "/attendance/today", label: "Punch out", art: "logout" }, FIX] };
    if (t.outdoor === "counted") return { tone: "good", line: "Outdoor work today. No punch-in needed.", actions: [DETAILS] };
    if (t.outdoor === "rejected") return { tone: "wait", line: "Your outdoor punch-in was rejected.", actions: [DETAILS] };
  }
  if (blocked === "holiday" || s?.kind === "holiday") {
    const name = home?.upcoming_holidays.find((x) => x.date.slice(0, 10) === home.today.slice(0, 10))?.name;
    return { tone: "off", line: `Happy holiday!${name ? ` ${name} ·` : ""} No check-in needed today.`, actions: [] };
  }
  if (dash?.has_machines) {
    if (blocked && ["on_leave", "work_from_home", "outside_work", "weekly_off", "day_off"].includes(blocked)) return { tone: "off", line: blockedLine(blocked, s, tz), actions: [] };
    return { tone: "wait", line: "Not punched in yet. Punch in at the machine.", actions: [OUTSIDE, WFH] };
  }
  if (s?.session_state === "closed")
    return { tone: "good", line: `Done for today · ${niceTime(s.effective_in_at, tz)} – ${niceTime(s.effective_out_at, tz)} · ${minutesLabel(Math.floor((s.credited_seconds ?? 0) / 60)) || "0 m"} credited`, actions: [{ ...DETAILS, href: "/attendance" }] };
  if (s?.next_action === "OUT")
    return {
      tone: "good",
      line: s.effective_in_at ? `Checked in at ${niceTime(s.effective_in_at, tz)} · ${elapsed(s.effective_in_at, at)} so far${s.is_late ? " · late" : ""}` : "Checked in",
      actions: [{ href: "/punch", label: "Check out", art: "logout" }, FIX],
    };
  if (s?.next_action === "IN") return { tone: "wait", line: "Not checked in. Ready when you are.", actions: [{ href: "/punch", label: "Check in", art: "login" }, WFH] };
  return { tone: blocked === "not_open_yet" || blocked === "needs_correction" ? "wait" : "off", line: blockedLine(blocked, s, tz), actions: blocked === "needs_correction" ? [FIX] : [] };
}

function LiveTime({ now, tz }: { now?: Date; tz: string }) {
  const c = orgClock(useNow(now, 1000), tz);
  return (
    <p role="img" aria-label={`Office time ${c.time} ${c.period}`} className="whitespace-nowrap text-[clamp(42px,4.4vw,60px)] font-bold leading-none tracking-[-0.045em] tabular-nums">
      {c.time}
      <span className="font-medium opacity-75">:{c.seconds}</span> <span className="align-[14%] text-[0.36em] font-semibold tracking-normal">{c.period}</span>
    </p>
  );
}

const KIND: Record<string, string> = { workday: "Office shift", extra_workday: "Office shift", holiday: "Holiday", weekly_off: "Weekly off", day_off: "Day off" };

function Banner({ at, now, tz, home, dash, failed }: { at: Date; now?: Date; tz: string; home?: HomeSummary; dash?: Dashboard; failed: boolean }) {
  const s = home?.shift;
  const ready = Boolean(dash || home);
  const step = ready ? nextStep(home, dash, tz, at) : null;
  const shift = s ? [KIND[s.kind ?? ""] ?? "Shift", s.is_required && s.start_at && s.end_at ? `${niceTime(s.start_at, tz)} – ${niceTime(s.end_at, tz)}` : null].filter(Boolean).join(" · ") : "";
  return (
    <section aria-label="Today" className="relative isolate overflow-hidden rounded-[20px] bg-primary-deep text-white shadow-lift">
      <div aria-hidden className="scene scene-day absolute inset-0 -z-20" />
      <div aria-hidden className="absolute inset-0 -z-10 bg-[linear-gradient(90deg,#6d0f0ce6_0%,#7d120e99_42%,transparent_78%)] max-md:bg-[linear-gradient(180deg,#6d0f0ccc_0%,#7d120e8c_60%,#6d0f0cd9_100%)]" />
      <div className="flex min-h-[212px] flex-col items-start justify-center gap-3.5 px-5 py-6 md:px-9">
        <p className="flex min-h-7 items-start gap-2.5 text-[15px] font-medium leading-snug" aria-live="polite">
          <i aria-hidden className={cx("mt-1.5 size-2.5 shrink-0 rounded-full", step?.tone === "good" ? "bg-[#7ee0a8]" : step?.tone === "wait" ? "bg-[#ffd27a]" : "bg-white/60")} />
          {step ? step.line : failed ? "Could not load today. Pull to refresh or try again." : "Checking today…"}
        </p>
        <LiveTime now={now} tz={tz} />
        <p className="min-h-5 text-body-md text-white/85">{shift}</p>
        <div className="flex min-h-12 w-full flex-wrap gap-2.5 md:w-auto">
          {step?.actions.map((a, i) => (
            <Link
              key={a.href + a.label}
              href={a.href}
              className={cx(
                "press flex min-h-12 items-center justify-center gap-2 rounded-button whitespace-nowrap px-5 text-[15px] font-semibold max-md:flex-auto max-md:px-2.5 max-md:text-[14px]",
                i === 0 ? "bg-[#fffaf0] text-primary-deep shadow-md hover:bg-white" : "border border-white/55 bg-white/10 text-white backdrop-blur-sm hover:bg-white/20",
              )}
            >
              <Art name={a.art} size={19} className="text-current" />
              {a.label}
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ── Shortcuts and notices ──────────────────────────────────────────────── */

const MINE = [
  { href: "/leave?tab=apply", label: "Apply for leave", art: "flight_takeoff" },
  { href: "/requests", label: "My requests", art: "description" },
  { href: "/salary", label: "Payslips", art: "wallet" },
  { href: "/work", label: "Daily report", art: "edit_note" },
];
const TEAM = [
  { href: "/employees/new", label: "Add employee", art: "person_add" },
  { href: "/employees", label: "People", art: "groups" },
  { href: "/devices", label: "Machines", art: "fingerprint" },
  { href: "/payroll/uploads", label: "Payroll", art: "payroll" },
];

function Shortcuts({ team }: { team: boolean }) {
  return (
    <nav aria-label="Quick actions" className="mb-4 grid grid-cols-4 border-b border-border py-2 lg:mb-5">
      {(team ? TEAM : MINE).map((s, i) => (
        <Link key={s.href} href={s.href} className={cx("press group flex min-h-[54px] items-center gap-3 rounded-button px-4 text-[15px] font-semibold hover:bg-sunken max-md:flex-col max-md:justify-center max-md:gap-1.5 max-md:px-1 max-md:text-center max-md:text-[12px] max-md:leading-tight", i > 0 && "md:border-l md:border-border")}>
          <Art name={s.art} size={22} />
          <span className="md:flex-1">{s.label}</span>
          <Glyph name="north_east" size={17} className="text-text-secondary transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 max-lg:hidden" />
        </Link>
      ))}
    </nav>
  );
}

function Notices({ h, staff }: { h?: HomeSummary; staff: boolean }) {
  const slip = h?.extras?.latest_payslip?.salary_month;
  const month = slip ? new Date(`${slip.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }) : null;
  const items: { href: string; art: string; text: string; go: string; alert?: boolean }[] = [];
  if (h && h.exception_days > 0) items.push({ href: "/attendance?filter=needs_correction", art: "error", text: `${h.exception_days} day${h.exception_days === 1 ? " needs" : "s need"} a punch correction`, go: "Fix a punch", alert: true });
  if (h && h.unassigned_reviews > 0) items.push({ href: "/approvals?scope=unassigned", art: "person_search", text: `${h.unassigned_reviews} request${h.unassigned_reviews === 1 ? " needs" : "s need"} an approver assigned`, go: "Review", alert: true });
  if (month) items.push({ href: "/salary", art: "receipt_long", text: `${month} payslip is ready`, go: "Open" });
  for (const t of h?.extras?.admin_tasks ?? []) if (t.kind !== "reviewer_missing" && t.title) items.push({ href: t.kind === "archive_due" ? "/admin/archive" : "/action", art: t.kind === "archive_due" ? "archive" : "task_alt", text: t.title, go: "Open" });
  return (
    <div className="mb-4 grid gap-2.5 empty:hidden lg:mb-5">
      {staff && <TwoStepNudge />}
      {items.map((i) => (
        <Link key={i.href + i.text} href={i.href} className={cx("press flex min-h-12 items-center gap-3 rounded-row border px-4 py-2.5 text-body-md", i.alert ? "border-[#f2c9c2] bg-error-soft" : "border-border bg-surface")}>
          <Art name={i.art} size={20} className={i.alert ? "text-error" : "text-primary"} />
          <span className="flex-1 font-medium">{i.text}</span>
          <span className="font-semibold text-primary">{i.go}</span>
        </Link>
      ))}
    </div>
  );
}
