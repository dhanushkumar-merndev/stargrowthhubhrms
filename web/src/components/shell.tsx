"use client";

// Signed-in frame. Desktop: a full sidebar. Tablet: the same links as an icon
// rail. Phone: a top bar with a slide-out menu, and four links at the bottom.

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { activeHref, navFor, type NavLink } from "@/lib/nav";
import { roleLabel } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { useRpc } from "@/lib/use-rpc";
import { Glyph } from "./glyphs";
import { NavBadge, NavBar } from "./nav-bar";
import { BellBadge, useUnread } from "./screens/notifications";
import { Art, Avatar, Logo, cx } from "./ui";

/** Pages that stay full-bleed (printing, the password step). */
export function bareFrame(path: string): boolean {
  return path === "/password-change" || path === "/login" || path === "/offline" || path.endsWith("/print") || path.includes("/print/");
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  if (bareFrame(path)) return <>{children}</>;
  return <Frame path={path}>{children}</Frame>;
}

function Frame({ path, children }: { path: string; children: React.ReactNode }) {
  const { caps } = useSession();
  // The path the menu was opened on: moving to another page closes it.
  const [menuOn, setMenuOn] = useState<string | null>(null);
  const menu = menuOn === path;
  const reviews = useRpc<{ pending_reviews: number }>(caps.canReview ? "get_home_summary" : null).data?.pending_reviews ?? 0;
  const close = () => setMenuOn(null);
  return (
    <div className="md:pl-20 lg:pl-64">
      <nav aria-label="Sidebar" className="fixed inset-y-0 left-0 z-30 hidden w-20 flex-col overflow-y-auto border-r border-border bg-surface pt-[env(safe-area-inset-top)] md:flex lg:w-64 print:hidden">
        <Brand className="justify-center px-3 pb-6 pt-5 lg:justify-start lg:px-6" compact />
        <Links path={path} reviews={reviews} rail />
        <Me rail />
      </nav>
      {menu && <Drawer path={path} reviews={reviews} onClose={close} />}
      <div inert={menu}>
        <TopBar path={path} onMenu={() => setMenuOn(path)} menu={menu} />
        <div key={path} className="page rise min-h-[calc(100dvh-68px)] pb-[calc(90px+env(safe-area-inset-bottom))] md:pb-12">
          {children}
        </div>
        <NavBar caps={caps} reviews={reviews} />
      </div>
    </div>
  );
}

function Brand({ className, compact }: { className?: string; compact?: boolean }) {
  const { context } = useSession();
  return (
    <Link href="/home" aria-label="HRMS home" className={cx("flex min-w-0 items-center gap-2.5", className)}>
      <Logo size={40} />
      <span className={cx("min-w-0", compact && "hidden lg:block")}>
        <span className="block text-[19px] font-bold leading-tight tracking-[-0.03em]">HRMS</span>
        <span className="block truncate text-[12px] leading-tight text-text-secondary">{context?.org.name}</span>
      </span>
    </Link>
  );
}

function TopBar({ path, onMenu, menu }: { path: string; onMenu: () => void; menu: boolean }) {
  const { context, caps } = useSession();
  const unread = useUnread();
  const { workspace, admin } = navFor(caps);
  const links = [...workspace, ...admin];
  const here = links.find((l) => l.href === activeHref(path, links))?.label ?? (path.startsWith("/action") ? "Actions" : null);
  const name = context?.employee.name ?? "";
  return (
    <div className="sticky top-0 z-20 border-b border-border bg-background/90 pt-[env(safe-area-inset-top)] backdrop-blur-lg print:hidden">
      <div className="mx-auto flex h-[62px] max-w-[1240px] items-center gap-1 px-page md:h-[68px] md:px-8">
        <Brand className="mr-auto md:hidden" />
        <p className="mr-auto hidden min-w-0 items-center gap-2 text-body-md md:flex">
          <span className="truncate text-text-secondary">{context?.org.name}</span>
          {here && (
            <>
              <Glyph name="chevron_right" size={16} className="shrink-0 text-text-secondary" />
              <span className="font-medium">{here}</span>
            </>
          )}
        </p>
        <Link href="/notifications" aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} className="press relative grid size-11 place-items-center rounded-full hover:bg-sunken">
          <Art name="notifications" size={22} className="text-text" />
          <BellBadge count={unread} />
        </Link>
        <Link href="/profile" aria-label="My profile" className="press grid size-11 place-items-center rounded-full hover:bg-sunken">
          <Avatar name={name} size={36} />
        </Link>
        <button type="button" aria-label="Open menu" aria-expanded={menu} onClick={onMenu} className="press grid size-11 place-items-center rounded-full md:hidden">
          <Glyph name="menu" size={26} />
        </button>
      </div>
    </div>
  );
}

function Links({ path, reviews, rail }: { path: string; reviews: number; rail?: boolean }) {
  const { caps } = useSession();
  const { workspace, admin } = navFor(caps);
  const on = activeHref(path, [...workspace, ...admin]);
  const more: NavLink = { href: "/action", label: caps.isHrOrAdmin ? "All actions" : "More actions", art: "grid_view" };
  const list = (title: string, links: NavLink[]) => (
    <>
      <p className={cx("mb-2 px-3 text-[12px] font-medium uppercase tracking-[0.08em] text-text-secondary", rail && "hidden lg:block")}>{title}</p>
      <ul aria-label={title} className="flex flex-col gap-0.5">
        {links.map((l) => (
          <li key={l.href}>
            <Link
              href={l.href}
              title={rail ? l.label : undefined}
              aria-current={l.href === on || (l === more && path === "/action") ? "page" : undefined}
              className={cx(
                "press relative flex min-h-11 items-center gap-3.5 rounded-button px-3 text-[15px] font-medium text-text hover:bg-sunken",
                "aria-[current=page]:bg-primary-soft aria-[current=page]:font-semibold aria-[current=page]:text-primary",
                rail && "max-lg:flex-col max-lg:justify-center max-lg:gap-1 max-lg:px-1 max-lg:py-2 max-lg:text-center max-lg:text-[11px] max-lg:leading-tight",
              )}
            >
              <Art name={l.art} size={21} className="text-current" />
              <span className="min-w-0 lg:flex-1">{l.label}</span>
              {l.badge && reviews > 0 && <NavBadge n={reviews} className={cx(!rail && "ml-auto", rail && "max-lg:absolute max-lg:right-1 max-lg:top-1")} />}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
  return (
    <div className={cx("px-3", rail && "max-lg:px-1.5")}>
      {list("My workspace", admin.length ? workspace : [...workspace, more])}
      {admin.length > 0 && (
        <>
          <hr className="mx-2 my-4 border-border" />
          {list("Administration", [...admin, more])}
        </>
      )}
    </div>
  );
}

function Me({ rail }: { rail?: boolean }) {
  const { context } = useSession();
  return (
    <div className={cx("sticky bottom-0 mt-auto bg-surface px-3 pb-[calc(12px+env(safe-area-inset-bottom))] pt-3", rail && "max-lg:hidden")}>
      <Link href="/settings" className="press flex min-h-14 items-center gap-3 border-t border-border px-2 pt-3">
        <Avatar name={context?.employee.name} size={38} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body-md font-semibold">{context?.employee.name}</span>
          <span className="block text-[12px] text-text-secondary">{roleLabel(context?.role ?? "employee")} · Settings</span>
        </span>
        <Glyph name="chevron_right" size={18} className="text-text-secondary" />
      </Link>
    </div>
  );
}

function Drawer({ path, reviews, onClose }: { path: string; reviews: number; onClose: () => void }) {
  const first = useRef<HTMLButtonElement>(null);
  const done = useRef(onClose);
  useEffect(() => {
    done.current = onClose;
  }, [onClose]);
  useEffect(() => {
    first.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => e.key === "Escape" && done.current();
    const wide = window.matchMedia?.("(min-width: 768px)");
    const widened = () => wide?.matches && done.current();
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", key);
    wide?.addEventListener("change", widened);
    return () => {
      document.body.style.overflow = before;
      document.removeEventListener("keydown", key);
      wide?.removeEventListener("change", widened);
    };
  }, []);
  return (
    <div className="fixed inset-0 z-50 md:hidden">
      <button type="button" aria-label="Close navigation" tabIndex={-1} onClick={onClose} className="appear absolute inset-0 bg-[#2b1a17]/45 backdrop-blur-[5px]" />
      <nav aria-label="Menu" className="slide-in absolute inset-y-0 right-0 flex w-[min(345px,88vw)] flex-col overflow-y-auto overscroll-contain border-l border-rim bg-surface pt-[env(safe-area-inset-top)]">
        <div className="mb-3 flex items-center justify-between py-3 pl-5 pr-3">
          <Brand />
          <button ref={first} type="button" aria-label="Close menu" onClick={onClose} className="press grid size-11 place-items-center rounded-full bg-sunken">
            <Glyph name="close" size={20} />
          </button>
        </div>
        <Links path={path} reviews={reviews} />
        <Me />
      </nav>
    </div>
  );
}
