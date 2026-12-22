import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MyPunchDay, OutdoorPunchIn, OutdoorReview, PunchFixes } from "@/components/screens/punch-day";
import { moreTools } from "@/lib/menu";
import { navFor } from "@/lib/nav";
import { clockIn, fixErrors, needsReason, outdoorErrors, punchOutErrors, type Outdoor, type PunchDay, type PunchFix } from "@/lib/punch-day";
import { caps } from "@/lib/roles";
import { SessionProvider } from "@/lib/session";
import { ctx, fail, mockFetch, ok } from "./helpers";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: push, back: vi.fn() }), usePathname: () => "/attendance/today", useSearchParams: () => new URLSearchParams() }));

function wrap(ui: React.ReactNode) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <SessionProvider>{ui}</SessionProvider>
    </SWRConfig>,
  );
}
beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:photo");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
  push.mockReset();
});

const NOW = new Date("2026-11-16T06:00:00Z"); // 11:30 in Asia/Kolkata
const TZ = "Asia/Kolkata";
const asha = { id: "m1", code: "EMP0001", name: "Asha Rao" };
const pday = (over: Partial<PunchDay> = {}): PunchDay => ({
  date: "2026-11-16", is_today: true, has_machines: true, day: null, outdoor: null, fix: null,
  can_app_out: false, can_outdoor_in: true, can_request_fix: false, ...over,
});
const inDay = {
  first_in_at: "2026-11-16T03:35:00Z", out_at: null, out_source: null, worked_minutes: null, scan_count: 1, machine: "Front door",
  machine_in_at: "2026-11-16T03:35:00Z", in_corrected: false, app_out_reason: null, correction_reason: null,
} satisfies PunchDay["day"];
const outdoor = (over: Partial<Outdoor> = {}): Outdoor => ({
  id: "o1", work_date: "2026-11-16", reason: "Client visit at Anna Nagar", punch_in_at: "2026-11-16T04:00:00Z", punch_out_at: null,
  photo_file_version_id: "v1", latitude: 13.08, longitude: 80.27, status: "counted", rejected_at: null, reject_reason: null, rejected_by: null,
  employee: asha, can_reject: true, ...over,
});
const fix = (over: Partial<PunchFix> = {}): PunchFix => ({
  id: "f1", date: "2026-11-16", in_at: "2026-11-16T03:25:00Z", out_at: null, reason: "Queue at the machine", status: "pending",
  created_at: "2026-11-16T05:00:00Z", reviewed_at: null, review_note: null, reviewed_by: null, employee: asha,
  day: { first_in_at: "2026-11-16T03:35:00Z", out_at: null, out_source: null }, can_review: true, can_withdraw: false, ...over,
});

describe("punch rules", () => {
  const today = { isToday: true, nowClock: "11:30", inClock: "09:05" };
  it("punching out now needs nothing; an earlier time needs a reason", () => {
    expect(punchOutErrors({ time: "", reason: "" }, today)).toEqual({});
    expect(punchOutErrors({ time: "11:20", reason: "" }, today)).toEqual({});
    expect(punchOutErrors({ time: "10:00", reason: "" }, today).reason).toBeDefined();
    expect(punchOutErrors({ time: "10:00", reason: "Left for a client" }, today)).toEqual({});
    expect(punchOutErrors({ time: "09:00", reason: "x" }, today).time).toMatch(/after your punch-in at 09:05/);
    expect(punchOutErrors({ time: "12:00", reason: "" }, today).time).toMatch(/not come yet/);
    expect(punchOutErrors({ time: "1830", reason: "" }, today).time).toMatch(/like 18:30/);
  });
  it("another day always needs a time and a reason", () => {
    const past = { isToday: false, nowClock: "11:30", inClock: "09:05" };
    expect(punchOutErrors({ time: "", reason: "" }, past)).toEqual({ time: "Enter the time you left.", reason: "Say why you are setting an earlier time." });
    expect(punchOutErrors({ time: "18:30", reason: "Forgot" }, past)).toEqual({});
    expect(needsReason({ time: "", reason: "" }, past)).toBe(true);
  });
  it("fix requests need one time, in before out, and a reason", () => {
    expect(fixErrors({ in_time: "", out_time: "", reason: "" })).toEqual({ in_time: "Enter the right punch-in or punch-out time.", reason: "Say what went wrong (at least 5 characters)." });
    expect(fixErrors({ in_time: "10:00", out_time: "09:00", reason: "Machine queue" }).out_time).toBeDefined();
    expect(fixErrors({ in_time: "", out_time: "18:30", reason: "Machine queue" })).toEqual({});
  });
  it("outdoor punch-in needs a reason and a photo", () => {
    expect(outdoorErrors({ reason: "hi", photo: null })).toEqual({ reason: "Say where you are and what the work is.", photo: "Take a photo as proof." });
    expect(outdoorErrors({ reason: "Client visit", photo: new File(["x"], "a.jpg", { type: "image/jpeg" }) })).toEqual({});
  });
  it("clock in the org time zone", () => {
    expect(clockIn("2026-11-16T03:35:00Z", TZ)).toBe("09:05");
    expect(clockIn(null, TZ)).toBe("");
  });
  it("menus: one Punch in / out entry (office and outdoor); HR decides them all in the Approvals", () => {
    const all = (role: "employee" | "hr") => {
      const { workspace, admin } = navFor(caps(ctx(role)));
      return [...workspace, ...admin, ...moreTools(caps(ctx(role))).flatMap((s) => s.items)].map((l) => l.href);
    };
    expect(all("employee").filter((h) => /punch|attendance\/today|outdoor/.test(h))).toEqual(["/attendance/today"]);
    expect(all("hr")).toContain("/approvals");
    expect(all("hr").some((h) => ["/attendance/fixes", "/attendance/outdoor"].includes(h))).toBe(false);
  });
});

describe("My punch", () => {
  it("shows the machine punch-in and punches out now", async () => {
    const user = userEvent.setup();
    let d = pday({ day: inDay, can_app_out: true, can_outdoor_in: false, can_request_fix: true });
    const calls = mockFetch({
      "/rpc/get_session_context": () => ok(ctx("employee")),
      "/rpc/get_my_punch_day": () => ok(d),
      "/rpc/app_punch_out": () => {
        d = { ...d, can_app_out: false, day: { ...inDay, out_at: "2026-11-16T06:00:00Z", out_source: "app", worked_minutes: 145 } };
        return ok({ date: "2026-11-16", out_at: "2026-11-16T06:00:00Z" });
      },
    });
    wrap(<MyPunchDay now={NOW} />);
    expect(await screen.findByText("At Front door")).toBeInTheDocument();
    expect(screen.getByText("9:05 am")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Working outside? Punch in here" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Punch out" }));
    const sheet = screen.getByRole("dialog", { name: "Punch out" });
    await user.click(within(sheet).getByRole("button", { name: "Punch out now" }));
    expect(await screen.findByText("Punched out at 11:30 am.")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/app_punch_out")!.body).toEqual({ p_date: "2026-11-16", p_out_time: null, p_reason: null });
    expect(await screen.findByText("Worked 2 h 25 m")).toBeInTheDocument();
    expect(screen.getByText("from the app")).toBeInTheDocument();
  });

  it("an earlier punch-out asks for a reason first", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({
      "/rpc/get_session_context": () => ok(ctx("employee")),
      "/rpc/get_my_punch_day": () => ok(pday({ day: inDay, can_app_out: true, can_outdoor_in: false })),
      "/rpc/app_punch_out": () => ok({ date: "2026-11-16", out_at: "2026-11-16T04:30:00Z" }),
    });
    wrap(<MyPunchDay now={NOW} />);
    await user.click(await screen.findByRole("button", { name: "Punch out" }));
    const sheet = screen.getByRole("dialog", { name: "Punch out" });
    await user.type(within(sheet).getByLabelText("Time (optional)"), "10:00");
    await user.click(within(sheet).getByRole("button", { name: "Punch out at 10:00" }));
    expect(within(sheet).getByText("Say why you are setting an earlier time.")).toBeInTheDocument();
    expect(calls.some((c) => c.path === "/rpc/app_punch_out")).toBe(false);
    await user.type(within(sheet).getByLabelText("Why the earlier time?"), "Left for a client");
    await user.click(within(sheet).getByRole("button", { name: "Punch out at 10:00" }));
    await waitFor(() => expect(calls.find((c) => c.path === "/rpc/app_punch_out")?.body).toEqual({ p_date: "2026-11-16", p_out_time: "10:00", p_reason: "Left for a client" }));
  });

  it("not in yet: points to the machine and offers outdoor punch-in on the same screen; days switch", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({
      "/rpc/get_session_context": () => ok(ctx("employee")),
      "/rpc/get_my_punch_day": (b) => ok(pday((b as { p_date: string }).p_date === "2026-11-15" ? { date: "2026-11-15", is_today: false, can_outdoor_in: false } : {})),
    });
    wrap(<MyPunchDay now={NOW} />);
    expect(await screen.findByText("Not punched in yet")).toBeInTheDocument();
    expect(screen.getByText(/Punch in at the machine/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Working outside? Punch in here" }));
    expect(screen.getByRole("form", { name: "Outdoor punch-in" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Yesterday" }));
    expect(await screen.findByText("No punch that day")).toBeInTheDocument();
    expect(calls.some((c) => c.path === "/rpc/get_my_punch_day" && (c.body as { p_date: string }).p_date === "2026-11-15")).toBe(true);
  });

  it("asks HR to fix a wrong time and shows the request", async () => {
    const user = userEvent.setup();
    let d = pday({ day: inDay, can_outdoor_in: false, can_request_fix: true });
    const calls = mockFetch({
      "/rpc/get_session_context": () => ok(ctx("employee")),
      "/rpc/get_my_punch_day": () => ok(d),
      "/rpc/request_punch_fix": () => {
        d = { ...d, can_request_fix: false, fix: fix({ can_review: false, can_withdraw: true }) };
        return ok(d.fix);
      },
      "/rpc/withdraw_punch_fix": () => ok(fix({ status: "withdrawn" })),
    });
    wrap(<MyPunchDay now={NOW} />);
    await user.click(await screen.findByRole("button", { name: /Ask HR to fix it/ }));
    const sheet = screen.getByRole("dialog", { name: "Ask HR to fix a time" });
    await user.click(within(sheet).getByRole("button", { name: "Send to HR" }));
    expect(within(sheet).getByText("Enter the right punch-in or punch-out time.")).toBeInTheDocument();
    await user.type(within(sheet).getByLabelText("Right punch-in"), "08:55");
    await user.type(within(sheet).getByLabelText("What went wrong?"), "Queue at the machine");
    await user.click(within(sheet).getByRole("button", { name: "Send to HR" }));
    expect(await screen.findByText(/Sent to HR/)).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/request_punch_fix")!.body).toEqual({ p_date: "2026-11-16", p_in_time: "08:55", p_out_time: null, p_reason: "Queue at the machine" });
    expect(await screen.findByText("Waiting for HR")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Withdraw" }));
    expect(await screen.findByText("Request withdrawn.")).toBeInTheDocument();
  });

  it("an outdoor punch-in waiting for approval says so", async () => {
    mockFetch({
      "/rpc/get_session_context": () => ok(ctx("employee")),
      "/rpc/get_my_punch_day": () => ok(pday({ can_outdoor_in: false, outdoor: outdoor({ status: "pending", can_reject: false }) })),
    });
    wrap(<MyPunchDay now={NOW} />);
    expect(await screen.findByText("Waiting for approval")).toBeInTheDocument();
    expect(screen.getByText("Waiting for HR to approve.")).toBeInTheDocument();
  });

  it("an approved outdoor day says who approved it", async () => {
    mockFetch({
      "/rpc/get_session_context": () => ok(ctx("employee")),
      "/rpc/get_my_punch_day": () => ok(pday({ can_outdoor_in: false, outdoor: outdoor({ approved_by: "Hema HR" }) })),
    });
    wrap(<MyPunchDay now={NOW} />);
    expect(await screen.findByText("Approved")).toBeInTheDocument();
    expect(screen.getByText("Approved by Hema HR. It counts as a working day.")).toBeInTheDocument();
  });

  it("an outdoor day shows its status and a rejection", async () => {
    mockFetch({
      "/rpc/get_session_context": () => ok(ctx("employee")),
      "/rpc/get_my_punch_day": () => ok(pday({ can_outdoor_in: false, outdoor: outdoor({ status: "rejected", reject_reason: "Not on the plan", rejected_by: "Lead Person" }) })),
    });
    wrap(<MyPunchDay now={NOW} />);
    expect(await screen.findByText("Outdoor work")).toBeInTheDocument();
    expect(screen.getByText("Not approved by Lead Person: Not on the plan")).toBeInTheDocument();
  });

  it("server refusals are shown", async () => {
    const user = userEvent.setup();
    mockFetch({
      "/rpc/get_session_context": () => ok(ctx("employee")),
      "/rpc/get_my_punch_day": () => ok(pday({ day: inDay, can_app_out: true, can_outdoor_in: false })),
      "/rpc/app_punch_out": () => fail(409, "CONFLICT", "You already punched out at the machine that day."),
    });
    wrap(<MyPunchDay now={NOW} />);
    await user.click(await screen.findByRole("button", { name: "Punch out" }));
    await user.click(screen.getByRole("button", { name: "Punch out now" }));
    expect(await screen.findByText("You already punched out at the machine that day.")).toBeInTheDocument();
  });
});

/** A camera that always works; jsdom has none. */
function fakeCamera() {
  const stop = vi.fn();
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop }] }) as unknown as MediaStream);
  Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(4000);
  vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(3000);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, done) {
    done(new Blob([`${this.width}x${this.height}`], { type: "image/jpeg" }));
  });
  return { getUserMedia, stop };
}
async function takePhoto(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open camera" }));
  await user.click(await screen.findByRole("button", { name: "Take photo" }));
  await screen.findByAltText("Your photo");
}

const HERE = async () => ({ latitude: 13.08, longitude: 80.27 });

describe("Outdoor punch-in", () => {
  let camera: ReturnType<typeof fakeCamera>;
  beforeEach(() => void (camera = fakeCamera()));
  afterEach(() => vi.restoreAllMocks());

  it("the photo comes from the live camera only: no file or gallery picker, and the camera is switched off after", async () => {
    const user = userEvent.setup();
    mockFetch({ "/rpc/get_session_context": () => ok(ctx("employee")), "/rpc/get_my_punch_day": () => ok(pday({})), "/rpc/get_my_half_day": () => ok(null) });
    const { container } = wrap(<OutdoorPunchIn locate={HERE} now={NOW} />);
    await screen.findByRole("button", { name: "Open camera" });
    expect(container.querySelector('input[type="file"]')).toBeNull();
    await takePhoto(user);
    expect(camera.getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false, video: expect.objectContaining({ facingMode: { ideal: "user" } }) }));
    expect(camera.stop).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Take again" }));
    expect(screen.queryByAltText("Your photo")).not.toBeInTheDocument();
  });

  it("says what to do when the camera is blocked or missing", async () => {
    const user = userEvent.setup();
    mockFetch({ "/rpc/get_session_context": () => ok(ctx("employee")), "/rpc/get_my_punch_day": () => ok(pday({})), "/rpc/get_my_half_day": () => ok(null) });
    wrap(<OutdoorPunchIn locate={HERE} now={NOW} />);
    camera.getUserMedia.mockRejectedValueOnce(new DOMException("no", "NotAllowedError")).mockRejectedValueOnce(new DOMException("no", "NotFoundError"));
    await user.click(await screen.findByRole("button", { name: "Open camera" }));
    expect(await screen.findByText(/Camera is blocked/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open camera" }));
    expect(await screen.findByText("No camera found. Please use your phone.")).toBeInTheDocument();
  });

  it("needs a reason and a photo, then uploads and sends it for approval with the location", async () => {
    const user = userEvent.setup();
    let d = pday({});
    const calls = mockFetch({
      "/rpc/get_session_context": () => ok(ctx("employee")),
      "/rpc/get_my_punch_day": () => ok(d),
      "/files": () => [201, { data: { file_version_id: "v9" } }],
      "/rpc/outdoor_punch_in": () => {
        d = pday({ can_outdoor_in: false, outdoor: outdoor({ status: "pending", can_reject: false }) });
        return ok(d.outdoor);
      },
    });
    const locate = vi.fn(async () => ({ latitude: 13.08, longitude: 80.27 }));
    wrap(<OutdoorPunchIn locate={locate} now={NOW} />);
    await user.click(await screen.findByRole("button", { name: "Send for approval" }));
    expect(screen.getByText("Say where you are and what the work is.")).toBeInTheDocument();
    expect(screen.getByText("Take a photo as proof.")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Where are you? What work?"), "Client visit at Anna Nagar");
    await takePhoto(user);
    expect(screen.getByAltText("Your photo")).toHaveAttribute("src", "blob:photo");
    await user.click(screen.getByRole("button", { name: "Send for approval" }));
    expect(await screen.findByText(/It counts once HR approves it/)).toBeInTheDocument();
    expect(await screen.findByText("Waiting for approval")).toBeInTheDocument();
    const up = calls.find((c) => c.path === "/files")!;
    expect(up.query.get("class")).toBe("correction_attachment");
    expect(calls.find((c) => c.path === "/rpc/outdoor_punch_in")!.body).toEqual({
      p_reason: "Client visit at Anna Nagar", p_photo_file_version_id: "v9", p_latitude: 13.08, p_longitude: 80.27,
      p_date: "2026-11-16", p_time: null,
    });
  });

  it("asks for a day and the time started: a past day needs a time, and both are sent", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({
      "/rpc/get_session_context": () => ok(ctx("employee")),
      "/rpc/get_my_punch_day": () => ok(pday({})),
      "/files": () => [201, { data: { file_version_id: "v9" } }],
      "/rpc/get_my_half_day": () => ok(null),
      "/rpc/outdoor_punch_in": () => ok(outdoor({ status: "pending", requested: true })),
    });
    wrap(<OutdoorPunchIn locate={HERE} now={NOW} />);
    await screen.findByRole("button", { name: "Send for approval" });
    await user.type(screen.getByLabelText("Where are you? What work?"), "Client visit at Anna Nagar");
    await takePhoto(user);
    fireEvent.change(within(screen.getByRole("form", { name: "Outdoor punch-in" })).getByLabelText("Day"), { target: { value: "2026-11-13" } });
    await user.click(screen.getByRole("button", { name: "Send for approval" }));
    expect(screen.getByText("Say what time you started.")).toBeInTheDocument();
    expect(calls.some((c) => c.path === "/rpc/outdoor_punch_in")).toBe(false);
    fireEvent.change(screen.getByLabelText("Started at"), { target: { value: "09:30" } });
    await user.click(screen.getByRole("button", { name: "Send for approval" }));
    await waitFor(() => expect(calls.find((c) => c.path === "/rpc/outdoor_punch_in")!.body).toMatchObject({ p_date: "2026-11-13", p_time: "09:30" }));
  });

  it("the time rules: not the future, not more than 7 days back, a past day needs a time", () => {
    const f = { reason: "Client visit", photo: new File(["x"], "a.jpg"), today: "2026-11-16", nowClock: "11:30" };
    expect(outdoorErrors({ ...f, date: "2026-11-17" })).toEqual({ date: "That day has not happened yet." });
    expect(outdoorErrors({ ...f, date: "2026-11-08" })).toEqual({ date: "Pick today or one of the last 7 days." });
    expect(outdoorErrors({ ...f, date: "2026-11-09", time: "10:00" })).toEqual({});
    expect(outdoorErrors({ ...f, date: "2026-11-15" })).toEqual({ time: "Say what time you started." });
    expect(outdoorErrors({ ...f, date: "2026-11-16", time: "12:00" })).toEqual({ time: "That time has not happened yet." });
    expect(outdoorErrors({ ...f, date: "2026-11-16", time: "09:00" })).toEqual({});
    expect(outdoorErrors({ ...f, date: "2026-11-16" })).toEqual({});
  });

  it("an asked-for time is labelled on the card", async () => {
    mockFetch({
      "/rpc/get_session_context": () => ok(ctx("employee")),
      "/rpc/get_my_half_day": () => ok(null),
      "/rpc/get_my_punch_day": () => ok(pday({ can_outdoor_in: false, outdoor: outdoor({ status: "pending", requested: true, can_reject: false }) })),
    });
    wrap(<OutdoorPunchIn now={NOW} />);
    expect(await screen.findByText(/the time you asked for/)).toBeInTheDocument();
  });

  it("is not sent without a location; Try again finds it, then server refusals are shown", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({
      "/rpc/get_session_context": () => ok(ctx("employee")),
      "/files": () => [201, { data: { file_version_id: "v9" } }],
      "/rpc/get_my_punch_day": () => ok(pday({})),
      "/rpc/outdoor_punch_in": () => fail(409, "CONFLICT", "You already punched in at the machine today."),
    });
    const locate = vi.fn(HERE).mockRejectedValueOnce(new Error("Location is blocked.")).mockRejectedValueOnce(new Error("Location is blocked."));
    wrap(<OutdoorPunchIn locate={locate} now={NOW} />);
    await user.type(await screen.findByLabelText("Where are you? What work?"), "Site survey at the port");
    await takePhoto(user);
    const place = within(screen.getByRole("group", { name: "Your location" }));
    expect(place.getByText("Location is blocked.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Send for approval" }));
    await waitFor(() => expect(locate).toHaveBeenCalledTimes(2));
    expect(calls.some((c) => c.path === "/files" || c.path === "/rpc/outdoor_punch_in")).toBe(false);
    await user.click(await place.findByRole("button", { name: "Try again" }));
    expect(await place.findByText("Location added")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Send for approval" }));
    expect(await screen.findByText("You already punched in at the machine today.")).toBeInTheDocument();
    expect((calls.find((c) => c.path === "/rpc/outdoor_punch_in")!.body as { p_latitude: unknown }).p_latitude).toBe(13.08);
    expect(push).not.toHaveBeenCalled();
  });
});

describe("Outdoor punch-ins (review)", () => {
  it("shows the waiting ones first and approves with one tap", async () => {
    const user = userEvent.setup();
    let rows = [outdoor({ status: "pending", can_review: true, can_reject: false }), outdoor({ id: "o2", employee: { id: "x", code: "EMP9", name: "Ravi" } })];
    const calls = mockFetch({
      "/rpc/get_session_context": () => ok(ctx("hr")),
      "/rpc/list_outdoor_punches": () => ok({ from: "2026-11-10", to: "2026-11-16", pending: rows.filter((r) => r.status === "pending").length, rows }),
      "/rpc/review_outdoor_punch": () => {
        rows = [outdoor({ approved_by: "Hema HR" }), rows[1]];
        return ok(rows[0]);
      },
    });
    wrap(<OutdoorReview now={NOW} />);
    expect(await screen.findByText("Asha Rao")).toBeInTheDocument();
    expect(screen.queryByText("Ravi")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Waiting (1)" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("Approved Asha Rao's outdoor punch-in. They have been told.")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/review_outdoor_punch")!.body).toEqual({ p_id: "o1", p_approve: true, p_note: null });
    expect(await screen.findByText("Nothing waiting for approval")).toBeInTheDocument();
  });

  it("lists them, opens the photo and rejects with a reason", async () => {
    const user = userEvent.setup();
    let rows = [outdoor(), outdoor({ id: "o2", employee: { id: "x", code: "EMP9", name: "Ravi" }, can_reject: false, latitude: null, longitude: null })];
    const calls = mockFetch({
      "/rpc/get_session_context": () => ok(ctx("hr")),
      "/rpc/list_outdoor_punches": () => ok({ from: "2026-11-10", to: "2026-11-16", rows }),
      "/files/v1": () => [200, "jpegbytes"],
      "/rpc/review_outdoor_punch": () => {
        rows = [outdoor({ status: "rejected", reject_reason: "Not on the plan", can_reject: false }), rows[1]];
        return ok(rows[0]);
      },
    });
    wrap(<OutdoorReview now={NOW} />);
    await user.click(await screen.findByRole("tab", { name: "Last 7 days" }));
    expect(await screen.findByText("Asha Rao")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/list_outdoor_punches")!.body).toEqual({ p_from: "2026-11-10", p_to: "2026-11-16" });
    expect(screen.getAllByRole("link", { name: "Location on map" })).toHaveLength(1);
    await user.click(screen.getAllByRole("button", { name: "View photo" })[0]);
    expect(await screen.findByAltText("Outdoor photo from Asha Rao")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/files/v1")!.query.get("purpose")).toBe("review");
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getAllByRole("button", { name: "Reject" })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Reject" }));
    const sheet = screen.getByRole("dialog", { name: "Reject Asha Rao's punch-in?" });
    await user.click(within(sheet).getByRole("button", { name: "Reject" }));
    expect(within(sheet).getByText("Say why it is rejected.")).toBeInTheDocument();
    await user.type(within(sheet).getByLabelText("Reason"), "Not on the plan");
    await user.click(within(sheet).getByRole("button", { name: "Reject" }));
    expect(await screen.findByText("Rejected. They have been told.")).toBeInTheDocument();
    expect(await screen.findByText("Not approved: Not on the plan")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/review_outdoor_punch")!.body).toEqual({ p_id: "o1", p_approve: false, p_note: "Not on the plan" });
  });
});

describe("Punch fix requests", () => {
  it("HR approves one and rejects another with a note", async () => {
    const user = userEvent.setup();
    let rows = [fix(), fix({ id: "f2", employee: { id: "x", code: "EMP9", name: "Ravi" }, in_at: null, out_at: "2026-11-16T12:30:00Z" })];
    const calls = mockFetch({
      "/rpc/get_session_context": () => ok(ctx("hr")),
      "/rpc/list_punch_fixes": () => ok(rows),
      "/rpc/review_punch_fix": (b) => {
        const id = (b as { p_id: string }).p_id;
        rows = rows.filter((r) => r.id !== id);
        return ok(fix({ id, status: "approved" }));
      },
    });
    wrap(<PunchFixes now={NOW} />);
    expect(await screen.findByText("Asha Rao")).toBeInTheDocument();
    expect(screen.getByText("8:55 am")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "Approve" })[0]);
    expect(await screen.findByText(/Fixed Asha Rao's punch/)).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/rpc/review_punch_fix")!.body).toEqual({ p_id: "f1", p_approve: true, p_note: null });
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Reject" })).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Reject" }));
    const sheet = screen.getByRole("dialog", { name: "Reject this fix?" });
    await user.type(within(sheet).getByLabelText(/Reason/), "The machine log shows 9:40");
    await user.click(within(sheet).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(calls.filter((c) => c.path === "/rpc/review_punch_fix")).toHaveLength(2));
    expect(calls.filter((c) => c.path === "/rpc/review_punch_fix")[1].body).toEqual({ p_id: "f2", p_approve: false, p_note: "The machine log shows 9:40" });
  });
});
