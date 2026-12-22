"use client";

// Session gate (router.dart redirect): splash while loading, retry when the
// API is unreachable, and phase-based redirects everywhere else.

import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { useSession } from "@/lib/session";
import { redirectFor } from "@/lib/routing";
import { AppShell } from "./shell";
import { Art, Button, Logo, Spinner } from "./ui";

export function Gate({ children }: { children: React.ReactNode }) {
  const { phase, refresh } = useSession();
  const path = usePathname();
  const router = useRouter();
  const target = redirectFor(phase, path);

  useEffect(() => {
    if (target) router.replace(target);
  }, [target, router]);

  if (path === "/offline") return <>{children}</>;
  if (phase === "loading" || target) return <Splash />;
  if (phase === "unreachable") {
    return (
      <main className="grid min-h-dvh place-items-center p-8 text-center">
        <div className="grid max-w-sm place-items-center gap-4">
          <span className="grid size-24 place-items-center rounded-full bg-primary-soft">
            <Art name="cloud_off" size={44} />
          </span>
          <h1 className="display text-[32px]">Can&apos;t reach HRMS</h1>
          <p className="text-body-md text-text-secondary">Check your connection. The server may also be waking up — try again in a few seconds.</p>
          <Button onClick={() => void refresh()}>Try again</Button>
        </div>
      </main>
    );
  }
  return phase === "ready" ? <AppShell>{children}</AppShell> : <>{children}</>;
}

export function Splash() {
  return (
    <main className="grid min-h-dvh place-items-center" aria-busy="true">
      <div className="grid place-items-center gap-6 text-primary">
        <Logo size={96} />
        <Spinner size={28} />
        <span className="sr-only">Loading HRMS</span>
      </div>
    </main>
  );
}
