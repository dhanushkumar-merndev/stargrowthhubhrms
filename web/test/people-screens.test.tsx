import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BankSheet, PhotoSheet } from "@/components/screens/hr-edit";
import { ProfileScreen } from "@/components/screens/people";
import { Documents, MySalary, PayslipHistory, PayrollUploads, newestFirst } from "@/components/screens/payroll";
import { SessionProvider } from "@/lib/session";
import { ctx, fail, mockFetch, ok } from "./helpers";

function wrap(ui: React.ReactNode) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <SessionProvider>{ui}</SessionProvider>
    </SWRConfig>,
  );
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const NOW = new Date("2026-11-14T06:00:00Z");
const pdf = (name = "a.pdf") => new File(["%PDF-1.4"], name, { type: "application/pdf" });
const session = (role: "employee" | "hr" | "admin" = "employee") => ({ "/rpc/get_session_context": () => ok(ctx(role)) });

const priv = { personal_email: null, personal_phone: "98765 43210", address: null, emergency_contact_name: null, emergency_contact_phone: null, date_of_birth: null, version: 4 };
const profile = (over: Record<string, unknown> = {}) => ({
  id: "e1", code: "EMP001", name: "Asha Rao", designation: "Engineer", position_label: "member", role: "employee", roles: [], status: "active",
  join_date: "2026-10-01", end_date: null, business_email: "asha@acme.test", business_phone: null, avatar_file_version_id: null,
  department: null, team: { id: "t1", name: "Management" }, office: { id: "o1", name: "Bengaluru HQ" }, manager: null,
  shift: { id: "s1", name: "General", start_local: "10:00:00", end_local: "19:00:00", weekly_mask: 31 },
  private: priv, profile_request: null, version: 3, ...over,
});

describe("My profile", () => {
  it("shows work details with the shift days", async () => {
    mockFetch({ ...session(), "/rpc/get_my_profile": () => ok(profile()) });
    wrap(<ProfileScreen />);
    expect(await screen.findByText("Bengaluru HQ")).toBeInTheDocument();
    expect(screen.getByText("Mon–Fri · Sat follows company policy")).toBeInTheDocument();
    expect(screen.getByText("General · 10:00–19:00")).toBeInTheDocument();
    expect(screen.getByText("Visible only to you, HR and Admin.")).toBeInTheDocument();
    expect(screen.getByText("Something wrong? Tell HR or Admin; they change these details.")).toBeInTheDocument();
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Back"]); // nothing to edit, not even the photo
    expect(screen.queryByRole("link", { name: /Edit/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/settings");
    expect(screen.getByText("98765 43210")).toBeInTheDocument();
  });
});

describe("Payslips (inside My salary)", () => {
  it("sorts months newest first and shows them under the salary overview", async () => {
    expect(newestFirst([{ salary_month: "2026-09-01" }, { salary_month: "2026-12-01" }, { salary_month: "2026-10-01" }, { salary_month: "2026-11-01" }]).map((s) => s.salary_month)).toEqual(["2026-12-01", "2026-11-01", "2026-10-01", "2026-09-01"]);
    mockFetch({
      ...session(),
      "/rpc/get_my_salary": () => ok(salary()),
      "/rpc/list_my_payslips": () =>
        ok({
          slots: [
            { salary_month: "2026-09-01", status: "available", file_version_id: "a", published_at: "2026-10-01T05:00:00Z", replaced: false, revision_no: 1 },
            { salary_month: "2026-11-01", status: "available", file_version_id: "b", published_at: "2026-12-01T05:00:00Z", replaced: false, revision_no: 1 },
            { salary_month: "2026-10-01", status: "available", file_version_id: "c", published_at: "2026-11-01T05:00:00Z", replaced: false, revision_no: 1 },
          ],
        }),
    });
    wrap(<MySalary />);
    const list = await screen.findByRole("list");
    const rows = within(list).getAllByRole("button");
    ["November 2026", "October 2026", "September 2026"].forEach((m, i) => expect(rows[i]).toHaveTextContent(m));
    expect(screen.queryByRole("link", { name: "View payslips" })).not.toBeInTheDocument();
  });

  it("only published months open, through the audited file path", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({
      ...session(),
      "/rpc/list_my_payslips": () =>
        ok({
          slots: [
            { salary_month: "2026-10-01", status: "available", file_version_id: "fv1", published_at: "2026-11-01T05:00:00Z", replaced: true, revision_no: 2 },
            { salary_month: "2026-09-01", status: "missing", file_version_id: null, published_at: null, replaced: false, revision_no: null },
            { salary_month: "2026-08-01", status: "archived", file_version_id: null, published_at: null, replaced: false, revision_no: null },
          ],
        }),
      "/files/fv1": () => [200, "%PDF"],
    });
    wrap(<PayslipHistory />);
    const oct = await screen.findByRole("button", { name: /October 2026/ });
    expect(screen.getByRole("button", { name: /September 2026/ })).toBeDisabled();
    expect(screen.getByText(/Archived — ask HR/)).toBeInTheDocument();
    expect(oct).toHaveTextContent("updated");
    await user.click(oct);
    expect(await screen.findByTitle("Payslip · October 2026")).not.toHaveAttribute("sandbox");
    expect(calls.find((c) => c.path === "/files/fv1")!.query.get("purpose")).toBe("view");
  });

  it("an empty history shows the empty state", async () => {
    mockFetch({ ...session(), "/rpc/list_my_payslips": () => ok({ slots: [] }) });
    wrap(<PayslipHistory />);
    expect(await screen.findByText("No payslips yet")).toBeInTheDocument();
  });
});

const salary = (over: Record<string, unknown> = {}) => ({
  profile: { monthly_salary: 45000, currency: "INR", effective_from: "2026-10-01", bank_name: "HDFC", account_holder: "Asha Rao", account_last4: "1234", ifsc: "HDFC0001234", bank_status: "approved", bank_approved_at: null, updated_at: null, version: 2 },
  bank_request: null, lifetime_paid: 90000, paid_months: 2, recent: [], ...over,
});

describe("Payroll uploads", () => {
  const emp = { id: "e2", code: "EMP002", name: "Ravi K", designation: null, position_label: "member", role: "employee", roles: [], status: "active", join_date: null, end_date: null, setup_pending: false, version: 1, business_email: null, business_phone: null, avatar_file_version_id: null, department: null, team: null };
  const slip = (current: string | null) => ({ payslip_id: "ps1", salary_month: "2026-10-01", version: 5, employee: { id: "e2", code: "EMP002", name: "Ravi K" }, published_at: null, current_file_version_id: current, versions: [] });

  async function pickAndUpload(user: ReturnType<typeof userEvent.setup>) {
    const pick = await screen.findByLabelText("Employee");
    await screen.findByRole("option", { name: /Ravi K/ });
    await user.selectOptions(pick, "e2");
    const month = screen.getByLabelText("Salary month");
    await user.clear(month);
    await user.type(month, "2026-10");
    await user.upload(screen.getByLabelText("Payslip"), pdf());
    await user.click(screen.getByRole("button", { name: "Upload and check" }));
  }

  it("uploads, previews and publishes with the payslip version and the amount", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({
      ...session("hr"),
      "/rpc/list_employees": () => ok({ rows: [emp], total: 1, limit: 8, offset: 0 }),
      "/rpc/list_payslip_uploads": (b) => ok({ rows: (b as { p_employee_id: string | null }).p_employee_id ? [slip(null)] : [], total: 0, limit: 20, offset: 0 }),
      "/files": () => ok({ file_version_id: "fv9" }),
      "/rpc/publish_payslip": () => ok({}),
      "/rpc/set_payslip_amount": () => ok({}),
    });
    wrap(<PayrollUploads now={NOW} />);
    await pickAndUpload(user);
    expect(await screen.findByRole("button", { name: "Publish" })).toBeInTheDocument();
    const up = calls.find((c) => c.path === "/files")!;
    expect(up.query.get("class")).toBe("payslip");
    expect(up.query.get("salary_month")).toBe("2026-10-01");
    expect(up.query.get("owner_employee_id")).toBe("e2");
    await user.type(screen.getByLabelText("Amount paid (optional)"), "45,000.5x");
    expect(screen.getByText(/Enter an amount like/)).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Amount paid (optional)"));
    await user.type(screen.getByLabelText("Amount paid (optional)"), "45,000.50");
    await user.click(screen.getByRole("button", { name: "Publish" }));
    expect(await screen.findByText(/October 2026 payslip published for Ravi K with the amount paid/)).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/publish_payslip")!.body).toEqual({ p_file_version_id: "fv9", p_reason: null, p_expected_version: 5 });
    expect(calls.find((c) => c.path === "/rpc/set_payslip_amount")!.body).toMatchObject({ p_employee_id: "e2", p_net_amount: 45000.5 });
  });

  it("replacing a published payslip needs a reason", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({
      ...session("hr"),
      "/rpc/list_employees": () => ok({ rows: [emp], total: 1, limit: 8, offset: 0 }),
      "/rpc/list_payslip_uploads": (b) => ok({ rows: (b as { p_employee_id: string | null }).p_employee_id ? [slip("old")] : [], total: 0, limit: 20, offset: 0 }),
      "/files": () => ok({ file_version_id: "fv9" }),
      "/rpc/publish_payslip": () => ok({}),
    });
    wrap(<PayrollUploads now={NOW} />);
    await pickAndUpload(user);
    await user.click(await screen.findByRole("button", { name: "Publish replacement" }));
    expect(screen.getByText("Give a reason for replacing the published payslip.")).toBeInTheDocument();
    expect(calls.some((c) => c.path === "/rpc/publish_payslip")).toBe(false);
    await user.type(screen.getByLabelText("Reason for replacing the published payslip"), "Wrong bonus");
    await user.click(screen.getByRole("button", { name: "Publish replacement" }));
    await waitFor(() => expect(calls.find((c) => c.path === "/rpc/publish_payslip")?.body).toMatchObject({ p_reason: "Wrong bonus" }));
  });

  it("fills the amount from the days worked", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({
      ...session("hr"),
      "/rpc/list_employees": () => ok({ rows: [emp], total: 1, limit: 8, offset: 0 }),
      "/rpc/list_payslip_uploads": (b) => ok({ rows: (b as { p_employee_id: string | null }).p_employee_id ? [slip(null)] : [], total: 0, limit: 20, offset: 0 }),
      "/files": () => ok({ file_version_id: "fv9" }),
      "/rpc/get_month_summary": () => ok({ month: "2026-10-01", monthly_salary: 31000, earned_so_far: 28000 }),
    });
    wrap(<PayrollUploads now={NOW} />);
    await pickAndUpload(user);
    await user.click(await screen.findByRole("button", { name: "Use this amount" }));
    expect(screen.getByLabelText("Amount paid (optional)")).toHaveValue("28000");
    expect(calls.find((c) => c.path === "/rpc/get_month_summary")!.body).toEqual({ p_employee_id: "e2", p_month: "2026-10-01" });
  });

  it("a failed upload can be deleted too, a deleted or archived one cannot", async () => {
    const version = (state: string) => ({ id: state, version_no: 1, state, size_bytes: null, filename: "p.pdf", created_at: "2026-11-01T00:00:00Z", published_at: null, validation_error: null, replace_reason: null });
    const row = (state: string, name: string) => ({ ...slip(null), payslip_id: state, employee: { id: state, code: state, name }, versions: [version(state)] });
    const rows = [row("rejected", "Failed One"), row("requested", "Stuck One"), row("archived", "Old One")];
    mockFetch({
      ...session("hr"),
      "/rpc/list_employees": () => ok({ rows: [emp], total: 1, limit: 8, offset: 0 }),
      "/rpc/list_payslip_uploads": () => ok({ rows, total: rows.length, limit: 20, offset: 0 }),
    });
    wrap(<PayrollUploads now={NOW} />);
    expect(await screen.findByRole("button", { name: "Delete Failed One, October 2026" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete Stuck One, October 2026" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete Old One, October 2026" })).not.toBeInTheDocument();
  });

  it("a payslip can be corrected and deleted", async () => {
    const user = userEvent.setup();
    let rows = [{ ...slip("fv1"), published_at: "2026-11-01T00:00:00Z", net_amount: 25000 }];
    const calls = mockFetch({
      ...session("hr"),
      "/rpc/list_employees": () => ok({ rows: [emp], total: 1, limit: 8, offset: 0 }),
      "/rpc/list_payslip_uploads": () => ok({ rows, total: rows.length, limit: 20, offset: 0 }),
      "/rpc/set_payslip_amount": () => ok({}),
      "/rpc/remove_payslip": () => ((rows = []), ok({})),
    });
    wrap(<PayrollUploads now={NOW} />);
    await user.click(await screen.findByRole("button", { name: "Edit Ravi K, October 2026" }));
    let dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByText("Nothing changed.")).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText("Amount paid"));
    await user.type(within(dialog).getByLabelText("Amount paid"), "26,500");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Payslip updated.")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/set_payslip_amount")!.body).toEqual({ p_employee_id: "e2", p_salary_month: "2026-10-01", p_net_amount: 26500 });
    expect(calls.some((c) => c.path === "/files")).toBe(false);

    await user.click(screen.getByRole("button", { name: "Delete Ravi K, October 2026" }));
    dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(within(dialog).getByText("Say why it is deleted.")).toBeInTheDocument();
    expect(calls.some((c) => c.path === "/rpc/remove_payslip")).toBe(false);
    await user.type(within(dialog).getByLabelText("Reason"), "Wrong month");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Payslip deleted.")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/remove_payslip")!.body).toEqual({ p_payslip_id: "ps1", p_reason: "Wrong month", p_expected_version: 5 });
    expect(await screen.findByText("No payslips uploaded yet")).toBeInTheDocument();
  });

  it("a server-side rejection (bad PDF) is shown and nothing is published", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({
      ...session("hr"),
      "/rpc/list_employees": () => ok({ rows: [emp], total: 1, limit: 8, offset: 0 }),
      "/rpc/list_payslip_uploads": () => ok({ rows: [], total: 0, limit: 20, offset: 0 }),
      "/files": () => fail(422, "INVALID_FILE_TYPE", "Encrypted PDFs are not accepted."),
    });
    wrap(<PayrollUploads now={NOW} />);
    await pickAndUpload(user);
    expect(await screen.findByText("Encrypted PDFs are not accepted.")).toBeInTheDocument();
    expect(calls.some((c) => c.path === "/rpc/publish_payslip")).toBe(false);
  });
});

describe("Changing a photo and a bank account (HR and Admin)", () => {
  it("photo: refuses a PDF, then uploads the picture for that person", async () => {
    const user = userEvent.setup({ applyAccept: false });
    const saved = vi.fn();
    const calls = mockFetch({ ...session("hr"), "/files": () => ok({ file_version_id: "av1" }), "/rpc/publish_document": () => ok({}) });
    wrap(<PhotoSheet employeeId="e1" onClose={() => {}} onSaved={saved} />);
    const dialog = within(screen.getByRole("dialog", { name: "Profile photo" }));
    await user.upload(dialog.getByLabelText("Photo"), pdf());
    expect(dialog.getByText("Use a JPG, PNG or WebP image.")).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Save photo" })).toBeDisabled();
    await user.upload(dialog.getByLabelText("Photo"), new File(["png"], "me.png", { type: "image/png" }));
    expect(dialog.getByAltText("New photo preview")).toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Save photo" }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    const up = calls.find((c) => c.path === "/files")!;
    expect(up.query.get("class")).toBe("avatar");
    expect(up.query.get("owner_employee_id")).toBe("e1");
    expect(calls.find((c) => c.path === "/rpc/publish_document")!.body).toEqual({ p_file_version_id: "av1" });
  });

  it("bank: both numbers must match, then clean values are sent", async () => {
    const user = userEvent.setup();
    const saved = vi.fn();
    const calls = mockFetch({ ...session("hr"), "/rpc/set_employee_bank": () => ok({}) });
    wrap(<BankSheet employeeId="e1" s={salary() as never} onClose={() => {}} onSaved={saved} />);
    const bank = screen.getByLabelText("Bank name");
    await user.clear(bank);
    await user.type(bank, "ICICI");
    const holder = screen.getByLabelText("Name on the account");
    await user.clear(holder);
    await user.type(holder, "Asha Rao");
    await user.type(screen.getByLabelText("Account number"), "1234 5678 9012");
    await user.type(screen.getByLabelText("Account number again"), "123456789099");
    const ifsc = screen.getByLabelText("IFSC");
    await user.clear(ifsc);
    await user.type(ifsc, "icic0001234");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByText("The account numbers do not match.")).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Account number again"));
    await user.type(screen.getByLabelText("Account number again"), "123456789012");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    expect(calls.find((c) => c.path === "/rpc/set_employee_bank")!.body).toEqual({ p_employee_id: "e1", p_bank_name: "ICICI", p_account_holder: "Asha Rao", p_account_number: "123456789012", p_ifsc: "ICIC0001234" });
  });
});

describe("Documents", () => {
  it("an employee can only read theirs", async () => {
    mockFetch({ ...session(), "/rpc/list_my_documents": () => ok({ ...docs({ can_upload: false }) }) });
    wrap(<Documents now={NOW} />);
    expect(await screen.findByText("Aadhaar")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(Add|Rename|Remove)$/ })).not.toBeInTheDocument();
  });

  const docs = (over: Record<string, unknown> = {}) => ({
    can_publish_policy: false, can_upload: true, count: 1, limit: 10, title_max: 50,
    company: [{ record_id: "c1", title: "Leave policy", file_version_id: "cv1", document_date: "2026-01-01", size_bytes: 2048 }],
    mine: [{ record_id: "m1", title: "Aadhaar", class: "employee_document", state: "published", file_version_id: "mv1", size_bytes: 1000, document_date: null, created_at: "", published_at: null }],
    ...over,
  });

  it("uploads a document dated today and publishes it", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({ ...session(), "/rpc/list_my_documents": () => ok(docs()), "/files": () => ok({ file_version_id: "nv1" }), "/rpc/publish_document": () => ok({}) });
    wrap(<Documents now={NOW} />);
    expect(await screen.findByText("Leave policy")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add policy" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add" }));
    const dialog = screen.getByRole("dialog", { name: "Add document" });
    await user.click(within(dialog).getByRole("button", { name: "Upload" }));
    expect(within(dialog).getByText("Give the document a name.")).toBeInTheDocument();
    expect(within(dialog).getByText("Choose a PDF or a photo.")).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Name"), "PAN card");
    await user.upload(within(dialog).getByLabelText("File"), pdf());
    await user.click(within(dialog).getByRole("button", { name: "Upload" }));
    expect(await screen.findByText("Document uploaded.")).toBeInTheDocument();
    const up = calls.find((c) => c.path === "/files")!;
    expect(up.query.get("class")).toBe("employee_document");
    expect(up.query.get("document_date")).toBe("2026-11-14");
    expect(up.query.get("title")).toBe("PAN card");
  });

  it("the limit disables adding; rename and remove go through their RPCs", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({ ...session(), "/rpc/list_my_documents": () => ok(docs({ count: 10 })), "/rpc/rename_employee_document": () => ok({}), "/rpc/remove_employee_document": () => ok({}) });
    wrap(<Documents now={NOW} />);
    expect(await screen.findByRole("button", { name: "Add" })).toBeDisabled();
    expect(screen.getByText(/remove one to add another/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Rename" }));
    const name = within(screen.getByRole("dialog")).getByLabelText("Name");
    await user.clear(name);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }));
    expect(within(screen.getByRole("dialog")).getByText("Give the document a name.")).toBeInTheDocument();
    await user.type(name, "Aadhaar card");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Renamed.")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/rename_employee_document")!.body).toEqual({ p_record_id: "m1", p_title: "Aadhaar card" });
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("Removed.")).toBeInTheDocument();
  });

  it("HR with policy rights can add a dated company policy; the policies page hides personal files", async () => {
    const user = userEvent.setup();
    mockFetch({ ...session("hr"), "/rpc/list_my_documents": () => ok(docs({ can_publish_policy: true })) });
    wrap(<Documents now={NOW} policiesOnly />);
    await user.click(await screen.findByRole("button", { name: "Add policy" }));
    expect(within(screen.getByRole("dialog", { name: "Add company policy" })).getByLabelText("Document date")).toHaveAttribute("max", "2026-11-14");
    expect(screen.queryByText("My documents")).not.toBeInTheDocument();
  });

  it("opening a file that was archived shows the server message", async () => {
    const user = userEvent.setup();
    mockFetch({ ...session(), "/rpc/list_my_documents": () => ok(docs()), "/files/cv1": () => fail(410, "ARCHIVED", "Archived locally — contact HR.") });
    wrap(<Documents now={NOW} />);
    await user.click((await screen.findAllByRole("button", { name: "Open" }))[0]);
    expect(await screen.findByText("Archived locally — contact HR.")).toBeInTheDocument();
  });
});

