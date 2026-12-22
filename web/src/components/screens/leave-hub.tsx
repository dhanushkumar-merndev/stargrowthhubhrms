"use client";

// One place for everything about time off: what is left, asking for leave or
// working from home, what was asked before, and the holiday calendar. Each tab
// is the same screen that used to live on its own page, shown without its own
// header, so the rules (policy checks, balances, approvals) are not repeated.

import { useQueryState } from "@/lib/url-state";
import { PageTitle, PillTabs } from "../ui";
import { AttendanceRequestForm } from "./request-forms";
import { HolidayCalendar, LeaveApply, LeaveBalances } from "./leave";
import { MyRequests } from "./requests";

export const LEAVE_TABS = [
  { id: "balance", label: "Balance" },
  { id: "apply", label: "Apply" },
  { id: "history", label: "History" },
  { id: "wfh", label: "Work from home" },
  { id: "holidays", label: "Holidays" },
] as const;

export type LeaveTab = (typeof LEAVE_TABS)[number]["id"];

export function isLeaveTab(v: string | null | undefined): v is LeaveTab {
  return LEAVE_TABS.some((t) => t.id === v);
}

const HISTORY_KINDS = [
  { id: "", label: "All" },
  { id: "leave", label: "Leave" },
  { id: "wfh", label: "Work from home" },
] as const;

const WFH_KINDS = [{ id: "wfh", label: "Work from home" }] as const;

export function LeaveHub({ tab, year }: { tab?: string; year?: number }) {
  const [current, setCurrent] = useQueryState("tab", isLeaveTab(tab) ? tab : null, "balance");
  const active: LeaveTab = isLeaveTab(current) ? current : "balance";
  return (
    <>
      <PageTitle title="Leave & holidays" back="/action" />
      <div className="mx-auto flex max-w-xl flex-col gap-4 px-page pb-24 pt-2 md:max-w-3xl lg:max-w-none">
        <PillTabs label="Leave sections" tabs={LEAVE_TABS} value={active} onChange={setCurrent} />
        <div role="tabpanel" aria-label={LEAVE_TABS.find((t) => t.id === active)?.label}>
          {active === "balance" && <LeaveBalances embedded />}
          {active === "apply" && <LeaveApply embedded />}
          {active === "history" && <MyRequests embedded kinds={HISTORY_KINDS} initialKind="leave" />}
          {active === "wfh" && (
            <div className="flex flex-col gap-6">
              <AttendanceRequestForm kind="wfh" embedded />
              <section aria-label="Work from home history" className="flex flex-col gap-2">
                <h2 className="text-title-md font-semibold">Your work from home requests</h2>
                <MyRequests embedded kinds={WFH_KINDS} initialKind="wfh" />
              </section>
            </div>
          )}
          {active === "holidays" && <HolidayCalendar embedded initialYear={year} />}
        </div>
      </div>
    </>
  );
}
