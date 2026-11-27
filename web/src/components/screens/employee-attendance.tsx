"use client";

import { useState } from "react";
import { clock, dayLabel, dayStatus, duration, sourceLabel, type DayRow } from "@/lib/attendance";
import { useRpc } from "@/lib/use-rpc";
import { EmptyState, ErrorState, LoadingState, PillTabs, StatusChip, cx } from "../ui";

/** Daily attendance for the employee and month selected in their profile. */
export function EmployeeAttendance({ employeeId, from, to, own = false }: { employeeId: string; from: string; to: string; own?: boolean }) {
  const [filter, setFilter] = useState<"all" | "late">("all");
  // Report scope covers other employees; personal records use the owner's API.
  const q = useRpc<{ rows: DayRow[] }>(
    own ? "list_my_attendance" : "get_hours_report_days",
    own ? { p_from: from, p_to: to } : { p_employee_id: employeeId, p_from: from, p_to: to },
    { keepPreviousData: false },
  );
  const all = (q.data?.rows ?? [])
    .filter((r) => r.shift_date >= from && r.shift_date <= to)
    .sort((a, b) => b.shift_date.localeCompare(a.shift_date));
  const late = all.filter((r) => r.is_late);
  const rows = filter === "late" ? late : all;

  return (
    <section aria-label="Daily attendance" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-title-md font-semibold">Daily attendance</h3>
          <p className="text-body-sm text-text-secondary">Punch times follow each day’s shift time zone.</p>
        </div>
        {q.data && (
          <PillTabs
            label="Attendance filter"
            tabs={[
              { id: "all", label: `All days (${all.length})` },
              { id: "late", label: `Late arrivals (${late.length})` },
            ]}
            value={filter}
            onChange={setFilter}
          />
        )}
      </div>
      {q.error ? (
        <ErrorState message={q.error.message || "Could not load daily attendance."} onRetry={() => void q.mutate()} />
      ) : !q.data ? (
        <LoadingState label="Loading daily attendance" />
      ) : rows.length === 0 ? (
        <EmptyState
          art={filter === "late" ? "check_circle" : "event_note"}
          title={filter === "late" ? "No late arrivals" : "No attendance records"}
          body={filter === "late" ? "There are no late arrivals in this month’s records." : "There are no scheduled attendance days for this employee in this period."}
        />
      ) : (
        <ul aria-label="Daily attendance records" className="flex flex-col gap-2">
          {rows.map((row) => <AttendanceRecord key={row.shift_date} row={row} />)}
        </ul>
      )}
    </section>
  );
}

function AttendanceRecord({ row }: { row: DayRow }) {
  // Outside work and WFH receive shift-time credit without a physical punch.
  const hasPunches = row.effective_source !== "wfh" && row.effective_source !== "outside";
  const isOpen = row.session_state === "open" && !!row.effective_in_at && !row.effective_out_at;
  const lateBy = row.is_late ? (row.late_seconds > 0 && row.late_seconds < 60 ? "<1m" : duration(row.late_seconds)) : "—";

  return (
    <li
      aria-label={dayLabel(row.shift_date)}
      className={cx(
        "grid gap-3 rounded-row border border-border p-4 sm:grid-cols-[minmax(150px,1fr)_3fr] sm:items-center sm:gap-5",
        row.is_late && !row.late_excused ? "bg-warning-soft" : "bg-surface",
      )}
    >
      <div className="flex items-start justify-between gap-2 sm:flex-col">
        <div>
          <p className="font-semibold">{dayLabel(row.shift_date)}</p>
          {hasPunches && row.effective_in_at && <p className="mt-0.5 text-[12px] text-text-secondary">{sourceLabel(row.effective_source)}</p>}
        </div>
        <StatusChip {...dayStatus(row)} />
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <RecordValue label="Punch in" value={hasPunches ? clock(row.effective_in_at, row.timezone) : "—"} />
        <RecordValue label="Punch out" value={!hasPunches ? "—" : isOpen ? "Still in" : clock(row.effective_out_at, row.timezone)} />
        <RecordValue label="Worked" value={duration(row.credited_seconds)} />
        <div>
          <dt className="text-body-sm text-text-secondary">Late by</dt>
          <dd className={cx("font-semibold", row.is_late && !row.late_excused && "text-warning")}>
            {lateBy}
            {row.is_late && row.late_excused && <span className="mt-0.5 block text-[12px] font-medium text-success">Excused</span>}
          </dd>
        </div>
      </dl>
    </li>
  );
}

function RecordValue({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-body-sm text-text-secondary">{label}</dt>
      <dd className="font-semibold">{value}</dd>
    </div>
  );
}
