# Employee attendance dashboard implementation plan

**Goal:** Show each employee's daily punches and every late arrival inside Employees → employee → Attendance, and verify the employee Files empty-state illustration.

**Architecture:** Extend the existing monthly attendance view. Reuse `get_month_summary` for totals and `get_hours_report_days` for other employees' daily records (`list_my_attendance` for the signed-in HR/Admin's own profile); keep their loading and error states independent. Reuse existing SVGs, components, timezone formatting and server-enforced report access.

**Tech stack:** Existing Next.js/React, Tailwind, SWR, Vitest and Testing Library. No new dependencies or backend changes.

**Scope:** Preserve the Details landing tab and existing HR/Admin access. Show a selected month's records through today, with previous-month navigation. Salary figures retain their existing permission check.

## Deliverable

- Four overview cards: days worked, hours worked, total late arrivals (including excused), and absence.
- Daily records showing date, attendance status, punch in/out, worked time, late duration and excused status. Use shift timezones. Mark missing punches clearly.
- All days / Late arrivals filters. Include excused and in-progress lates. Display sub-minute lateness as less than one minute.
- Do not present synthetic WFH/outside-work times as actual punches; retain the attendance credit and work-mode label.
- Fetch daily records alongside summary data. Do not display a previous month's/employee's cached records under a new heading.
- Responsive daily rows, loading, empty, error and retry states.
- The employee Files tab displays the shipped documents illustration via the shared artwork fix.
- Ruling: Use the personal attendance endpoint for self profiles because report scope intentionally excludes the signed-in actor.

## Implementation

1. Add focused tests in `web/test/employee-attendance.test.tsx` for daily times, excused/unexcused lates, filters, month and employee changes, timezone handling, missing punches, work modes, errors and empty records. Run them against the current implementation and confirm failure.
2. Create `web/src/components/screens/employee-attendance.tsx` for the daily data query and responsive record list.
3. Update `web/src/components/screens/employee-month.tsx` with the overview cards, daily component and existing deduction/pay detail. Prevent stale summary data across months.
4. Update the existing employee attendance fixtures for the daily query; retain their salary and month-navigation assertions.
5. Run focused tests, all frontend tests, lint, TypeScript and `git diff --check`.
6. Verify a populated employee Attendance dashboard and empty Files tab in a real browser on desktop and mobile, using isolated API fixtures and the actual local app/assets. Check filtering, previous month, images and browser errors.
7. Obtain an independent review and resolve material findings before completion.

## Verification ledger

- Investigation: existing report endpoint provides the needed daily rows, punch sources, lateness and excused flags; no database migration is required.
- Files investigation: employee documents use the same `DocumentList` / `Art` path covered by the prior shared SVG fix.
