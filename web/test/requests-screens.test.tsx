import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalDetail, Approvals } from "@/components/screens/approvals";
import { ExpenseForm } from "@/components/screens/request-forms";
import { MyRequestDetail, MyRequests } from "@/components/screens/requests";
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
  window.history.replaceState(null, "", "/"); // the tab and the group live in the address bar
});

const ID = "11111111-1111-4111-8111-111111111111";
const row = (i: number, over: Record<string, unknown> = {}) => ({
  id: `r${i}`, kind: "leave", state: "submitted", version: 2, employee: { id: "e2", code: "EMP002", name: "Ravi Kumar" }, target_employee: null,
  leave_type: { id: "cl", code: "CL", name: "Casual Leave" }, start_date: "2026-11-18", end_date: "2026-11-19", target_shift_date: null, units: 3,
  edited: false, current_revision: 1, change_category: null, request_mode: null, reviewer_assigned: true, first_opened_at: null,
  submitted_at: `2026-11-${String(30 - (i % 28)).padStart(2, "0")}T10:00:00Z`, created_at: `2026-11-${String(30 - (i % 28)).padStart(2, "0")}T10:00:00Z`, updated_at: "", ...over,
});
const detail = (over: Record<string, unknown> = {}) => ({
  ...row(0, { id: ID }),
  reviewer: { id: "a1", code: "ADMIN1", name: "Demo Admin" },
  events: [{ action: "submitted", actor: { id: "e2", code: "EMP002", name: "Ravi Kumar" }, created_at: "2026-11-14T10:37:00Z", from_state: "draft", to_state: "submitted", reason: null, revision_no: 1 }],
  revisions: [{ revision_no: 1, created_at: "", payload: { reason: "Family function", days: [{ day: "2026-11-18", slot: "PM", units: 1 }, { day: "2026-11-19", slot: "FULL", units: 2 }] } }],
  ...over,
});
const session = (role: "employee" | "hr" | "admin") => ({ "/rpc/get_session_context": () => ok(ctx(role)) });

describe("My requests", () => {
  it("lists, filters by kind and status, and shows the empty text per status", async () => {
    const calls = mockFetch({ ...session("employee"), "/rpc/list_my_requests": (b) => ok((b as { p_state: string | null }).p_state ? [] : [row(1), row(2, { kind: "wfh", leave_type: null, state: "approved", units: null })]) });
    wrap(<MyRequests />);
    expect(await screen.findByText("Casual Leave")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Work from home/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Casual Leave/ })).toHaveAttribute("href", "/requests/r1");
    await userEvent.click(screen.getByRole("tab", { name: "Work from home" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/rpc/list_my_requests" && (c.body as { p_kind: string }).p_kind === "wfh")).toBe(true));
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));
    await userEvent.click(screen.getByRole("button", { name: "Completed" }));
    expect(await screen.findByText("No completed requests")).toBeInTheDocument();
    expect(screen.getByText("Approved, not approved and cancelled requests appear here.")).toBeInTheDocument();
    expect(calls.some((c) => c.path === "/rpc/list_my_requests" && (c.body as { p_state: string; p_kind: string }).p_state === "completed" && (c.body as { p_kind: string }).p_kind === "wfh")).toBe(true);
    expect(screen.getByRole("button", { name: "Filters, 1 active" })).toBeInTheDocument();
  });

  it("pages with the keyset cursor and stops on a short page", async () => {
    const first = Array.from({ length: 25 }, (_, i) => row(i));
    const calls = mockFetch({
      ...session("employee"),
      "/rpc/list_my_requests": (b) => ok((b as { p_before_id?: string }).p_before_id ? [row(24), row(25), row(26)] : first),
    });
    wrap(<MyRequests />);
    await userEvent.click(await screen.findByRole("button", { name: "Load more" }));
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(27));
    const more = calls.find((c) => (c.body as { p_before_id?: string }).p_before_id)!;
    expect(more.body).toMatchObject({ p_before_id: "r24", p_before_created_at: first[24].created_at, p_limit: 25 });
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });

  it("a failed next page keeps the rows and offers the button again", async () => {
    mockFetch({
      ...session("employee"),
      "/rpc/list_my_requests": (b) => ((b as { p_before_id?: string }).p_before_id ? fail(500, "INTERNAL", "Page failed") : ok(Array.from({ length: 25 }, (_, i) => row(i)))),
    });
    wrap(<MyRequests />);
    await userEvent.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Page failed")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(25);
    expect(screen.getByRole("button", { name: "Load more" })).toBeEnabled();
  });

  it("an empty first page shows the empty state", async () => {
    mockFetch({ ...session("employee"), "/rpc/list_my_requests": () => ok([]) });
    wrap(<MyRequests />);
    expect(await screen.findByText("No requests yet")).toBeInTheDocument();
  });
});

describe("Request detail (owner)", () => {
  it("submitted: details, history, edit link and a plain withdraw with optional reason", async () => {
    const calls = mockFetch({ ...session("employee"), "/rpc/get_my_request": () => ok(detail()), "/rpc/withdraw_request": () => ok(detail({ state: "cancelled", version: 3 })) });
    wrap(<MyRequestDetail id={ID} />);
    expect(await screen.findByText("Family function")).toBeInTheDocument();
    expect(screen.getByText("1.5 days")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Days" })).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.queryByText(/Approver/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Demo Admin/)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Edit" })).toHaveAttribute("href", `/leave/apply?edit=${ID}`);
    await userEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByLabelText("Reason (optional)")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Withdraw" }));
    expect(await screen.findByText("Request withdrawn.")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/withdraw_request")!.body).toEqual({ p_request_id: ID, p_expected_version: 2, p_reason: null });
  });

  it("under review: asks to withdraw, no edit", async () => {
    mockFetch({ ...session("employee"), "/rpc/get_my_request": () => ok(detail({ state: "under_review" })) });
    wrap(<MyRequestDetail id={ID} />);
    await userEvent.click(await screen.findByRole("button", { name: "Request withdrawal" }));
    expect(screen.getByRole("dialog", { name: "Ask to withdraw?" })).toHaveTextContent(/must accept the withdrawal/);
    expect(screen.queryByRole("link", { name: "Edit" })).not.toBeInTheDocument();
  });

  it("returned: shows the approver's reason and Edit & resubmit", async () => {
    mockFetch({
      ...session("employee"),
      "/rpc/get_my_request": () =>
        ok(detail({ state: "returned", events: [{ action: "returned", actor: null, created_at: "2026-11-14T11:00:00Z", from_state: "under_review", to_state: "returned", reason: "Pick one day", revision_no: 1 }] })),
    });
    wrap(<MyRequestDetail id={ID} />);
    expect(await screen.findByText(/Returned for changes: “Pick one day”/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Edit & resubmit" })).toBeInTheDocument();
  });

  it("approved leave: cancellation needs a reason before calling the server", async () => {
    const calls = mockFetch({ ...session("employee"), "/rpc/get_my_request": () => ok(detail({ state: "approved" })), "/rpc/request_leave_cancellation": () => ok(detail({ state: "cancellation_pending", version: 3 })) });
    wrap(<MyRequestDetail id={ID} />);
    await userEvent.click(await screen.findByRole("button", { name: "Request cancellation" }));
    const dialog = screen.getByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Request cancellation" }));
    expect(within(dialog).getByText("A reason is required.")).toBeInTheDocument();
    expect(calls.some((c) => c.path === "/rpc/request_leave_cancellation")).toBe(false);
    await userEvent.type(within(dialog).getByLabelText("Reason"), "Plans changed");
    await userEvent.click(within(dialog).getByRole("button", { name: "Request cancellation" }));
    expect(await screen.findByText("Cancellation requested.")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/request_leave_cancellation")!.body).toMatchObject({ p_reason: "Plans changed", p_expected_version: 2 });
  });

  it("Admin revokes their own approved leave", async () => {
    mockFetch({ ...session("admin"), "/rpc/get_my_request": () => ok(detail({ state: "approved" })) });
    wrap(<MyRequestDetail id={ID} />);
    expect(await screen.findByRole("button", { name: "Revoke leave" })).toBeInTheDocument();
  });

  it("a stale version reloads and explains", async () => {
    let loads = 0;
    mockFetch({
      ...session("employee"),
      "/rpc/get_my_request": () => ok(detail(loads++ === 0 ? {} : { state: "under_review", version: 3 })),
      "/rpc/withdraw_request": () => fail(409, "STALE_VERSION", "changed"),
    });
    wrap(<MyRequestDetail id={ID} />);
    await userEvent.click(await screen.findByRole("button", { name: "Withdraw" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Withdraw" }));
    expect(await screen.findByText(/We reloaded it/)).toBeInTheDocument();
    expect(await screen.findByText("In review")).toBeInTheDocument();
  });

  it.each(["rejected", "cancelled", "cancellation_pending"])("%s: no actions", async (state) => {
    mockFetch({ ...session("employee"), "/rpc/get_my_request": () => ok(detail({ state })) });
    wrap(<MyRequestDetail id={ID} />);
    await screen.findByText("Family function");
    expect(screen.queryByRole("button", { name: /Withdraw|cancellation|Revoke/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Edit/ })).not.toBeInTheDocument();
  });

  it("someone else's request reads as not found", async () => {
    mockFetch({ ...session("employee"), "/rpc/get_my_request": () => fail(404, "NOT_FOUND", "Not found") });
    wrap(<MyRequestDetail id={ID} />);
    expect(await screen.findByText("This request does not exist or is not yours.")).toBeInTheDocument();
  });
});

const card = (i: number, over: Record<string, unknown> = {}) => ({ ...row(i), department: "Design", can_decide: true, reason: "Family function", payload: {}, files: [], balance_left: 12, attendance_conflicts: 0, ...over });
const summary = { "/rpc/request_center_summary": () => ok({ waiting: 2, by_group: { time_off: 1, attendance: 1 } }) };
const PUNCH = { kind: "outdoor", leave_type: null, start_date: null, end_date: null, target_shift_date: "2026-11-18", units: null, payload: { punch_in_at: "2026-11-18T05:00:00Z" }, balance_left: null };

describe("Approvals", () => {
  const review = (body: unknown) => body as { p_request_id: string; p_decision: string; p_reason: string | null; p_expected_version: number };

  it("is closed to employees and asks the server for nothing", async () => {
    const calls = mockFetch(session("employee"));
    wrap(<Approvals />);
    expect(await screen.findByText("Only HR or Admin can review requests")).toBeInTheDocument();
    expect(calls.some((c) => c.path.includes("request_center"))).toBe(false);
  });

  it("one card says who, what, when and why", async () => {
    mockFetch({ ...session("hr"), ...summary, "/rpc/list_request_center": () => ok([card(1), card(2, PUNCH)]) });
    wrap(<Approvals />);
    const leave = await screen.findByRole("article", { name: "Ravi Kumar, Casual Leave" });
    expect(leave).toHaveTextContent("18 Nov");
    expect(leave).toHaveTextContent("1.5 days · 6 days left");
    expect(leave).toHaveTextContent("Family function");
    expect(within(leave).getAllByRole("button").map((b) => b.textContent?.trim())).toEqual(["Reject", "Approve"]);
    expect(screen.getByRole("article", { name: /Outdoor/ })).toHaveTextContent("In 10:30");
    expect(await screen.findByRole("tab", { name: /Waiting\s*2/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: /Time off\s*1/ })).toBeInTheDocument();
  });

  it("approve is one tap: the card leaves at once and the version shown is sent", async () => {
    let finish = () => {};
    const gate = new Promise<void>((r) => (finish = r));
    let decided = false;
    const calls = mockFetch({
      ...session("hr"), ...summary,
      "/rpc/list_request_center": () => ok(decided ? [card(2)] : [card(1), card(2)]),
      "/rpc/review_request": async () => { await gate; decided = true; return ok({ id: "r1", state: "approved" }); },
    });
    wrap(<Approvals />);
    await screen.findAllByRole("article");
    await userEvent.click(screen.getAllByRole("button", { name: /^Approve/ })[0]);
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("Approved · Ravi Kumar");
    finish();
    await waitFor(() => expect(calls.filter((c) => c.path === "/rpc/list_request_center").length).toBeGreaterThan(1));
    expect(review(calls.find((c) => c.path === "/rpc/review_request")!.body)).toEqual({ p_request_id: "r1", p_decision: "approve", p_reason: null, p_expected_version: 2 });
    expect(screen.getAllByRole("article")).toHaveLength(1);
  });

  it("a refused approval brings the card back with the reason", async () => {
    mockFetch({ ...session("hr"), ...summary, "/rpc/list_request_center": () => ok([card(1)]), "/rpc/review_request": () => fail(422, "INSUFFICIENT_LEAVE", "Not enough leave left.") });
    wrap(<Approvals />);
    await userEvent.click(await screen.findByRole("button", { name: /^Approve/ }));
    expect(await screen.findByText("Not enough leave left.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Approve/ })).toBeEnabled();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("a request that changed is read again before it can be decided", async () => {
    let n = 0;
    const calls = mockFetch({ ...session("hr"), ...summary, "/rpc/list_request_center": () => ok([card(1, n++ ? { version: 3, reason: "New reason" } : {})]), "/rpc/review_request": () => fail(409, "STALE_VERSION") });
    wrap(<Approvals />);
    await userEvent.click(await screen.findByRole("button", { name: /^Approve/ }));
    expect(await screen.findByText("New reason")).toBeInTheDocument();
    expect(screen.getByText(/This request changed/)).toBeInTheDocument();
    expect(calls.filter((c) => c.path === "/rpc/review_request")).toHaveLength(1);
  });

  it("reject asks why; asking for changes is a choice in the same place", async () => {
    const calls = mockFetch({ ...session("hr"), ...summary, "/rpc/list_request_center": () => ok([card(1)]), "/rpc/review_request": () => ok({}) });
    wrap(<Approvals />);
    await userEvent.click(await screen.findByRole("button", { name: /^Reject/ }));
    const sheet = screen.getByRole("dialog", { name: "Reject Ravi's request" });
    await userEvent.click(within(sheet).getByRole("button", { name: "Reject" }));
    expect(within(sheet).getByText(/reason/i, { selector: "p,span" })).toBeInTheDocument();
    expect(calls.some((c) => c.path === "/rpc/review_request")).toBe(false);
    await userEvent.click(within(sheet).getByRole("radio", { name: "Ask for changes" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Please choose another day" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Ask for changes" }));
    await waitFor(() => expect(review(calls.find((c) => c.path === "/rpc/review_request")?.body)).toMatchObject({ p_decision: "return", p_reason: "Please choose another day" }));
  });

  it("outdoor punches and punch fixes use their own review, with no 'ask for changes'", async () => {
    const calls = mockFetch({
      ...session("hr"), ...summary,
      "/rpc/list_request_center": () => ok([card(1, PUNCH), card(2, { ...PUNCH, kind: "punch_fix", payload: { proposed_in_at: "2026-11-18T05:00:00Z" } })]),
      "/rpc/review_outdoor_punch": () => ok({}), "/rpc/review_punch_fix": () => ok({}),
    });
    wrap(<Approvals />);
    await screen.findAllByRole("article");
    await userEvent.click(screen.getAllByRole("button", { name: /^Approve/ })[0]);
    await waitFor(() => expect(calls.find((c) => c.path === "/rpc/review_outdoor_punch")?.body).toEqual({ p_id: "r1", p_approve: true, p_note: null }));
    await userEvent.click(screen.getAllByRole("button", { name: /^Reject/ }).at(-1)!);
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox", { name: /Reason/ }), "No match");
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(calls.find((c) => c.path === "/rpc/review_punch_fix")?.body).toEqual({ p_id: "r2", p_approve: false, p_note: "No match" }));
  });

  it("money and bank changes ask once more", async () => {
    const calls = mockFetch({ ...session("hr"), ...summary, "/rpc/list_request_center": () => ok([card(1, { kind: "bank_details", leave_type: null, start_date: null, end_date: null, units: null, reason: null, payload: { bank_name: "HDFC" } })]), "/rpc/review_request": () => ok({}) });
    wrap(<Approvals />);
    await userEvent.click(await screen.findByRole("button", { name: /^Approve/ }));
    expect(calls.some((c) => c.path === "/rpc/review_request")).toBe(false);
    await userEvent.click(within(screen.getByRole("dialog", { name: "Approve for Ravi Kumar?" })).getByRole("button", { name: "Yes, approve" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/rpc/review_request")).toBe(true));
  });

  it("warns about missing proof and blocks days that already have attendance", async () => {
    mockFetch({ ...session("hr"), ...summary, "/rpc/list_request_center": () => ok([card(1, { medical: true, proof_missing: true, attendance_conflicts: 1 })]) });
    wrap(<Approvals />);
    expect(await screen.findByText("No medical certificate was added.")).toBeInTheDocument();
    expect(screen.getByText(/Already has attendance on one of these days\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Approve/ })).toBeDisabled();
  });

  it("taking a request back: the same two buttons", async () => {
    const calls = mockFetch({ ...session("hr"), ...summary, "/rpc/list_request_center": () => ok([card(1, { state: "cancellation_pending", ask_reason: "Trip is off" })]), "/rpc/review_request": () => ok({}) });
    wrap(<Approvals />);
    expect(await screen.findByText(/Wants to cancel this approved leave.*Trip is off/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Reject/ }));
    const sheet = screen.getByRole("dialog", { name: "Keep the request as it is?" });
    await userEvent.type(within(sheet).getByRole("textbox", { name: /Reason/ }), "Already paid");
    await userEvent.click(within(sheet).getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(review(calls.find((c) => c.path === "/rpc/review_request")?.body)).toMatchObject({ p_decision: "reject", p_reason: "Already paid" }));
  });

  it("someone who may only look gets no buttons", async () => {
    mockFetch({ ...session("hr"), ...summary, "/rpc/list_request_center": () => ok([card(1, { can_decide: false })]) });
    wrap(<Approvals />);
    expect(await screen.findByText("Waiting for Admin")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(Approve|Reject)/ })).not.toBeInTheDocument();
  });

  it("Done, the groups and the filter are sent to the server", async () => {
    const calls = mockFetch({ ...session("hr"), ...summary, "/rpc/list_org_structure": () => ok({ departments: [], teams: [], designations: [] }), "/rpc/list_request_center": (b) => ok((b as { p_state: string | null }).p_state ? [card(1, { state: "rejected", can_decide: false, decision_note: "Client visit" })] : []) });
    wrap(<Approvals />);
    expect(await screen.findByText("Nothing is waiting for you.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Done" }));
    expect(await screen.findByText("Reason: Client visit")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Approve/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Attendance/ }));
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));
    await userEvent.type(screen.getByLabelText("Employee"), " ravi ");
    await userEvent.click(screen.getByRole("button", { name: "Show" }));
    await waitFor(() => expect(calls.at(-1)!.body).toMatchObject({ p_kind: "attendance", p_state: "completed", p_search: "ravi" }));
    expect(screen.getByText("Showing “ravi”")).toBeInTheDocument();
  });
});

const EXPENSE = { kind: "expense", leave_type: null, start_date: null, end_date: null, units: null, balance_left: null, reason: "Props", payload: { amount: 4500, category: "shoot", spent_on: "2026-11-18" }, expense: { amount: 4500, category: "shoot", category_label: "Outdoor shoot", spent_on: "2026-11-18", paid_at: null } };
describe("Expenses in approvals", () => {
  it("HR sees one waiting for Admin, without buttons", async () => {
    mockFetch({ ...session("hr"), "/rpc/request_center_summary": () => ok({ waiting: 0, by_group: { expenses: 1 } }), "/rpc/list_request_center": () => ok([card(1, { ...EXPENSE, can_decide: false })]) });
    wrap(<Approvals />);
    expect(await screen.findByRole("article", { name: "Ravi Kumar, Expense" })).toHaveTextContent("₹4,500");
    expect(screen.getByText("Waiting for Admin")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(Approve|Reject|Mark)/ })).not.toBeInTheDocument();
  });

  it("Admin finds what is to be paid and marks it paid after one more look", async () => {
    let paid = false;
    const calls = mockFetch({
      ...session("admin"),
      "/rpc/request_center_summary": () => ok({ waiting: 0, by_group: {}, to_pay: paid ? { count: 0, amount: 0 } : { count: 1, amount: 4500 } }),
      "/rpc/list_request_center": (b) => ok((b as { p_state: string }).p_state === "unpaid" && !paid ? [card(1, { ...EXPENSE, state: "approved", can_decide: false })] : []),
      "/rpc/mark_expense_paid": () => { paid = true; return ok({}); },
    });
    wrap(<Approvals />);
    await userEvent.click(await screen.findByRole("button", { name: /1 approved expense to pay · ₹4,500/ }));
    expect(await screen.findByText("To be paid")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Mark/ }));
    expect(calls.some((c) => c.path === "/rpc/mark_expense_paid")).toBe(false);
    await userEvent.click(within(screen.getByRole("dialog", { name: "Paid ₹4,500 to Ravi Kumar?" })).getByRole("button", { name: "Yes, it is paid" }));
    await waitFor(() => expect(screen.queryByRole("article")).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole("tab", { name: "Waiting" }));
    expect(screen.queryByText("Showing expenses to pay")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Filters" })).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/mark_expense_paid")!.body).toEqual({ p_request_id: "r1" });
  });
});

describe("Expense form", () => {
  const png = (name: string) => new File([new Uint8Array([1])], name, { type: "image/png" });
  it("checks the fields, stores each bill once and sends the request to Admin", async () => {
    let uploads = 0, saves = 0;
    const calls = mockFetch({
      ...session("employee"),
      "/files": () => ok({ file_version_id: `v${++uploads}` }),
      "/rpc/save_expense_request": () => (++saves === 1 ? fail(422, "VALIDATION_FAILED", "Please check the request.", { details: "Say more" }) : ok({})),
    });
    wrap(<ExpenseForm now={new Date("2026-11-18T06:00:00Z")} />);
    await userEvent.click(await screen.findByRole("button", { name: "Send to Admin" }));
    expect(screen.getByText("Enter the amount in rupees.")).toBeInTheDocument();
    expect(screen.getByText("Choose what it is for.")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Amount/), "4,500.50");
    await userEvent.click(screen.getByRole("radio", { name: "Outdoor shoot" }));
    await userEvent.type(screen.getByLabelText("Details"), "Props");
    await userEvent.upload(screen.getByLabelText("Add photos or PDF"), [png("a.png"), png("b.png"), png("c.png")]);
    await userEvent.click(screen.getByRole("button", { name: "Remove c.png" }));
    await userEvent.click(screen.getByRole("button", { name: "Send to Admin" }));
    expect(await screen.findByText("Say more")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Send to Admin" }));
    expect(await screen.findByText("Request sent")).toBeInTheDocument();
    expect(uploads).toBe(2);
    expect(calls.filter((c) => c.path === "/rpc/save_expense_request").at(-1)!.body).toMatchObject({ p_request_id: null, p_amount: 4500.5, p_category: "shoot", p_spent_on: "2026-11-18", p_details: "Props", p_files: ["v1", "v2"] });
  });
  it("takes no more than five files", async () => {
    mockFetch(session("employee"));
    wrap(<ExpenseForm />);
    await userEvent.upload(await screen.findByLabelText("Add photos or PDF"), Array.from({ length: 6 }, (_, i) => png(`${i}.png`)));
    expect(screen.getByText("Add up to 5 files.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Remove/ })).toHaveLength(5);
    expect(screen.queryByLabelText("Add photos or PDF")).not.toBeInTheDocument();
  });
});

describe("One request for a reviewer", () => {
  const review = (over: Record<string, unknown> = {}) => ({ ...detail(), can_decide: true, reason: "Family function", files: [], payload: detail().revisions[0].payload, ...over });

  it("shows the card, every day and the history, and approves with the version", async () => {
    const calls = mockFetch({ ...session("hr"), "/rpc/get_review_request": () => ok(review()), "/rpc/review_request": () => ok({}) });
    wrap(<ApprovalDetail id={ID} />);
    expect(await screen.findByRole("article", { name: "Ravi Kumar, Casual Leave" })).toHaveTextContent("Family function");
    expect(calls.some((c) => c.path === "/rpc/open_request_for_review")).toBe(false);
    expect(screen.queryByRole("button", { name: "Give it to someone else" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Approve/ }));
    expect(await screen.findByText("Approved · Ravi Kumar")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/review_request")!.body).toMatchObject({ p_request_id: ID, p_decision: "approve", p_expected_version: 2 });
  });

  it("Admin gives it to someone other than the requester and the current approver", async () => {
    const calls = mockFetch({
      ...session("admin"), "/rpc/get_review_request": () => ok(review()), "/rpc/reassign_request": () => ok({}),
      "/rpc/list_reviewer_candidates": () => ok([{ id: "a1", code: "ADMIN1", name: "Demo Admin", roles: ["admin"] }, { id: "e2", code: "EMP002", name: "Ravi Kumar", roles: ["hr"] }, { id: "h1", code: "HR1", name: "Hema HR", roles: ["hr"] }]),
    });
    wrap(<ApprovalDetail id={ID} />);
    await userEvent.click(await screen.findByRole("button", { name: "Give it to someone else" }));
    const sheet = screen.getByRole("dialog", { name: "Give it to someone else" });
    await userEvent.click(await within(sheet).findByRole("radio", { name: /Hema HR/ }));
    expect(within(sheet).getAllByRole("radio")).toHaveLength(1);
    await userEvent.type(within(sheet).getByRole("textbox", { name: /Reason/ }), "On leave");
    await userEvent.click(within(sheet).getByRole("button", { name: "Assign" }));
    await waitFor(() => expect(calls.find((c) => c.path === "/rpc/reassign_request")?.body).toMatchObject({ p_new_reviewer_id: "h1", p_reason: "On leave" }));
  });

  it("access denied reads plainly", async () => {
    mockFetch({ ...session("hr"), "/rpc/get_review_request": () => fail(403, "ACCESS_DENIED") });
    wrap(<ApprovalDetail id={ID} />);
    expect(await screen.findByText("You cannot review this request.")).toBeInTheDocument();
  });
});
