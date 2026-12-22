// The one menu: "My workspace" for everyone, "Administration" for HR and
// Admin. Each page is listed once. Set-up screens HR and Admin open rarely are
// behind "More tools" (lib/menu.ts). Pure data, fixed order, so role
// visibility is unit-tested. The server checks every page's access again.

import { moreTools } from "./menu";
import type { Caps } from "./roles";

export interface NavLink {
  href: string;
  label: string;
  art: string;
  /** Shows the number of requests waiting for a decision. */
  badge?: "reviews";
}

const WORKSPACE: NavLink[] = [
  { href: "/home", label: "Home", art: "home" },
  { href: "/attendance/today", label: "Punch in / out", art: "fingerprint" },
  { href: "/attendance", label: "My attendance", art: "event_note" },
  { href: "/leave", label: "Leave & requests", art: "flight_takeoff" },
  { href: "/holidays", label: "Calendar", art: "beach" },
  { href: "/salary", label: "Payslips", art: "wallet" },
  { href: "/tasks", label: "My work", art: "task_alt" },
  { href: "/documents", label: "Documents", art: "description" },
];

export function navFor(c: Caps): { workspace: NavLink[]; admin: NavLink[] } {
  const admin: NavLink[] = [];
  if (c.canReview) admin.push({ href: "/approvals", label: "Approvals", art: "check_circle", badge: "reviews" });
  if (c.canViewEmployees) admin.push({ href: "/employees", label: "People", art: "groups" });
  if (c.canManagePayroll) admin.push({ href: "/payroll/uploads", label: "Payroll", art: "payroll" });
  if (c.canManageDevices) admin.push({ href: "/devices", label: "Machines", art: "smartphone" });
  if (moreTools(c).length) admin.push({ href: "/action", label: "More tools", art: "grid_view" });
  return { workspace: WORKSPACE, admin };
}

/** The thumb-reach links at the bottom of a phone; the fourth place opens the menu. */
export function quickFor(c: Pick<Caps, "canReview">): NavLink[] {
  return [
    { href: "/home", label: "Home", art: "home" },
    { href: "/attendance", label: "Attendance", art: "event_note" },
    c.canReview ? { href: "/approvals", label: "Approvals", art: "check_circle", badge: "reviews" } : { href: "/leave", label: "Leave", art: "flight_takeoff" },
  ];
}

/** Pages that are a step of another page: the first match wins. */
const PART_OF: [string, string][] = [
  ["/punch", "/attendance/today"],
  ["/attendance/outdoor/new", "/attendance/today"],
  ["/attendance/outdoor", "/approvals"],
  ["/attendance/fixes", "/approvals"],
  ["/corrections", "/attendance"],
  ["/requests", "/leave"],
  ["/work", "/tasks"],
  ["/policies", "/documents"],
  ["/payslips", "/salary"],
  ["/payroll", "/payroll/uploads"],
  ["/people", "/employees"],
  ["/admin", "/action"],
  ["/reports", "/action"],
  ["/announcements", "/action"],
  ["/workspace", "/action"],
];
const under = (path: string, href: string) => path === href || path.startsWith(href + "/");

/** The link a path belongs to: the longest one that is the path or a parent of it. */
export function activeHref(path: string, links: readonly NavLink[]): string | null {
  const parent = PART_OF.find(([p]) => under(path, p))?.[1];
  if (parent) return links.some((l) => l.href === parent) ? parent : null;
  let best: string | null = null;
  for (const { href } of links) if (under(path, href) && (best === null || href.length > best.length)) best = href;
  return best;
}

/** The name shown at the top of the page for where the person is. */
export function placeName(path: string, links: readonly NavLink[]): string | null {
  if (under(path, "/profile")) return "My profile";
  if (under(path, "/settings")) return "Settings";
  if (under(path, "/notifications")) return "Notifications";
  const on = activeHref(path, links);
  return links.find((l) => l.href === on)?.label ?? null;
}
