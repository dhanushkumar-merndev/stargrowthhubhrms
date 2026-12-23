"use client";

// Leave & requests: ask for any kind of time off from one row of tiles, see
// what was asked before, and what is left. The forms and their rules are the
// ones the single pages use.

import { useEffect, useRef, useState } from "react";
import type { Balances, LeaveType } from "@/lib/leave";
import { daysLabel, halfDayType, needsCertificate } from "@/lib/leave";
import { useQueryState } from "@/lib/url-state";
import { useRpc } from "@/lib/use-rpc";
import { Glyph } from "../glyphs";
import { Art, PageTitle, PillTabs, cx } from "../ui";
import { LeaveApply, LeaveBalances } from "./leave";
import { AttendanceRequestForm, ExpenseForm, PermissionForm } from "./request-forms";
import { MyRequests } from "./requests";

export const LEAVE_TABS = [
  { id: "apply", label: "Apply" },
  { id: "history", label: "My requests" },
  { id: "balance", label: "Leave balance" },
] as const;

export type LeaveTab = (typeof LEAVE_TABS)[number]["id"];

export function isLeaveTab(v: string | null | undefined): v is LeaveTab {
  return LEAVE_TABS.some((t) => t.id === v);
}

interface Ask {
  id: string;
  label: string;
  hint: string;
  art: string;
}

/** Everything a person can ask for: their leave types, then the shorter kinds. */
export function askTiles(types: LeaveType[], balances: Balances | undefined): Ask[] {
  const order = (t: LeaveType) => (t.attachment_class === "medical" ? 2 : t.paid ? 0 : 1);
  const leave = [...types].sort((a, b) => order(a) - order(b)).map((t): Ask => {
    const left = balances?.balances.find((b) => b.leave_type.id === t.id)?.available_units;
    const medical = t.attachment_class === "medical";
    const hint = needsCertificate(t) && medical ? (left != null ? `${daysLabel(left)} left · certificate needed` : "Certificate needed") : !t.paid ? "Salary is cut" : left != null ? `${daysLabel(left)} left` : "";
    return { id: t.id, label: t.name, hint, art: medical ? "medical" : t.paid ? "beach" : "event_busy" };
  });
  const half: Ask[] = halfDayType(types) ? [{ id: "half", label: "Half day", hint: "Half a day's salary is cut", art: "contrast" }] : [];
  const unpaid = types.filter((t) => !t.paid && t.attachment_class !== "medical").map((t) => t.id);
  return [
    ...leave.filter((t) => !unpaid.includes(t.id)),
    ...half,
    ...leave.filter((t) => unpaid.includes(t.id)),
    { id: "permission", label: "Permission", hint: "A few hours · salary is cut", art: "schedule" },
    { id: "expense", label: "Expense", hint: "Shoot, subscription, domain…", art: "receipt_long" },
    { id: "wfh", label: "Work from home", hint: "", art: "home" },
    { id: "comp_off", label: "Comp-off", hint: "Worked on a day off", art: "event_available" },
  ];
}

function Apply({ initial }: { initial?: string }) {
  const [ask, setAsk] = useQueryState("ask", initial ?? null, "");
  const types = useRpc<LeaveType[]>("list_leave_types", { p_include_inactive: false }).data;
  const balances = useRpc<Balances>("get_leave_balances", { p_leave_year: null }).data;
  const tiles = askTiles(types ?? [], balances);
  const picked = tiles.find((t) => t.id === ask);
  // On a phone the form opens below the tiles: bring it into view.
  const form = useRef<HTMLElement>(null);
  const [tapped, setTapped] = useState(0);
  useEffect(() => {
    if (tapped) form.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, [tapped]);
  return (
    <div className="flex flex-col gap-5">
      <section aria-label="What do you need?">
        <h2 className="mb-3 text-title-md font-semibold tracking-[-0.02em]">What do you need?</h2>
        <div role="radiogroup" aria-label="What do you need?" className="grid grid-cols-2 gap-2.5 md:grid-cols-3 lg:grid-cols-4">
          {tiles.map((t) => (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={t.id === ask}
              onClick={() => (setAsk(t.id), setTapped((n) => n + 1))}
              className={cx("press relative flex min-h-[92px] flex-col items-start gap-1.5 rounded-card border p-3.5 text-left", t.id === ask ? "border-primary bg-primary-soft" : "border-border bg-surface hover:border-rim")}
            >
              <Art name={t.art} size={24} />
              <span className="text-[15px] font-semibold leading-tight">{t.label}</span>
              {t.hint && <span className="text-body-sm leading-tight text-text-secondary">{t.hint}</span>}
              {t.id === ask && <Glyph name="check" size={18} className="absolute right-3 top-3 text-primary" />}
            </button>
          ))}
        </div>
      </section>
      {picked && (
        <section aria-label={picked.label} className="panel scroll-mt-20 overflow-hidden" key={picked.id} ref={form}>
          <h2 className="px-page pt-4 text-[19px] font-semibold tracking-[-0.03em]">{picked.label}</h2>
          {picked.id === "permission" ? (
            <PermissionForm embedded />
          ) : picked.id === "expense" ? (
            <ExpenseForm embedded />
          ) : picked.id === "wfh" || picked.id === "comp_off" ? (
            <AttendanceRequestForm kind={picked.id} embedded />
          ) : picked.id === "half" ? (
            <LeaveApply embedded half />
          ) : (
            <LeaveApply embedded initialType={picked.id} />
          )}
        </section>
      )}
    </div>
  );
}

export function LeaveHub({ tab, ask }: { tab?: string; ask?: string }) {
  const [current, setCurrent] = useQueryState("tab", isLeaveTab(tab) ? tab : null, "apply");
  const active: LeaveTab = isLeaveTab(current) ? current : "apply";
  return (
    <>
      <PageTitle title="Leave & requests" back="/home" />
      <div className="mx-auto flex max-w-xl flex-col gap-5 px-page pb-10 md:max-w-3xl lg:max-w-none">
        <PillTabs label="Leave sections" tabs={LEAVE_TABS} value={active} onChange={setCurrent} />
        <div role="tabpanel" aria-label={LEAVE_TABS.find((t) => t.id === active)?.label}>
          {active === "apply" && <Apply initial={ask} />}
          {active === "history" && <MyRequests embedded />}
          {active === "balance" && <LeaveBalances />}
        </div>
      </div>
    </>
  );
}
