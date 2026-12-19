"use client";

// Screen state that belongs in the address bar: the selected tab of a menu,
// the page of a long list. Kept there (with replaceState, so it adds no extra
// history entry) the browser's Back and Forward return to exactly the tab and
// page the person left, on phones and desktops alike.

import { useCallback, useEffect, useState } from "react";

/** The URL with `key` set to `value`, or removed when `value` is null. */
export function withQuery(href: string, key: string, value: string | null): string {
  const url = new URL(href, "http://x");
  if (value === null) url.searchParams.delete(key);
  else url.searchParams.set(key, value);
  const qs = url.searchParams.toString();
  return `${url.pathname}${qs ? `?${qs}` : ""}${url.hash}`;
}

function readQuery(key: string): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get(key);
}

/**
 * A string kept in the `key` query parameter. `initial` is what the page was
 * opened with (from searchParams); `fallback` is used when the parameter is
 * absent and is never written to the URL.
 */
export function useQueryState(key: string, initial: string | null | undefined, fallback: string): [string, (next: string) => void] {
  const [value, setValue] = useState(initial ?? fallback);

  // Back/Forward restores the value from the address bar: when the page is
  // shown again (a router cache may hand back the props it was first opened
  // with) and while it stays open.
  useEffect(() => {
    const inUrl = readQuery(key);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the address bar is an outside source read once on mount
    if (inUrl !== null) setValue(inUrl);
    const sync = () => setValue(readQuery(key) ?? fallback);
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, [key, fallback]);

  const set = useCallback(
    (next: string) => {
      setValue(next);
      const href = withQuery(window.location.pathname + window.location.search + window.location.hash, key, next === fallback ? null : next);
      window.history.replaceState(window.history.state, "", href);
    },
    [key, fallback],
  );
  return [value, set];
}

/** A zero-based page number kept in `?page=` (shown 1-based in the URL). */
export function usePageState(initial?: string | null): [number, (page: number) => void] {
  const [raw, setRaw] = useQueryState("page", initial, "1");
  const n = Number.parseInt(raw, 10);
  const page = Number.isFinite(n) && n > 0 ? n - 1 : 0;
  const set = useCallback((p: number) => setRaw(String(Math.max(0, p) + 1)), [setRaw]);
  return [page, set];
}
