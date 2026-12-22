"use client";

// Phones: three links and the menu within thumb reach. Tablets and desktops use
// the sidebar.

import Link from "next/link";
import { usePathname } from "next/navigation";
import { activeHref, quickFor } from "@/lib/nav";
import type { Caps } from "@/lib/roles";
import { Glyph } from "./glyphs";
import { Art, cx } from "./ui";

export function NavBar({ caps, reviews = 0, menu = false, onMenu }: { caps: Pick<Caps, "canReview">; reviews?: number; menu?: boolean; onMenu?: () => void }) {
  const path = usePathname();
  const links = quickFor(caps);
  const on = activeHref(path, links);
  return (
    <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-lg md:hidden print:hidden">
      <div className="mx-auto grid h-[66px] max-w-xl grid-cols-4">
        {links.map((t) => {
          const active = t.href === on;
          const n = t.badge ? reviews : 0;
          return (
            <Link
              key={t.href}
              href={t.href}
              prefetch
              aria-current={active ? "page" : undefined}
              className={cx("press relative flex flex-col items-center justify-center gap-1 text-[12px] font-medium", active ? "text-primary" : "text-text-secondary")}
            >
              <span aria-hidden className={cx("absolute inset-x-[28%] top-0 h-[3px] rounded-b bg-primary transition-transform duration-200", active ? "scale-x-100" : "scale-x-0")} />
              <Art name={t.art} size={22} className="text-current" />
              {t.label}
              {n > 0 && <NavBadge n={n} className="absolute right-[18%] top-1.5" />}
            </Link>
          );
        })}
        <button type="button" aria-label="Open menu" aria-expanded={menu} onClick={onMenu} className="press flex flex-col items-center justify-center gap-1 text-[12px] font-medium text-text-secondary">
          <Glyph name="menu" size={22} />
          Menu
        </button>
      </div>
    </nav>
  );
}

export function NavBadge({ n, className }: { n: number; className?: string }) {
  return (
    <span aria-label={`${n} waiting`} className={cx("min-w-5 rounded-full bg-primary px-1.5 text-center text-[11px] font-semibold leading-5 text-white", className)}>
      {n > 99 ? "99+" : n}
    </span>
  );
}
