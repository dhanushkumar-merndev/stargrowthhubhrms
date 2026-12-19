import { describe, expect, it } from "vitest";
import { commandItems } from "@/lib/command";
import { actionScopes, sectionsOf } from "@/lib/menu";
import { caps, roleLabel } from "@/lib/roles";
import { ctx } from "./helpers";

type Role = "employee" | "hr" | "admin";
const scopes = (role: Role) => actionScopes(caps(ctx(role)));
const labels = (role: Role) => scopes(role).flatMap((s) => s.items.map((i) => i.label));
const hrefs = (role: Role) => scopes(role).flatMap((s) => s.items.map((i) => i.href));

describe("three-role RBAC in the one menu (Actions)", () => {
  it("employees see only their own group, with every self-service screen that Explore used to hold", () => {
    expect(scopes("employee").map((s) => s.scope)).toEqual(["user"]);
    for (const x of ["/attendance/today", "/attendance", "/leave?tab=apply", "/leave", "/leave?tab=holidays", "/salary", "/requests", "/profile", "/documents", "/policies", "/settings"])
      expect(hrefs("employee")).toContain(x);
    expect(labels("employee")).not.toContain("Payroll uploads");
    expect(labels("employee")).not.toContain("Employees");
  });
  it("My Workmates is gone and salary and payslips are one entry", () => {
    for (const r of ["employee", "hr", "admin"] as const) {
      expect(hrefs(r)).not.toContain("/people");
      expect(hrefs(r)).not.toContain("/payslips");
    }
    expect(labels("employee")).toContain("My salary & payslips");
  });
  it("HR gets approvals, team, people and holidays, but not Admin-only setup", () => {
    expect(scopes("hr").map((s) => s.scope)).toEqual(["user", "hr"]);
    const l = labels("hr");
    for (const x of ["Request center", "Mark a half day", "Payroll uploads", "Employees", "Import from Excel", "Teams", "Shifts", "Roles", "Attendance machines", "Holidays & Saturdays off", "Workspace", "Who's in"]) expect(l).toContain(x);
    for (const x of ["Organization", "Offices", "Annual archive", "Google Sheet", "Leave types", "Audit history"]) expect(l).not.toContain(x);
  });
  it("Admin sees everything", () => {
    expect(scopes("admin").map((s) => s.scope)).toEqual(["user", "hr", "admin"]);
    const l = labels("admin");
    for (const x of ["Organization", "Offices", "Annual archive", "Google Sheet", "Audit history", "Roles", "Leave types"]) expect(l).toContain(x);
  });
  it("Admin can open leave type management directly", () => {
    expect(scopes("admin").find((s) => s.scope === "admin")?.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ label: "Leave types", href: "/admin/leave-policies?tab=types" })]),
    );
    expect(labels("employee")).not.toContain("Leave types");
    expect(labels("hr")).not.toContain("Leave types");
  });
  it("HR with the scoped audit permission sees audit history", () => {
    expect(caps(ctx("hr", { permissions: ["audit.scoped"] })).canAudit).toBe(true);
    expect(actionScopes(caps(ctx("hr", { permissions: ["audit.scoped"] }))).flatMap((s) => s.items.map((i) => i.label))).toContain("Audit history");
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
  it("menu links are unique per group and all internal", () => {
    for (const r of ["employee", "hr", "admin"] as const) {
      for (const s of scopes(r)) {
        const all = s.items.map((i) => i.href);
        expect(new Set(all).size).toBe(all.length);
        expect(all.every((h) => h.startsWith("/") && !h.startsWith("//"))).toBe(true);
      }
    }
  });
  it("every row sits under a section heading, sections keep the order they first appear", () => {
    const user = scopes("employee")[0];
    expect(user.sections.map((s) => s.title)).toEqual(["Attendance", "Leave & holidays", "Salary", "Requests & work", "Me & company"]);
    expect(user.sections.flatMap((s) => s.items)).toEqual(user.items);
    expect(sectionsOf([])).toEqual([]);
  });
  it("Ctrl-K search covers the same screens", () => {
    const items = commandItems(caps(ctx("hr")));
    expect(items.find((i) => i.href === "/approvals")?.group).toBe("HR: Approvals");
    expect(new Set(items.map((i) => i.href)).size).toBe(items.length);
  });
});
