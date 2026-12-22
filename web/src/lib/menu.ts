// "More tools": the HR and Admin screens that are opened now and then. Nothing
// here is repeated from the sidebar. Pure data so role visibility is
// unit-tested; the server checks access again.

import type { Caps } from "./roles";

export interface Tool {
  label: string;
  hint: string;
  href: string;
  art: string;
}

export interface ToolSection {
  title: string;
  items: Tool[];
}

export function moreTools(c: Caps): ToolSection[] {
  const out: ToolSection[] = [];
  const section = (title: string, rows: (Tool | false)[]) => {
    const items = rows.filter((r): r is Tool => r !== false);
    if (items.length) out.push({ title, items });
  };
  const tool = (show: boolean, label: string, hint: string, href: string, art: string): Tool | false => show && { label, hint, href, art };
  const { isAdmin, isHrOrAdmin } = c;

  section("Team today", [
    tool(c.hasWorkspace, "Who's in", "Live punches", "/devices/live", "person_search"),
    tool(c.canTeamReports, "Team hours", "Hours worked", "/reports/hours", "schedule"),
    tool(isHrOrAdmin, "Work reports", "What everyone did", "/work?tab=team", "fact_check"),
    tool(isHrOrAdmin, "Outside work", "Send people out", "/admin/outside-work", "alt_route"),
    tool(isHrOrAdmin, "Give a task", "With a due date", "/tasks/new", "assignment"),
    tool(c.canAnnounce, "Announcement", "Tell everyone", "/announcements/new", "campaign"),
  ]);
  section("People", [
    tool(c.canProvision || c.canManagePayroll, "Import from Excel", "Many people at once", "/employees/import", "upload_file"),
    tool(c.canMasterData, "Departments", "", "/admin/teams?section=departments", "location_city"),
    tool(c.canMasterData, "Teams", "Members and leaders", "/admin/teams", "groups"),
    tool(c.canManageAccess, "Roles", "Employee, HR or Admin", "/admin/roles", "admin_panel_settings"),
  ]);
  section("Leave & time", [
    tool(c.canDraftPolicy, "Holidays", "And Saturdays off", "/admin/leave-policies?tab=holidays", "beach"),
    tool(c.canDraftPolicy, "Leave rules", "And balances", "/admin/leave-policies", "policy"),
    tool(isAdmin, "Leave types", "Paid, medical, unpaid", "/admin/leave-policies?tab=types", "flight_takeoff"),
    tool(c.canMasterData || c.canDraftPolicy, "Shifts", "Working hours", "/admin/shifts", "schedule"),
  ]);
  section("Company", [
    tool(isAdmin, "Organization", "Name and contact", "/admin/organization", "location_city"),
    tool(isAdmin, "Offices", "Places and network", "/admin/offices", "location"),
    tool(c.canAudit, "Activity log", "Who changed what", "/admin/audit", "history"),
    tool(isAdmin, "Annual archive", "Close a year", "/admin/archive", "inventory_2"),
    tool(isAdmin, "Google Sheet", "Send attendance", "/admin/google-sheet", "table_chart"),
    tool(isAdmin, "Background jobs", "System health", "/admin/jobs", "build_circle"),
  ]);
  return out;
}
