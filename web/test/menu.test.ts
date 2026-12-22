import { describe, expect, it } from "vitest";
import { commandItems } from "@/lib/command";
import { moreTools } from "@/lib/menu";
import { navFor } from "@/lib/nav";
import { caps, roleLabel } from "@/lib/roles";
import { ctx } from "./helpers";

type Role = "employee" | "hr" | "admin";
const ROLES = ["employee", "hr", "admin"] as const;
const tools = (role: Role) => moreTools(caps(ctx(role))).flatMap((s) => s.items);
const labels = (role: Role) => tools(role).map((i) => i.label);
const side = (role: Role) => {
  const { workspace, admin } = navFor(caps(ctx(role)));
  return [...workspace, ...admin];
};

describe("three-role RBAC in the menus", () => {
  it("employees get the eight everyday pages and no tools", () => {
    expect(side("employee").map((l) => l.label)).toEqual(["Home", "Punch in / out", "My attendance", "Leave & requests", "Calendar", "Payslips", "My work", "Documents"]);
    expect(tools("employee")).toEqual([]);
  });
  it("no page is offered twice: not in the sidebar, not in More tools", () => {
    for (const r of ROLES) {
      const all = [...side(r).map((l) => l.href), ...tools(r).map((t) => t.href)];
      expect(new Set(all).size).toBe(all.length);
      expect(all.every((h) => h.startsWith("/") && !h.startsWith("//"))).toBe(true);
      const names = [...side(r).map((l) => l.label), ...labels(r)];
      expect(new Set(names).size).toBe(names.length);
    }
  });
  it("HR gets approvals, people, payroll and machines, but not Admin-only setup", () => {
    expect(side("hr").map((l) => l.label)).toEqual(expect.arrayContaining(["Approvals", "People", "Payroll", "Machines", "More tools"]));
    for (const x of ["Import from Excel", "Teams", "Shifts", "Roles", "Holidays", "Who's in", "Work reports", "Give a task"]) expect(labels("hr")).toContain(x);
    for (const x of ["Organization", "Offices", "Annual archive", "Google Sheet", "Leave types", "Activity log"]) expect(labels("hr")).not.toContain(x);
  });
  it("Admin sees everything", () => {
    for (const x of ["Organization", "Offices", "Annual archive", "Google Sheet", "Activity log", "Roles", "Leave types"]) expect(labels("admin")).toContain(x);
    expect(tools("admin").find((t) => t.label === "Leave types")?.href).toBe("/admin/leave-policies?tab=types");
  });
  it("HR with the scoped audit permission sees the activity log", () => {
    const c = caps(ctx("hr", { permissions: ["audit.scoped"] }));
    expect(c.canAudit).toBe(true);
    expect(moreTools(c).flatMap((s) => s.items.map((i) => i.label))).toContain("Activity log");
  });
  it("Manager is only a label: it grants nothing", () => {
    const c = caps(ctx("employee", { employee: { ...ctx("employee").employee, position_label: "manager" } }));
    expect(c.isManagerLabel).toBe(true);
    expect(c.canReview || c.canViewEmployees || c.hasWorkspace).toBe(false);
  });
  it("an unknown or missing session is treated as Employee", () => {
    expect(caps(null).isHrOrAdmin).toBe(false);
    expect(caps(ctx("superuser" as "admin")).isAdmin).toBe(false);
    expect(roleLabel("weird")).toBe("Employee");
  });
  it("Ctrl-K search covers the same screens and the personal pages behind them", () => {
    for (const r of ROLES) {
      const found = commandItems(caps(ctx(r))).map((i) => i.href);
      for (const x of [...side(r), ...tools(r)]) expect(found).toContain(x.href);
      for (const x of ["/profile", "/settings", "/work", "/leave?ask=permission"]) expect(found).toContain(x);
      expect(new Set(found).size).toBe(found.length);
    }
  });
});
