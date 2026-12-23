import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { teamOpts } from "@/components/forms";
import { Companies } from "@/components/screens/admin-org";
import { type OrgStructure, planImport } from "@/lib/people";
import { SessionProvider } from "@/lib/session";
import { ctx, mockFetch, ok } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const structure = {
  departments: [
    { id: "old", name: "General", active: true, replaced: true, version: 1 },
    { id: "sg", name: "Star Groups", active: true, replaced: false, version: 1 },
    { id: "ti", name: "Star Tech India", active: true, replaced: false, version: 1 },
  ],
  teams: [
    { id: "fs", name: "Full stack", active: true, replaced: true, department_id: "old", member_count: 2, version: 1 },
    { id: "hr", name: "HR", active: true, replaced: false, department_id: "sg", member_count: 1, version: 1 },
    { id: "web", name: "Website Development", active: true, replaced: false, department_id: "ti", member_count: 0, version: 1 },
    { id: "hr2", name: "HR", active: true, replaced: false, department_id: "ti", member_count: 0, version: 1 },
    { id: "gone", name: "Gone", active: false, replaced: false, department_id: "ti", member_count: 0, version: 1 },
  ],
  offices: [{ id: "o1", name: "HQ", active: true }],
  shifts: [{ id: "s1", name: "Day", active: true }],
} as unknown as OrgStructure;
const person = (id: string, name: string, status = "active") => ({ id, code: id.toUpperCase(), name, designation: null, status });

describe("Companies", () => {
  it("lists companies with their teams, and moves the people of an old team together", async () => {
    const calls = mockFetch({
      "/rpc/get_session_context": () => ok(ctx("hr")),
      "/rpc/list_org_structure": () => ok(structure),
      "/rpc/list_employees": () => ok({ rows: [person("e1", "Asha Rao"), person("e2", "Ravi Kumar"), person("e3", "Left Long Ago", "inactive")], total: 3, limit: 100, offset: 0 }),
      "/rpc/move_people": () => ok({ moved: 2 }),
    });
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <SessionProvider>
          <Companies />
        </SessionProvider>
      </SWRConfig>,
    );
    expect(await screen.findByText("2 people still in old teams")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "General" })).not.toBeInTheDocument();
    const tech = screen.getByRole("region", { name: "Star Tech India" });
    expect(within(tech).queryByText("Website Development")).not.toBeInTheDocument();
    await userEvent.click(within(tech).getByRole("button", { name: /Star Tech India/ }));
    expect(within(tech).getByText("Website Development")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Full stack/ }));
    const sheet = screen.getByRole("dialog", { name: "Full stack" });
    await userEvent.click(await within(sheet).findByRole("checkbox", { name: "Everyone" }));
    expect(within(sheet).queryByText("Left Long Ago")).not.toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole("button", { name: "Move 2 people" }));
    expect(within(sheet).getByText("Choose the new team.")).toBeInTheDocument();
    await userEvent.selectOptions(within(sheet).getByLabelText("Move to"), "web");
    await userEvent.click(within(sheet).getByRole("button", { name: "Move 2 people" }));
    await waitFor(() => expect(calls.find((c) => c.path === "/rpc/move_people")?.body).toEqual({ p_employee_ids: ["e1", "e2"], p_team_id: "web" }));
    expect(await screen.findByText("2 people moved.")).toBeInTheDocument();
  });

  it("team pickers group teams by company, old ones last, switched-off ones not at all", () => {
    expect(teamOpts(structure).map((o) => [o.group, o.label])).toEqual([["Star Groups", "HR"], ["Star Tech India", "HR"], ["Star Tech India", "Website Development"], ["Old teams", "Full stack"]]);
    expect(teamOpts(structure, "gone").some((o) => o.value === "gone")).toBe(true);
  });

  it("the import tells two teams with one name apart by company", () => {
    const run = (company: string) =>
      planImport([["Employee ID", "Full name", "Join date", "Company", "Team"], ["EMP900", "New Person", "2026-12-01", company, "HR"]], { structure, existing: new Map(), canProvision: true, canManagePayroll: true, isAdmin: true, myEmployeeId: "x" } as unknown as Parameters<typeof planImport>[1]).rows[0];
    expect(run("Star Tech India").teamId).toBe("hr2");
    expect(run("").errors.join()).toMatch(/More than one company has a team "HR"/);
  });
});
