// The one menu of the app (the Actions tab). It used to be split between an
// "Action" list and an "Explore" grid that linked to the same screens; now
// every screen lives here once, grouped by who it is for (User / HR / Admin)
// and then by plain-language sections. Pure data so role visibility is
// unit-tested.

import type { Caps } from "./roles";

export interface ActionItem {
  label: string;
  subtitle: string;
  href: string;
  art: string;
  /** Tailwind bg class of the icon tile. */
  tile: string;
  /** Heading the row is listed under. */
  section: string;
}

export interface MenuSection {
  title: string;
  items: ActionItem[];
}

const lav = "bg-attendance-card";
const cyan = "bg-leave-card";
const peach = "bg-salary-card";
const teal = "bg-approvals-card";
const pink = "bg-people-card";
const docs = "bg-documents-card";

export type Scope = "user" | "hr" | "admin";

export interface MenuScope {
  scope: Scope;
  label: string;
  art: string;
  items: ActionItem[];
  sections: MenuSection[];
}

export const SCOPES: readonly Scope[] = ["user", "hr", "admin"];

export function isScope(v: unknown): v is Scope {
  return typeof v === "string" && (SCOPES as readonly string[]).includes(v);
}

/** Rows in the order given, grouped under their section headings. */
export function sectionsOf(items: ActionItem[]): MenuSection[] {
  const out: MenuSection[] = [];
  for (const it of items) {
    const last = out.find((s) => s.title === it.section);
    if (last) last.items.push(it);
    else out.push({ title: it.section, items: [it] });
  }
  return out;
}

export function actionScopes(c: Caps): MenuScope[] {
  const user: ActionItem[] = [];
  const u = (section: string, label: string, subtitle: string, href: string, art: string, tile: string) => user.push({ section, label, subtitle, href, art, tile });
  u("Attendance", "Punch in / out", "In the office or outside, see today and fix a time", "/attendance/today", "tile_fix_punch", lav);
  u("Attendance", "My attendance", "Your days, hours and late marks", "/attendance", "tile_my_attendance", lav);
  u("Attendance", "Work from home", "Ask HR to work from home on some days", "/requests/new/wfh", "home", lav);
  u("Attendance", "Excuse a late arrival", "Late for a reason? Ask HR not to count it", "/requests/new/late", "schedule", lav);
  u("Attendance", "Request comp-off", "Worked on a holiday or day off? Get the day back", "/requests/new/comp-off", "event_available", lav);
  u("Leave & holidays", "Apply for leave", "Casual, paid or unpaid leave", "/leave/apply", "tile_apply_leave", cyan);
  u("Leave & holidays", "Leave balance & history", "What you have used and have left", "/leave", "tile_leave_balance", cyan);
  u("Leave & holidays", "Holiday calendar", "Office holidays and Saturdays off this year", "/holidays", "holiday_calendar", cyan);
  u("Salary", "My salary", "Monthly salary, bank and total received", "/salary", "tile_my_salary", peach);
  u("Salary", "Payslips", "Download your monthly payslips", "/payslips", "tile_payslips", peach);
  u("Requests & work", "My requests", "Track everything you sent", "/requests", "tile_my_requests", teal);
  u("Requests & work", "My tasks", "Work given to you, and your own to-dos", "/tasks", "task_alt", teal);
  u("Requests & work", "Daily work report", "Write what you did today, with details", "/work", "edit_note", teal);
  u("Me & company", "My profile", "Your personal, job and bank details", "/profile", "person", pink);
  u("Me & company", "My workmates", "Find a colleague and their contact", "/people", "groups", pink);
  u("Me & company", "Documents", "Your letters and files from HR", "/documents", "description", docs);
  u("Me & company", "Company policies", "Rules everyone works by", "/policies", "policy", docs);
  u("Me & company", "Settings", "Password, two-step sign-in and alerts", "/settings", "settings", docs);

  const hr: ActionItem[] = [];
  const h = (section: string, label: string, subtitle: string, href: string, art: string, tile: string) => hr.push({ section, label, subtitle, href, art, tile });
  if (c.canReview) h("Approvals", "Review requests", "Leave, fixes, WFH and late excuses", "/approvals", "tile_review_requests", teal);
  if (c.isHrOrAdmin) {
    h("Approvals", "Outdoor punch-ins", "Approve or reject punch-ins from outside", "/attendance/outdoor", "location", lav);
    h("Approvals", "Punch fix requests", "Approve or reject asked time fixes", "/attendance/fixes", "fact_check", lav);
  }
  if (c.hasWorkspace) h("Team today", "Workspace", "Team status, approvals and hours", "/workspace", "grid_view", lav);
  if (c.hasWorkspace) h("Team today", "Who's in", "Live punches from the machines", "/devices/live", "person_search", lav);
  if (c.canTeamReports) h("Team today", "Team hours", "Who is in and hours worked", "/reports/hours", "tile_team_hours", lav);
  if (c.isHrOrAdmin) {
    h("Team today", "Team work reports", "What everyone did, day by day", "/work?tab=team", "fact_check", teal);
    h("Team today", "Give a task", "Assign work with a due date", "/tasks/new", "assignment", teal);
    h("Team today", "Outside work", "Send people out: client, site, event", "/admin/outside-work", "alt_route", lav);
    h("Team today", "Working from home", "Approved work from home days", "/admin/outside-work?kind=wfh", "home", lav);
  }
  if (c.canAnnounce) h("Team today", "Announcement", "Tell everyone something", "/announcements/new", "campaign", teal);
  if (c.canViewEmployees) h("People", "Employees", "Directory and employee records", "/employees", "groups", pink);
  if (c.canProvision || c.canManagePayroll) h("People", "Import from Excel", "Add or update many employees at once", "/employees/import", "upload_file", pink);
  if (c.canManageAccess) h("People", "Roles", "Who is Employee, HR or Admin", "/admin/roles", "admin_panel_settings", pink);
  if (c.canMasterData) {
    h("People", "Departments", "Create and manage departments", "/admin/teams?section=departments", "location_city", pink);
    h("People", "Teams", "Teams, members and managers", "/admin/teams", "groups", pink);
  }
  if (c.canDraftPolicy) h("Leave, holidays & shifts", "Holidays & Saturdays off", "Add holidays and choose which Saturdays are off", "/admin/leave-policies?tab=holidays", "holiday_calendar", cyan);
  if (c.canDraftPolicy) h("Leave, holidays & shifts", "Leave rules & balances", "Leave policies and employee balances", "/admin/leave-policies", "beach", cyan);
  if (c.canMasterData || c.canDraftPolicy) h("Leave, holidays & shifts", "Shifts", "Working hours and weekly offs", "/admin/shifts", "schedule", lav);
  if (c.canDraftPolicy) h("Leave, holidays & shifts", "Company policies", "Publish and manage company policies", "/policies", "policy", docs);
  if (c.canManagePayroll) h("Payroll & machines", "Payroll uploads", "Publish payslips and paid amounts", "/payroll/uploads", "tile_payslips", peach);
  if (c.canManageDevices) h("Payroll & machines", "Attendance machines", "eSSL devices, live punches and PINs", "/devices", "fingerprint", lav);
  if (c.canAudit && !c.isAdmin) h("Payroll & machines", "Audit history", "Who changed what, and when", "/admin/audit", "history", lav);

  const admin: ActionItem[] = [];
  const a = (section: string, label: string, subtitle: string, href: string, art: string, tile: string) => admin.push({ section, label, subtitle, href, art, tile });
  if (c.isAdmin) {
    a("Company setup", "Organization", "Name, time zone and support contact", "/admin/organization", "location_city", lav);
    a("Company setup", "Offices", "Locations, radius and office network", "/admin/offices", "location", lav);
    a("Company setup", "Leave types", "Add or activate paid, medical and unpaid leave", "/admin/leave-policies?tab=types", "beach", cyan);
    a("Records & health", "Audit history", "Who changed what, and when", "/admin/audit", "history", lav);
    a("Records & health", "Annual archive", "Close a year and keep its records", "/admin/archive", "inventory_2", lav);
    a("Records & health", "Google Sheet", "Send attendance to a Google Sheet", "/admin/google-sheet", "table_chart", lav);
    a("Records & health", "Background jobs", "Health of scheduled maintenance", "/admin/jobs", "build_circle", lav);
  }

  const scope = (s: Scope, label: string, art: string, items: ActionItem[]): MenuScope => ({ scope: s, label, art, items, sections: sectionsOf(items) });
  const scopes: MenuScope[] = [scope("user", "User", "person", user)];
  if (hr.length) scopes.push(scope("hr", "HR", "groups", hr));
  if (admin.length) scopes.push(scope("admin", "Admin", "admin_panel_settings", admin));
  return scopes;
}

/** Art names that live in /public/illustrations (big, multi-colour). */
export function isBigArt(name: string): boolean {
  return name.startsWith("tile_") || name === "holiday_calendar";
}
