"use client";

// HR and Admin mark a half day for someone: the first half or the second half
// of a working day. The person is expected only for the other half, and half a
// day's salary is cut. Taking it back keeps a record of who did it.

import { useState } from "react";
import { ApiError, rpc } from "@/lib/api";
import { dayLabel, todayIn } from "@/lib/attendance";
import type { EmployeeRow } from "@/lib/people";
import { caps } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { useRpc } from "@/lib/use-rpc";
import { Banner, Button, EmptyState, ErrorState, LoadingState, PageTitle, SectionCard, TextArea, TextField, cx } from "../ui";
import { EmployeePicker } from "./payroll";

export interface HalfDay {
  id: string;
  date: string;
  half: "first" | "second";
  reason: string;
  employee: { id: string; code: string; name: string };
  marked_by: string;
  created_at: string;
}

interface MyHalfDay {
  id: string;
  date: string;
  half: "first" | "second";
  reason: string;
  marked_by: string | null;
}

/** On the person's own day: HR marked a half day, so only the other half is expected. */
export function HalfDayNotice({ date }: { date: string }) {
  const q = useRpc<MyHalfDay | null>("get_my_half_day", { p_date: date });
  const h = q.data;
  if (!h) return null;
  const works = h.half === "first" ? "afternoon" : "morning";
  return (
    <Banner tone="info">
      <strong>Half day: {halfLabel(h.half).toLowerCase()} is off.</strong> You are expected in the {works} only. Half a day&apos;s salary is cut.
      {h.marked_by ? ` Marked by ${h.marked_by}.` : ""} {h.reason}
    </Banner>
  );
}

export const HALF_OPTIONS = [
  { id: "first", label: "Morning shift", hint: "Off in the morning; works in the afternoon" },
  { id: "second", label: "Afternoon shift", hint: "Off in the afternoon; works in the morning" },
] as const;

const halfLabel = (h: string) => (h === "first" ? "Morning shift" : "Afternoon shift");
const msg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/** More tools → Half days. */
export function HalfDaysPage() {
  const { context } = useSession();
  return (
    <>
      <PageTitle title="Half days" back="/home" />
      <div className="mx-auto max-w-xl px-page pb-10 md:max-w-3xl">{caps(context).isHrOrAdmin ? <HalfDays /> : <EmptyState art="lock" title="Only HR or Admin can mark half days" />}</div>
    </>
  );
}

export function HalfDays({ now = new Date() }: { now?: Date }) {
  const { context } = useSession();
  const today = todayIn(context?.org.timezone ?? "Asia/Kolkata", now);
  const list = useRpc<HalfDay[]>("list_half_days", {});
  const [person, setPerson] = useState<EmployeeRow | null>(null);
  const [date, setDate] = useState(today);
  const [half, setHalf] = useState<"first" | "second" | "">("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const v: Record<string, string> = {};
    if (!person) v.person = "Choose the employee.";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) v.date = "Choose the day.";
    if (!half) v.half = "Choose the morning or the afternoon shift.";
    if (reason.trim().length < 5) v.reason = "Give a reason (at least 5 characters).";
    setErrors(v);
    setError(null);
    setNotice(null);
    if (Object.keys(v).length || !person || !half) return;
    setBusy(true);
    try {
      await rpc("mark_half_day", { p_employee_id: person.id, p_date: date, p_half: half, p_reason: reason.trim() });
      setNotice(`${halfLabel(half)} on ${dayLabel(date)} marked for ${person.name}. They have been told.`);
      setHalf("");
      setReason("");
      setPerson(null);
      void list.mutate();
    } catch (x) {
      if (x instanceof ApiError) {
        setErrors({ date: x.fieldErrors.date ?? "", half: x.fieldErrors.half ?? "", reason: x.fieldErrors.reason ?? "" });
        setError(x.message);
      } else setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (h: HalfDay) => {
    setError(null);
    setNotice(null);
    try {
      await rpc("remove_half_day", { p_id: h.id, p_reason: null });
      setNotice(`Half day for ${h.employee.name} on ${dayLabel(h.date)} removed.`);
      void list.mutate();
    } catch (x) {
      setError(msg(x, "Could not remove it."));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {notice && <Banner tone="success">{notice}</Banner>}
      {error && <Banner>{error}</Banner>}
      <SectionCard>
        <form noValidate onSubmit={submit} aria-label="Mark a half day" className="flex flex-col gap-4">
          <h2 className="text-title-md font-semibold">Mark a half day</h2>
          <div>
            <EmployeePicker value={person} onChange={setPerson} excludeId={context?.employee.id} />
            {errors.person && <p className="mt-1 text-body-sm text-error">{errors.person}</p>}
          </div>
          <TextField label="Day" type="date" value={date} onChange={(e) => setDate(e.target.value)} error={errors.date} />
          <fieldset>
            <legend className="mb-1.5 text-body-md font-medium text-text-secondary">Which half is off</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {HALF_OPTIONS.map((o) => (
                <label key={o.id} className={cx("flex min-h-14 cursor-pointer items-start gap-3 rounded-card border p-3", half === o.id ? "border-primary bg-primary/5" : "border-border bg-surface")}>
                  <input type="radio" name="half" value={o.id} checked={half === o.id} onChange={() => setHalf(o.id)} className="mt-1" />
                  <span>
                    <span className="block font-semibold">{o.label}</span>
                    <span className="block text-body-sm text-text-secondary">{o.hint}</span>
                  </span>
                </label>
              ))}
            </div>
            {errors.half && <p className="mt-1 text-body-sm text-error">{errors.half}</p>}
          </fieldset>
          <TextArea label="Reason" value={reason} onChange={setReason} error={errors.reason} maxLength={300} rows={3} />
          <Button type="submit" busy={busy}>
            Mark half day
          </Button>
        </form>
      </SectionCard>

      <section aria-label="Half days marked" className="flex flex-col gap-2">
        <h2 className="text-title-md font-semibold">Recently marked</h2>
        {list.error ? (
          <ErrorState message={msg(list.error, "Could not load half days.")} onRetry={() => list.mutate()} />
        ) : !list.data ? (
          <LoadingState />
        ) : list.data.length === 0 ? (
          <EmptyState art="schedule" title="No half days marked" />
        ) : (
          <ul className="flex flex-col gap-2">
            {list.data.map((h) => (
              <li key={h.id} className="flex items-center gap-3 panel p-4 sm:p-card">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">
                    {h.employee.name} · {h.employee.code}
                  </p>
                  <p className="text-body-md text-text-secondary">
                    {dayLabel(h.date)} · {halfLabel(h.half)} · by {h.marked_by}
                  </p>
                  <p className="truncate text-body-sm text-text-secondary">{h.reason}</p>
                </div>
                <Button variant="text" onClick={() => void remove(h)} aria-label={`Remove half day for ${h.employee.name} on ${dayLabel(h.date)}`}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
