# HRMS installation prompt

**Goal:** Offer installation while visiting HRMS in a browser, hide the offer in the installed app or after a known installation, and push the verified change to the existing Git repository.

**Approach:** Capture `beforeinstallprompt` at the root before sign-in completes. Show the existing sheet UI with a real Install app action only when that event is available. On iPhone/iPad, show Safari Home Screen instructions. Keep one app-level popup visible at a time, with installation taking priority over notifications.

**Scope:** Existing React/Next.js and browser APIs; no dependencies or server changes. Use the current manifest and service worker. Keep printing, offline, password-change and policy-review flows free of installation popups.

## Behavior

- Detect installed display modes and iOS `navigator.standalone`; react to display-mode changes and `appinstalled`.
- Remember a known installation in local storage and hide the offer across visits/tabs. A new browser installability event supersedes a stale remembered installation after uninstalling.
- Not now/Close dismiss for the current browser visit only. Never report a dismissal or failure as installation.
- Capture the native event once, invoke it from a user click, and discard it after use. Handle browser errors and blocked storage without crashing.
- Do not show an inactive native Install button in browsers that have not offered installation.
- On iOS, the installation sheet replaces the existing notification-related Home Screen instructions until HRMS runs as an installed app.

## Implementation and verification

1. Add root-provider tests covering native installation, installed detection, iPhone/iPad instructions, dismissal/revisit, event timing, blocked storage, failure, and notification-popup priority. Confirm they fail before implementation.
2. Add `web/src/components/install-prompt.tsx`; mount its coordinator in Providers and remove the duplicate notification mount from AppShell.
3. Run focused tests, all frontend tests, lint and TypeScript checks. Verify desktop/mobile sheets and installed suppression in a browser using simulated installation events/display modes.
4. Review, commit, sync with the remote if needed, and push `main` as requested.

**Browser API references:** [MDN installation event](https://developer.mozilla.org/en-US/docs/Web/API/Window/beforeinstallprompt_event), [web.dev installation detection](https://web.dev/learn/pwa/detection).

**Browser limitation:** A regular Safari tab cannot reliably query whether a Home Screen app was installed elsewhere. Suppress the offer for installations known to this browser and whenever running in app mode; do not claim an unsupported cross-browser installation check.

**Verified:** All 751 frontend tests, ESLint and TypeScript checks passed. Browser checks passed for desktop/mobile layout, one-use installation actions, remembered installation, visit dismissal, installed display modes, iPhone instructions and popup priority, with no page errors. Native installation events and installed display modes were simulated in isolated browser contexts; no app was installed on the user's device.
