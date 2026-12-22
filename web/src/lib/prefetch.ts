// Home's data is asked for at the same moment as the session check instead of
// after it, which saves a full trip to the server on every start. The answers
// are held in memory for a few seconds, used once, and dropped at sign-out.
// Nothing is drawn from them until the server has confirmed the session.

import { rpc } from "./api";

const TTL_MS = 10_000;
const HOME = ["get_home_summary", "get_dashboard"];
/** Set after a confirmed session, so signed-out visitors make no extra calls. */
const KNOWN = "hrms.signed-in";

const held = new Map<string, { at: number; answer: Promise<unknown> }>();
const keyOf = (name: string, args?: Record<string, unknown>) => `${name}:${JSON.stringify(args ?? {})}`;

export function prefetchHome() {
  for (const name of HOME) {
    const key = keyOf(name);
    const answer = rpc<unknown>(name, {});
    held.set(key, { at: Date.now(), answer });
    // A failed early call is forgotten: the page asks again and shows its own error.
    answer.catch(() => held.get(key)?.answer === answer && held.delete(key));
  }
}

/** The early answer for this call, once, if it is still fresh. */
export function takePrefetched<T>(name: string, args?: Record<string, unknown>): Promise<T> | null {
  const key = keyOf(name, args);
  const hit = held.get(key);
  if (!hit) return null;
  held.delete(key);
  return Date.now() - hit.at < TTL_MS ? (hit.answer as Promise<T>) : null;
}

export const dropPrefetched = () => held.clear();

export function setKnown(on: boolean) {
  try {
    if (on) window.localStorage.setItem(KNOWN, "1");
    else window.localStorage.removeItem(KNOWN);
  } catch {
    /* private mode: Home simply loads after the session check */
  }
}

export function opensOnHome(): boolean {
  try {
    return window.localStorage.getItem(KNOWN) === "1" && ["/", "/home"].includes(window.location.pathname);
  } catch {
    return false;
  }
}
