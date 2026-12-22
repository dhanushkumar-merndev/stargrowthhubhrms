import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Providers } from "@/components/providers";
import { ctx, mockFetch, ok } from "./helpers";
import { nav } from "./setup";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";
const INSTALLED = "hrms.pwa-installed.v1";
let media: EventTarget & { matches: boolean };

function installEvent(outcome: "accepted" | "dismissed" = "accepted") {
  const event = new Event("beforeinstallprompt", { cancelable: true });
  const prompt = vi.fn(async () => undefined);
  Object.assign(event, { prompt, userChoice: Promise.resolve({ outcome, platform: "web" }) });
  return { event, prompt };
}

function server(pushKey: string | null = null) {
  return mockFetch({
    "/rpc/get_session_context": () => ok(ctx("employee")),
    "/rpc/list_notifications": () => ok({ rows: [], unread: 0 }),
    "/push/config": () => ok({ public_key: pushKey }),
  });
}

const app = () => <Providers><p>HRMS content</p></Providers>;
const fire = (event: Event) => act(() => { window.dispatchEvent(event); });

beforeEach(() => {
  nav.path = "/home";
  // Node 26 exposes an unavailable localStorage that shadows jsdom's storage.
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
    removeItem: (key: string) => { stored.delete(key); },
  });
  window.sessionStorage.clear();
  media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", vi.fn(() => media));
  Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 0 });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (navigator as { standalone?: boolean }).standalone;
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  delete (navigator as { maxTouchPoints?: number }).maxTouchPoints;
  window.sessionStorage.clear();
});

describe("HRMS install prompt", () => {
  it("offers the real browser install action and hides after acceptance", async () => {
    const user = userEvent.setup();
    server();
    render(app());
    await screen.findByText("HRMS content");
    const native = installEvent();
    fire(native.event);
    expect(native.event.defaultPrevented).toBe(true);
    const dialog = await screen.findByRole("dialog", { name: "Install HRMS" });
    await user.click(within(dialog).getByRole("button", { name: "Install app" }));
    expect(native.prompt).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Install HRMS" })).toBeNull());
    expect(window.localStorage.getItem(INSTALLED)).toBe("1");
  });

  it("captures an install event before the session has finished loading", async () => {
    server();
    render(app());
    fire(installEvent().event);
    expect(await screen.findByRole("dialog", { name: "Install HRMS" })).toBeInTheDocument();
    expect(await screen.findByText("HRMS content")).toBeInTheDocument();
  });

  it("never offers installation when running as an installed app", async () => {
    media.matches = true;
    server();
    render(app());
    await screen.findByText("HRMS content");
    fire(installEvent().event);
    expect(screen.queryByRole("dialog", { name: "Install HRMS" })).toBeNull();
  });

  it("recognises an iOS Home Screen launch via navigator.standalone", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPHONE);
    Object.defineProperty(navigator, "standalone", { configurable: true, value: true });
    server();
    render(app());
    await screen.findByText("HRMS content");
    expect(screen.queryByRole("dialog", { name: "Install HRMS" })).toBeNull();
  });

  it("gives iPhone Home Screen instructions without a nonfunctional install button", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPHONE);
    server();
    render(app());
    const dialog = await screen.findByRole("dialog", { name: "Install HRMS" });
    expect(within(dialog).getByText(/Add to Home Screen/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Install app" })).toBeNull();
  });

  it("recognises an iPad using a desktop user agent", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/18.0 Safari/605.1.15");
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 });
    server();
    render(app());
    const dialog = await screen.findByRole("dialog", { name: "Install HRMS" });
    expect(within(dialog).getByText(/Add to Home Screen/)).toBeInTheDocument();
  });

  it("removes the offer when installed from browser chrome and remembers it on later visits", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPHONE);
    server();
    const first = render(app());
    await screen.findByRole("dialog", { name: "Install HRMS" });
    fire(new Event("appinstalled"));
    expect(screen.queryByRole("dialog", { name: "Install HRMS" })).toBeNull();
    first.unmount();
    window.sessionStorage.clear();
    render(app());
    await screen.findByText("HRMS content");
    expect(screen.queryByRole("dialog", { name: "Install HRMS" })).toBeNull();
  });

  it("hides immediately when the browser transfers into app display mode", async () => {
    server();
    render(app());
    fire(installEvent().event);
    await screen.findByRole("dialog", { name: "Install HRMS" });
    act(() => { media.matches = true; media.dispatchEvent(new Event("change")); });
    expect(screen.queryByRole("dialog", { name: "Install HRMS" })).toBeNull();
  });

  it("does not replace a completed iOS install with another Home Screen instruction popup", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPHONE);
    server("B" + "A".repeat(86));
    render(app());
    await screen.findByRole("dialog", { name: "Install HRMS" });
    fire(new Event("appinstalled"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Not now snoozes only this browser visit", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPHONE);
    server();
    const first = render(app());
    await user.click(await screen.findByRole("button", { name: "Not now" }));
    expect(window.localStorage.getItem(INSTALLED)).toBeNull();
    first.unmount();
    const second = render(app());
    await screen.findByText("HRMS content");
    expect(screen.queryByRole("dialog", { name: "Install HRMS" })).toBeNull();
    second.unmount();
    window.sessionStorage.clear();
    render(app());
    expect(await screen.findByRole("dialog", { name: "Install HRMS" })).toBeInTheDocument();
  });

  it("does not mark a dismissed native prompt as installed or reuse the browser event", async () => {
    const user = userEvent.setup();
    server();
    render(app());
    const native = installEvent("dismissed");
    fire(native.event);
    await user.click(await screen.findByRole("button", { name: "Install app" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Install HRMS" })).toBeNull());
    expect(native.prompt).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(INSTALLED)).toBeNull();
  });

  it("allows reinstallation when a fresh browser event supersedes an old installed flag", async () => {
    window.localStorage.setItem(INSTALLED, "1");
    server();
    render(app());
    await screen.findByText("HRMS content");
    fire(installEvent().event);
    expect(await screen.findByRole("dialog", { name: "Install HRMS" })).toBeInTheDocument();
  });

  it("continues to work if browser storage is blocked", async () => {
    const user = userEvent.setup();
    vi.spyOn(window.localStorage, "getItem").mockImplementation(() => { throw new Error("Storage blocked"); });
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("Storage blocked"); });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("Blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Blocked"); });
    server();
    render(app());
    fire(installEvent().event);
    await user.click(await screen.findByRole("button", { name: "Install app" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Install HRMS" })).toBeNull());
    expect(screen.getByText("HRMS content")).toBeInTheDocument();
  });

  it("does not interrupt printing but retains the install opportunity when returning to the app", async () => {
    nav.path = "/attendance/print";
    server();
    const view = render(app());
    await screen.findByText("HRMS content");
    fire(installEvent().event);
    expect(screen.queryByRole("dialog", { name: "Install HRMS" })).toBeNull();
    nav.path = "/home";
    view.rerender(app());
    expect(await screen.findByRole("dialog", { name: "Install HRMS" })).toBeInTheDocument();
  });

  it("handles a failed install window without reporting success or reusing the event", async () => {
    const user = userEvent.setup();
    server();
    render(app());
    const native = installEvent();
    native.prompt.mockRejectedValue(new Error("Browser refused"));
    fire(native.event);
    await user.click(await screen.findByRole("button", { name: "Install app" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Could not open/);
    expect(window.localStorage.getItem(INSTALLED)).toBeNull();
    expect(screen.queryByRole("button", { name: "Install app" })).toBeNull();
  });

  it("prioritises installation without stacking it over the notification popup", async () => {
    vi.stubGlobal("PushManager", function PushManager() {});
    vi.stubGlobal("Notification", { permission: "default" });
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { getRegistration: async () => undefined } });
    server("B" + "A".repeat(86));
    render(app());
    await screen.findByRole("dialog", { name: "Turn on notifications" });
    fire(installEvent().event);
    await screen.findByRole("dialog", { name: "Install HRMS" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });
});
