"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { currentEnv } from "@/lib/push";
import { useSession } from "@/lib/session";
import { NotificationPrompt } from "./notification-prompt";
import { bareFrame } from "./shell";
import { Art, Banner, Button, Sheet } from "./ui";

interface InstallEvent extends Event {
  prompt: () => Promise<unknown>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const INSTALLED = "hrms.pwa-installed.v1";
const SNOOZED = "hrms.pwa-install.snoozed";
const APP_MODE = "(display-mode: standalone), (display-mode: minimal-ui), (display-mode: fullscreen), (display-mode: window-controls-overlay)";
const subscribeHydration = () => () => {};

function readFlag(kind: "localStorage" | "sessionStorage", key: string): boolean {
  try { return window[kind].getItem(key) === "1"; } catch { return false; }
}

function writeFlag(kind: "localStorage" | "sessionStorage", key: string, value: boolean) {
  try {
    if (value) window[kind].setItem(key, "1");
    else window[kind].removeItem(key);
  } catch { /* The prompt still works when storage is blocked. */ }
}

/** Mounted before sign-in so early browser install events are retained. */
export function BrowserPrompts() {
  const { phase } = useSession();
  const path = usePathname();
  const appPage = phase === "ready" && !bareFrame(path);
  return (
    <InstallPrompt enabled={path === "/login" || appPage}>
      {appPage && <NotificationPrompt />}
    </InstallPrompt>
  );
}

function InstallPrompt({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const hydrated = useSyncExternalStore(subscribeHydration, () => true, () => false);
  const [deferred, setDeferred] = useState<InstallEvent | null>(null);
  const [installed, setInstalled] = useState(() => readFlag("localStorage", INSTALLED));
  const [hidden, setHidden] = useState(() => readFlag("sessionStorage", SNOOZED));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ios = hydrated && currentEnv().ios;
  const inAppMode = hydrated && (!!window.matchMedia?.(APP_MODE).matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);

  const markInstalled = useCallback(() => {
    writeFlag("localStorage", INSTALLED, true);
    setInstalled(true);
    setDeferred(null);
    setError(null);
  }, []);

  useEffect(() => {
    const mode = window.matchMedia?.(APP_MODE);
    const inApp = () => !!mode?.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    const updateMode = () => {
      if (inApp()) markInstalled();
      else setInstalled(readFlag("localStorage", INSTALLED));
    };
    const offer = (event: Event) => {
      if (typeof (event as InstallEvent).prompt !== "function") return;
      event.preventDefault();
      if (inApp()) return;
      // A fresh offer proves installation is available again after uninstall.
      writeFlag("localStorage", INSTALLED, false);
      setInstalled(false);
      setError(null);
      setDeferred(event as InstallEvent);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== INSTALLED) return;
      if (event.newValue === "1") markInstalled();
      else updateMode();
    };
    if (inApp()) writeFlag("localStorage", INSTALLED, true);
    window.addEventListener("beforeinstallprompt", offer);
    window.addEventListener("appinstalled", markInstalled);
    window.addEventListener("storage", onStorage);
    mode?.addEventListener?.("change", updateMode);
    return () => {
      window.removeEventListener("beforeinstallprompt", offer);
      window.removeEventListener("appinstalled", markInstalled);
      window.removeEventListener("storage", onStorage);
      mode?.removeEventListener?.("change", updateMode);
    };
  }, [markInstalled]);

  const later = () => {
    writeFlag("sessionStorage", SNOOZED, true);
    setHidden(true);
  };

  async function install() {
    if (!deferred || busy) return;
    const event = deferred;
    setDeferred(null); // The browser event can only be used once.
    setBusy(true);
    setError(null);
    try {
      await event.prompt(); // Keep this call in the user's click handler.
      const choice = await event.userChoice;
      if (choice.outcome === "accepted") markInstalled();
      else later();
    } catch {
      setError("Could not open the install window. Reload HRMS or use your browser’s install menu.");
    } finally {
      setBusy(false);
    }
  }

  if (!hydrated) return null;
  const visible = enabled && !inAppMode && !installed && !hidden && (deferred || ios || busy || error);
  if (!visible) {
    // Push needs the iOS Home Screen app; don't repeat its install guide here.
    return ios && !inAppMode ? null : <>{children}</>;
  }

  return (
    <Sheet title="Install HRMS" onClose={later}>
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-4">
          <Art name="smartphone" size={56} />
          <p className="text-body-md text-text-secondary">Open HRMS from your Home Screen or desktop. Keep attendance, leave, payslips and requests one tap away.</p>
        </div>
        {ios && !deferred && (
          <ol className="flex list-decimal flex-col gap-2 pl-6 text-body-md">
            <li>Open this page in Safari.</li>
            <li>Tap Share, then Add to Home Screen.</li>
            <li>Tap Add, then open HRMS from your Home Screen.</li>
          </ol>
        )}
        {error && <Banner>{error}</Banner>}
        <div className="flex flex-col gap-2">
          {(deferred || busy) && <Button busy={busy} onClick={() => void install()}>Install app</Button>}
          <Button variant="text" onClick={later}>Not now</Button>
        </div>
      </div>
    </Sheet>
  );
}
