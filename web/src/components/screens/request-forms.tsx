"use client";

// correction_screen.dart and attendance_request_screen.dart: a correction for
// a day, a late-arrival excuse, work from home, comp-off and permission (a few
// hours off). With `editId` each opens filled in and saves over that request.

import Link from "next/link";
import { useRef, useState } from "react";
import { type DayRow, addDays, correctionErrors, correctionInstants, dayLabel, todayIn } from "@/lib/attendance";
import { localHm } from "@/lib/archive";
import { useRpc } from "@/lib/use-rpc";
import { ApiError, newOperationId, rpc } from "@/lib/api";
import { useSession } from "@/lib/session";
import { EXPENSE_FOR, type RequestDetail, currentPayload, payloadText } from "@/lib/requests";
import { acceptAttr, fileError, sizeLabel, uploadFile } from "@/lib/files";
import { Glyph } from "../glyphs";
import { Art, Banner, Button, ErrorState, LoadingState, PageTitle, SectionCard, TextField, cx } from "../ui";

/** Same operation id across retries after a network error (idempotent save),
 * a new one once the server has answered. */
function useOperation() {
  const ref = useRef<string | null>(null);
  return {
    get: () => (ref.current ??= newOperationId()),
    settle: (e?: unknown) => {
      if (!(e instanceof ApiError && e.isNetwork)) ref.current = null;
    },
  };
}

/** The request being changed, once it has loaded. */
interface Editing {
  id: string;
  version: number;
  text: (key: string) => string;
  payload: Record<string, unknown>;
}

/** Loads the request to change, then draws the form with its values. */
function WithRequest({ editId, title, children }: { editId?: string; title: string; children: (edit?: Editing) => React.ReactNode }) {
  const q = useRpc<RequestDetail>(editId ? "get_my_request" : null, { p_request_id: editId });
  if (!editId) return <>{children()}</>;
  const back = `/requests/${editId}`;
  if (q.error) return <><PageTitle title={title} back={back} /><ErrorState message={q.error.message || "Could not load this request."} onRetry={() => void q.mutate()} /></>;
  if (!q.data) return <><PageTitle title={title} back={back} /><LoadingState /></>;
  const p = currentPayload(q.data);
  return <>{children({ id: editId, version: q.data.version, text: (k) => payloadText(p, k) ?? "", payload: p })}</>;
}

const hm = (iso: string, tz: string) => (iso ? localHm(iso, tz) : "");

function Done({ title, body, date }: { title: string; body: string; date?: string }) {
  return (
    <SectionCard className="bg-success-soft">
      <div role="status">
        <p className="text-title-md font-semibold text-success">{title}</p>
        <p className="mt-1 text-body-md text-text">{body}</p>
      </div>
      <div className="mt-3 flex gap-4">
        <Link href="/leave?tab=history" className="inline-flex min-h-12 items-center font-semibold text-primary">
          My requests
        </Link>
        {date && (
          <Link href={`/attendance/${date}`} className="inline-flex min-h-12 items-center font-semibold text-primary">
            Back to the day
          </Link>
        )}
      </div>
    </SectionCard>
  );
}

function ReasonField({ value, onChange, error, label = "Reason" }: { value: string; onChange: (v: string) => void; error?: string; label?: string }) {
  return (
    <div>
      <label htmlFor="reason" className="mb-1.5 block text-body-md font-medium text-text-secondary">
        {label}
      </label>
      <textarea
        id="reason"
        value={value}
        maxLength={500}
        rows={4}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? "reason-err" : undefined}
        className={`w-full rounded-input border bg-white px-4 py-3 text-body-lg outline-none focus:outline-[1.6px] focus:outline-primary ${error ? "border-error" : "border-rim"}`}
      />
      {error && (
        <p id="reason-err" className="mt-1 text-body-sm text-error">
          {error}
        </p>
      )}
    </div>
  );
}

export function CorrectionForm({ editId, ...rest }: { initialDate?: string; fix?: "out"; now?: Date; editId?: string }) {
  return (
    <WithRequest editId={editId} title="Fix a punch">
      {(edit) => <Correction {...rest} edit={edit} />}
    </WithRequest>
  );
}

function Correction({ initialDate, fix, now = new Date(), edit }: { initialDate?: string; fix?: "out"; now?: Date; edit?: Editing }) {
  const { context } = useSession();
  const tz = context?.org.timezone ?? "Asia/Kolkata";
  const today = todayIn(tz, now);
  const [date, setDate] = useState(edit?.text("shift_date") || (initialDate ?? today));
  // Forgot to check out: start from the recorded check-in so only the
  // leaving time has to be typed.
  const day = useRpc<{ rows: DayRow[] }>(fix === "out" && initialDate ? "list_my_attendance" : null, { p_from: initialDate, p_to: initialDate });
  const recorded = day.data?.rows.find((r) => r.shift_date === initialDate && r.effective_in_at);
  const prefill = date === initialDate && recorded ? localHm(recorded.effective_in_at, recorded.timezone || tz) : "";
  const [typedIn, setIn] = useState<string | null>(edit ? hm(edit.text("proposed_in_at"), tz) : null);
  const inTime = typedIn ?? prefill;
  const [outTime, setOut] = useState(edit ? hm(edit.text("proposed_out_at"), tz) : "");
  const [reason, setReason] = useState(edit?.text("reason") ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const op = useOperation();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const v = correctionErrors({ date, inTime, outTime, reason }, today);
    setErrors(v);
    setError(null);
    if (Object.keys(v).length) return;
    const { inAt, outAt } = correctionInstants(date, inTime, outTime, tz);
    setBusy(true);
    try {
      await rpc("save_correction_request", {
        p_request_id: edit?.id ?? null,
        p_shift_date: date,
        p_proposed_in_at: inAt,
        p_proposed_out_at: outAt,
        p_reason: reason.trim(),
        p_submit: true,
        p_expected_version: edit?.version ?? null,
        p_operation_key: op.get(),
      });
      op.settle();
      setDone(true);
    } catch (x) {
      op.settle(x);
      if (x instanceof ApiError) {
        setErrors(mapFields(x.fieldErrors));
        setError(x.message);
      } else setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const overnight = inTime && outTime && outTime < inTime;
  return (
    <>
      <PageTitle title="Fix a punch" back={edit ? `/requests/${edit.id}` : initialDate ? `/attendance/${initialDate}` : "/attendance"} />
      <div className="mx-auto flex max-w-xl md:max-w-2xl flex-col gap-4 p-page">
        {done ? (
          <Done title="Correction sent" body={`HR will review your times for ${dayLabel(date)}.`} date={date} />
        ) : (
          <form noValidate onSubmit={submit} className="flex flex-col gap-4">
            {error && <Banner>{error}</Banner>}
            {fix === "out" && <Banner tone="info">{prefill ? `You punched in at ${prefill}. Enter the time you left.` : "Enter the times you came and left."}</Banner>}
            <TextField label="Date" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} error={errors.date} />
            <div className="grid grid-cols-2 gap-3">
              <TextField label="Came in at" type="time" value={inTime} onChange={(e) => setIn(e.target.value)} error={errors.inTime} />
              <TextField
                label="Left at"
                type="time"
                value={outTime}
                onChange={(e) => setOut(e.target.value)}
                error={errors.outTime}
                hint={overnight ? `Next day (${dayLabel(addDays(date, 1))})` : undefined}
              />
            </div>
            <ReasonField value={reason} onChange={setReason} error={errors.reason} />
            <Button type="submit" busy={busy}>
              Send to HR
            </Button>
          </form>
        )}
      </div>
    </>
  );
}

function mapFields(f: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(f)) {
    const key = k === "shift_date" || k === "start_date" ? "date" : k === "proposed_in_at" ? "inTime" : k === "proposed_out_at" ? "outTime" : k === "end_date" ? "endDate" : k;
    out[key] = v;
  }
  return out;
}

type Kind = "wfh" | "late_excuse" | "comp_off";
const TITLE: Record<Kind, string> = { wfh: "Work from home", comp_off: "Comp-off", late_excuse: "Explain late arrival" };

export function AttendanceRequestForm({ editId, ...rest }: { kind: Kind; initialDate?: string; now?: Date; embedded?: boolean; editId?: string }) {
  return (
    <WithRequest editId={editId} title={TITLE[rest.kind]}>
      {(edit) => <AttendanceRequest {...rest} edit={edit} />}
    </WithRequest>
  );
}

function AttendanceRequest({ kind, initialDate, now = new Date(), embedded = false, edit }: { kind: Kind; initialDate?: string; now?: Date; embedded?: boolean; edit?: Editing }) {
  const { context } = useSession();
  const tz = context?.org.timezone ?? "Asia/Kolkata";
  const today = todayIn(tz, now);
  const wfh = kind === "wfh";
  const [from, setFrom] = useState(edit?.text(wfh ? "start_date" : "shift_date") || (initialDate ?? today));
  const [to, setTo] = useState(edit?.text("end_date") || (initialDate ?? today));
  const [reason, setReason] = useState(edit?.text("reason") ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const op = useOperation();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const v: Record<string, string> = {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) v.date = "Choose a date.";
    else if (kind === "comp_off" && from > today) v.date = "Choose a day you have already worked.";
    else if (!wfh && from > today) v.date = "You can only excuse a past or current day.";
    if (wfh && (!/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from)) v.endDate = "The end date must be on or after the start date.";
    if (reason.trim().length < 5) v.reason = "Tell HR why (at least 5 characters).";
    setErrors(v);
    setError(null);
    if (Object.keys(v).length) return;
    setBusy(true);
    try {
      await rpc("save_attendance_request", {
        p_kind: kind,
        p_request_id: edit?.id ?? null,
        p_start_date: from,
        p_end_date: wfh ? to : null,
        p_reason: reason.trim(),
        p_submit: true,
        p_expected_version: edit?.version ?? null,
        p_operation_key: op.get(),
      });
      op.settle();
      setDone(true);
    } catch (x) {
      op.settle(x);
      if (x instanceof ApiError) {
        setErrors(mapFields(x.fieldErrors));
        setError(x.message);
      } else setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {!embedded && <PageTitle title={TITLE[kind]} back={edit ? `/requests/${edit.id}` : initialDate ? `/attendance/${initialDate}` : "/leave"} />}
      <div className="mx-auto flex max-w-xl md:max-w-2xl flex-col gap-4 p-page">
        {done ? (
          <Done title="Request sent" body={kind === "comp_off" ? "Once HR approves it, the comp-off is added to your leave balance." : "HR will review it and you will be notified."} date={wfh ? undefined : from} />
        ) : (
          <form noValidate onSubmit={submit} className="flex flex-col gap-4">
            {error && <Banner>{error}</Banner>}
            {kind === "comp_off" && (
              <Banner tone="info">Worked on a holiday? Ask within 30 days. 6 hours gives a full day off, 3 hours gives half a day.</Banner>
            )}
            {wfh ? (
              <div className="grid grid-cols-2 gap-3">
                <TextField label="From" type="date" value={from} onChange={(e) => (setFrom(e.target.value), to < e.target.value && setTo(e.target.value))} error={errors.date} />
                <TextField label="To" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} error={errors.endDate} />
              </div>
            ) : (
              <TextField label="Date" type="date" value={from} max={today} onChange={(e) => setFrom(e.target.value)} error={errors.date} />
            )}
            <ReasonField value={reason} onChange={setReason} error={errors.reason} />
            <Button type="submit" busy={busy}>
              Send to HR
            </Button>
          </form>
        )}
      </div>
    </>
  );
}

/** Client checks for a permission; the server checks them again against the shift. */
export function permissionErrors(f: { date: string; from: string; to: string; reason: string }): Record<string, string> {
  const e: Record<string, string> = {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) e.date = "Choose a date.";
  if (!/^\d{2}:\d{2}$/.test(f.from)) e.from_time = "Choose the start time.";
  if (!/^\d{2}:\d{2}$/.test(f.to)) e.to_time = "Choose the end time.";
  if (f.reason.trim().length < 3) e.reason = "Tell HR why.";
  return e;
}

/** A few hours off inside a working day: come late, go early or step out. */
export function PermissionForm({ editId, ...rest }: { initialDate?: string; now?: Date; embedded?: boolean; editId?: string }) {
  return (
    <WithRequest editId={editId} title="Permission">
      {(edit) => <Permission {...rest} edit={edit} />}
    </WithRequest>
  );
}

function Permission({ initialDate, now = new Date(), embedded = false, edit }: { initialDate?: string; now?: Date; embedded?: boolean; edit?: Editing }) {
  const { context } = useSession();
  const tz = context?.org.timezone ?? "Asia/Kolkata";
  const [f, setF] = useState({
    date: edit?.text("shift_date") || (initialDate ?? todayIn(tz, now)),
    from: hm(edit?.text("from_at") ?? "", tz),
    to: hm(edit?.text("to_at") ?? "", tz),
    reason: edit?.text("reason") ?? "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const op = useOperation();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const v = permissionErrors(f);
    setErrors(v);
    setError(null);
    if (Object.keys(v).length) return;
    setBusy(true);
    try {
      await rpc("save_permission_request", {
        p_request_id: edit?.id ?? null,
        p_date: f.date,
        p_from_time: f.from,
        p_to_time: f.to,
        p_reason: f.reason.trim(),
        p_expected_version: edit?.version ?? null,
        p_operation_key: op.get(),
      });
      op.settle();
      setDone(true);
    } catch (x) {
      op.settle(x);
      if (x instanceof ApiError) {
        setErrors(x.fieldErrors);
        setError(x.message);
      } else setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {!embedded && <PageTitle title="Permission" back={edit ? `/requests/${edit.id}` : "/leave"} />}
      <div className="mx-auto flex max-w-xl flex-col gap-4 p-page md:max-w-2xl">
        {done ? (
          <Done title="Request sent" body="You will be told when HR approves it." />
        ) : (
          <form noValidate onSubmit={submit} className="flex flex-col gap-4">
            {error && <Banner>{error}</Banner>}
            <p className="text-body-md text-text-secondary">Come late, go early or step out, up to 4 hours in a day. Salary is cut for these hours.</p>
            <TextField label="Date" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} error={errors.date} />
            <div className="grid grid-cols-2 gap-3">
              <TextField label="From" type="time" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} error={errors.from_time} />
              <TextField label="To" type="time" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} error={errors.to_time} />
            </div>
            <ReasonField value={f.reason} onChange={(reason) => setF({ ...f, reason })} error={errors.reason} />
            <Button type="submit" busy={busy}>
              Send to HR
            </Button>
          </form>
        )}
      </div>
    </>
  );
}

/* ───────────────────────── work expense ───────────────────────── */

const MAX_BILLS = 5;
const rupeeText = (v: string) => v.replace(/[₹,\s]/g, "");

export function expenseErrors(f: { amount: string; category: string; date: string; details: string }): Record<string, string> {
  const e: Record<string, string> = {};
  const n = rupeeText(f.amount);
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(n) || Number(n) <= 0) e.amount = "Enter the amount in rupees.";
  if (!f.category) e.category = "Choose what it is for.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) e.spent_on = "Choose a date.";
  if (f.details.trim().length < 3) e.details = "Say what it is for.";
  return e;
}

/** Money spent, or needed, for work. Goes to Admin and never touches salary. */
export function ExpenseForm({ editId, ...rest }: { now?: Date; embedded?: boolean; editId?: string }) {
  return (
    <WithRequest editId={editId} title="Expense">
      {(edit) => <ExpenseFields {...rest} edit={edit} />}
    </WithRequest>
  );
}

/** One chosen bill. `id` is set once it is stored, so a retry does not send it twice. */
interface Bill {
  key: string;
  name: string;
  file?: File;
  id?: string;
}

function ExpenseFields({ now = new Date(), embedded = false, edit }: { now?: Date; embedded?: boolean; edit?: Editing }) {
  const { context } = useSession();
  const tz = context?.org.timezone ?? "Asia/Kolkata";
  const [f, setF] = useState({
    amount: edit ? String(edit.payload.amount ?? "") : "",
    category: edit?.text("category") ?? "",
    date: edit?.text("spent_on") || todayIn(tz, now),
    details: edit?.text("reason") ?? "",
  });
  const [bills, setBills] = useState<Bill[]>(() => (Array.isArray(edit?.payload.files) ? (edit.payload.files as string[]) : []).map((id, i) => ({ key: id, id, name: `Bill ${i + 1}` })));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const op = useOperation();

  const add = (chosen: File[]) => {
    const bad = chosen.map((x) => fileError(x, "correction_attachment")).find(Boolean);
    const good = chosen.filter((x) => !fileError(x, "correction_attachment"));
    const room = MAX_BILLS - bills.length;
    setErrors((e) => ({ ...e, files: bad ?? (good.length > room ? `Add up to ${MAX_BILLS} files.` : "") }));
    setBills((b) => b.concat(good.slice(0, room).map((file) => ({ key: newOperationId(), name: file.name, file }))));
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const v = expenseErrors(f);
    setErrors(v);
    setError(null);
    if (Object.keys(v).length) return;
    setBusy(true);
    try {
      const stored = await Promise.all(bills.map(async (b) => {
        const id = b.id ?? (await uploadFile(b.file!, { cls: "correction_attachment" }));
        if (!b.id) setBills((all) => all.map((x) => (x.key === b.key ? { ...x, id } : x)));
        return id;
      }));
      await rpc("save_expense_request", {
        p_request_id: edit?.id ?? null,
        p_amount: Number(rupeeText(f.amount)),
        p_category: f.category,
        p_spent_on: f.date,
        p_details: f.details.trim(),
        p_files: stored,
        p_expected_version: edit?.version ?? null,
        p_operation_key: op.get(),
      });
      op.settle();
      setDone(true);
    } catch (x) {
      op.settle(x);
      if (x instanceof ApiError) {
        setErrors(x.fieldErrors);
        setError(x.message);
      } else setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {!embedded && <PageTitle title="Expense" back={edit ? `/requests/${edit.id}` : "/leave"} />}
      <div className="mx-auto flex max-w-xl flex-col gap-4 p-page md:max-w-2xl">
        {done ? (
          <Done title="Request sent" body="You will be told when Admin approves it, and again when it is paid." />
        ) : (
          <form noValidate onSubmit={submit} className="flex flex-col gap-5">
            {error && <Banner>{error}</Banner>}
            <TextField label="Amount (₹)" inputMode="decimal" autoComplete="off" placeholder="0" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} error={errors.amount} />
            <fieldset>
              <legend className="mb-2 text-body-md font-medium text-text-secondary">What is it for?</legend>
              <div className="flex flex-wrap gap-2">
                {EXPENSE_FOR.map((x) => (
                  <label key={x.id} className={cx("press inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-4 text-body-md font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-primary", f.category === x.id ? "border-primary bg-primary-soft text-primary" : "border-border bg-surface")}>
                    <input type="radio" name="expense-for" className="sr-only" checked={f.category === x.id} onChange={() => setF({ ...f, category: x.id })} />
                    <Art name={x.art} size={18} /> {x.label}
                  </label>
                ))}
              </div>
              {errors.category && <p className="mt-1 text-body-sm text-error">{errors.category}</p>}
            </fieldset>
            <TextField label="Date" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} error={errors.spent_on} />
            <ReasonField label="Details" value={f.details} onChange={(details) => setF({ ...f, details })} error={errors.details} />
            <div>
              <p className="mb-2 text-body-md font-medium text-text-secondary">Bill, payment screenshot or scanner (if you have it)</p>
              {bills.length > 0 && (
                <ul className="mb-2 flex flex-col gap-2">
                  {bills.map((b) => (
                    <li key={b.key} className="flex min-h-12 items-center gap-3 rounded-row border border-border bg-surface pl-3">
                      <Art name="attach_file" size={18} />
                      <span className="min-w-0 flex-1 truncate text-body-md">{b.name}{b.file ? ` · ${sizeLabel(b.file.size)}` : ""}</span>
                      <button type="button" disabled={busy} onClick={() => setBills((all) => all.filter((x) => x.key !== b.key))} aria-label={`Remove ${b.name}`} className="press grid size-12 place-items-center text-text-secondary">
                        <Glyph name="close" size={18} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {bills.length < MAX_BILLS && (
                <label className="press flex min-h-14 cursor-pointer items-center justify-center gap-2 rounded-row border border-dashed border-rim bg-surface px-4 text-body-md font-semibold text-primary has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-primary">
                  <Art name="camera" size={20} /> {bills.length ? "Add another" : "Add photos or PDF"}
                  <input
                    type="file"
                    multiple
                    aria-label="Add photos or PDF"
                    accept={acceptAttr("correction_attachment")}
                    className="sr-only"
                    onChange={(e) => {
                      const chosen = [...(e.currentTarget.files ?? [])];
                      e.currentTarget.value = "";
                      add(chosen);
                    }}
                  />
                </label>
              )}
              <p className={cx("mt-1.5 text-body-sm", errors.files ? "text-error" : "text-text-secondary")}>{errors.files || `Up to ${MAX_BILLS} files.`}</p>
            </div>
            <Button type="submit" busy={busy}>
              Send to Admin
            </Button>
          </form>
        )}
      </div>
    </>
  );
}
