// The menu: "My workspace" for everyone, "Administration" for HR and Admin.
// Pure data, fixed order, so role visibility is unit-tested. The server checks
// every page's access again.

import type { Caps } from "./roles";

export interface NavLink {
  href: string;
  label: string;
  art: string;
  /** Shows the number of requests waiting for a decision. */
  badge?: "reviews";
}

const WORKSPACE: NavLink[] = [
  { href: "/home", label: "Dashboard", art: "home" },
  { href: "/attendance/today", label: "Punch in / out", art: "fingerprint" },
  { href: "/attendance", label: "Attendance", art: "event_note" },
  { href: "/requests", label: "Requests", art: "description" },
  { href: "/leave", label: "Leave", art: "flight_takeoff" },
  { href: "/salary", label: "Payslips", art: "wallet" },
  { href: "/holidays", label: "Holidays", art: "beach" },
  { href: "/tasks", label: "Tasks", art: "task_alt" },
  { href: "/work", label: "Daily report", art: "edit_note" },
];

type NavCaps = Pick<Caps, "canViewEmployees" | "canReview" | "canManageDevices" | "canManagePayroll" | "isHrOrAdmin" | "canAudit">;

export function navFor(c: NavCaps): { workspace: NavLink[]; admin: NavLink[] } {
  const admin: NavLink[] = [];
  if (c.canViewEmployees) admin.push({ href: "/employees", label: "People", art: "groups" });
  if (c.canReview) admin.push({ href: "/approvals", label: "Approvals", art: "check_circle", badge: "reviews" });
  if (c.canManageDevices) admin.push({ href: "/devices", label: "Machines", art: "smartphone" });
  if (c.canManagePayroll) admin.push({ href: "/payroll/uploads", label: "Payroll", art: "payroll" });
  if (c.isHrOrAdmin) admin.push({ href: "/work?tab=team", label: "Team reports", art: "fact_check" });
  if (c.canAudit) admin.push({ href: "/admin/audit", label: "Activity log", art: "insights" });
  return { workspace: WORKSPACE, admin };
}

/** The four thumb-reach links at the bottom of a phone. */
export function quickFor(c: Pick<Caps, "canReview">): NavLink[] {
  return [
    { href: "/home", label: "Home", art: "home" },
    { href: "/attendance", label: "Attendance", art: "event_note" },
    c.canReview ? { href: "/approvals", label: "Approvals", art: "check_circle", badge: "reviews" } : { href: "/requests", label: "Requests", art: "description" },
    { href: "/action", label: "Actions", art: "grid_view" },
  ];
}

/** The link a path belongs to: the longest one that is the path or a parent of it. */
export function activeHref(path: string, links: readonly NavLink[]): string | null {
  if (path === "/punch") path = "/attendance/today"; // punching from this device is a step of that page
  let best: string | null = null;
  for (const { href } of links) {
    if (href.includes("?")) continue; // a tab of another page, never "current" by path alone
    if ((path === href || path.startsWith(href + "/")) && (best === null || href.length > best.length)) best = href;
  }
  return best;
}
