"use client";

import { useState } from "react";
import { clock, dayLabel, dayStatus, duration, leaveNote, sourceLabel, type DayRow } from "@/lib/attendance";
import { useRpc } from "@/lib/use-rpc";
import { Banner, Button, EmptyState, ErrorState, LoadingState, PillTabs, StatusChip, cx } from "../ui";
import { DaySheet, RecordLeaveSheet, RemoveLeaveSheet } from "./hr-edit";

/** Daily attendance for the employee and month selected in their profile. */
/** `edit`: HR and Admin may change a day, add leave or take it back. */
export function EmployeeAttendance({ employeeId, from, to, own = false, edit }: { employeeId: string; from: string; to: string; own?: boolean; edit?: { today: string; onChanged: () => void } }) {
  const [sheet, setSheet] = useState<{ kind: "day" | "leave" | "unleave"; row: DayRow } | "leave" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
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

  const saved = (text: string) => async () => {
    setSheet(null);
    setNotice(text);
    edit?.onChanged();
    await q.mutate();
  };

  return (
    <section aria-label="Daily attendance" className="flex flex-col gap-3">
      {notice && <Banner tone="success">{notice}</Banner>}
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
        {edit && (
          <Button variant="outlined" onClick={() => setSheet("leave")}>
            Add leave
          </Button>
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
          {rows.map((row) => (
            <AttendanceRecord key={row.shift_date} row={row} onChange={edit ? (kind) => setSheet({ kind, row }) : undefined} />
          ))}
        </ul>
      )}
      {edit && sheet === "leave" && <RecordLeaveSheet employeeId={employeeId} day={edit.today} onClose={() => setSheet(null)} onSaved={saved("Leave saved.")} />}
      {edit && sheet && sheet !== "leave" && sheet.kind === "day" && <DaySheet employeeId={employeeId} row={sheet.row} today={edit.today} onClose={() => setSheet(null)} onSaved={saved(`${dayLabel(sheet.row.shift_date)} changed.`)} />}
      {edit && sheet && sheet !== "leave" && sheet.kind === "leave" && <RecordLeaveSheet employeeId={employeeId} day={sheet.row.shift_date} onClose={() => setSheet(null)} onSaved={saved("Leave saved.")} />}
      {edit && sheet && sheet !== "leave" && sheet.kind === "unleave" && sheet.row.leave_request && (
        <RemoveLeaveSheet id={sheet.row.leave_request.id} name={sheet.row.leave_request.name} onClose={() => setSheet(null)} onSaved={saved("Leave removed.")} />
      )}
    </section>
  );
}

function AttendanceRecord({ row, onChange }: { row: DayRow; onChange?: (kind: "day" | "leave" | "unleave") => void }) {
  const onLeave = row.leave_request?.state === "approved";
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
          {leaveNote(row) && <p className="mt-0.5 text-[12px] text-text-secondary">{leaveNote(row)}</p>}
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
        {onChange && (
          <div className="col-span-full -mb-2 flex flex-wrap gap-1">
            {row.status !== "leave" && (
              <Button variant="text" className="-ml-3" onClick={() => onChange("day")} aria-label={`Change times on ${dayLabel(row.shift_date)}`}>
                Change times
              </Button>
            )}
            {onLeave ? (
              <Button variant="text" className={row.status === "leave" ? "-ml-3" : ""} onClick={() => onChange("unleave")} aria-label={`Remove leave on ${dayLabel(row.shift_date)}`}>
                Remove leave
              </Button>
            ) : (
              row.status === "absent" && (
                <Button variant="text" onClick={() => onChange("leave")} aria-label={`Mark leave on ${dayLabel(row.shift_date)}`}>
                  Mark as leave
                </Button>
              )
            )}
          </div>
        )}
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
