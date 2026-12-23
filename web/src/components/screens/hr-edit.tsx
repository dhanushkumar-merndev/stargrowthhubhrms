"use client";

// What HR and Admin change for a person: photo, bank account, a day's times,
// leave, and money added to or cut from a month. The database checks who may
// do it (HR never for themselves) and keeps a record of every change.

import { useEffect, useRef, useState } from "react";
import { rpc } from "@/lib/api";
import { type DayRow, dayLabel } from "@/lib/attendance";
import { fileError, shrinkPhoto, uploadFile } from "@/lib/files";
import type { LeaveType } from "@/lib/leave";
import { SLOT_LABEL } from "@/lib/leave";
import { type BankForm, type Salary, bankErrors, maskAccount, parseAmount } from "@/lib/people";
import { useRpc } from "@/lib/use-rpc";
import { FilePicker } from "../files";
import { type Saved, Select, SheetForm, useAction } from "../forms";
import { Banner, Button, SectionCard, Sheet, TextArea, TextField } from "../ui";

const msg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/** "09:58" in the shift's time zone, for a time field; "" when there is none. */
export function timeField(iso: string | null | undefined, tz: string): string {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: tz });
}

/* ───────────────────────── Photo ───────────────────────── */

export function PhotoSheet({ employeeId, onClose, onSaved }: { employeeId: string } & Saved) {
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const last = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (last.current) URL.revokeObjectURL(last.current);
    },
    [],
  );
  const choose = (next: File | null, validation: string | null) => {
    setFile(next);
    setProblem(validation);
    setError(null);
    if (last.current) URL.revokeObjectURL(last.current);
    last.current = next && !validation ? URL.createObjectURL(next) : null;
    setPreview(last.current);
  };
  const save = async () => {
    if (busy || problem) return;
    if (!file) return setProblem("Choose a photo.");
    setBusy(true);
    setError(null);
    try {
      await saveAvatar(employeeId, file);
      await onSaved();
    } catch (x) {
      setError(msg(x, "Could not save the photo."));
      setBusy(false);
    }
  };
  return (
    <Sheet title="Profile photo" onClose={onClose}>
      <div className="flex flex-col gap-4">
        {error && <Banner>{error}</Banner>}
        {preview && file && !problem && (
          // eslint-disable-next-line @next/next/no-img-element -- local preview
          <img src={preview} alt="New photo preview" className="mx-auto size-40 rounded-full object-cover" />
        )}
        <FilePicker label="Photo" cls="avatar" file={file} error={problem} hint="JPG, PNG or WebP. A square photo looks best." onChange={choose} />
        <Button busy={busy} disabled={!file || !!problem} onClick={save}>
          Save photo
        </Button>
      </div>
    </Sheet>
  );
}

/** Uploads a photo and makes it the person's picture. */
export async function saveAvatar(employeeId: string, photo: File) {
  const small = await shrinkPhoto(photo);
  const bad = fileError(small, "avatar");
  if (bad) throw new Error(bad);
  const id = await uploadFile(small, { cls: "avatar", ownerEmployeeId: employeeId });
  await rpc("publish_document", { p_file_version_id: id });
}

/* ───────────────────────── Bank account ───────────────────────── */

export const EMPTY_BANK: BankForm = { bank_name: "", account_holder: "", account_number: "", confirm_number: "", ifsc: "", reason: "" };

export function BankFields({ f, set, errors }: { f: BankForm; set: (f: BankForm) => void; errors: Partial<Record<string, string>> }) {
  return (
    <>
      <TextField label="Bank name" value={f.bank_name} onChange={(e) => set({ ...f, bank_name: e.target.value })} error={errors.bank_name} autoComplete="off" />
      <TextField label="Name on the account" value={f.account_holder} onChange={(e) => set({ ...f, account_holder: e.target.value })} error={errors.account_holder} autoComplete="off" />
      <TextField label="Account number" inputMode="numeric" value={f.account_number} onChange={(e) => set({ ...f, account_number: e.target.value })} error={errors.account_number} autoComplete="off" />
      <TextField label="Account number again" inputMode="numeric" value={f.confirm_number} onChange={(e) => set({ ...f, confirm_number: e.target.value })} error={errors.confirm_number} autoComplete="off" />
      <TextField label="IFSC" value={f.ifsc} onChange={(e) => set({ ...f, ifsc: e.target.value.toUpperCase() })} error={errors.ifsc} autoComplete="off" maxLength={11} />
    </>
  );
}

/** What the server takes: digits only, IFSC in capitals. */
export const bankPayload = (f: BankForm) => ({
  bank_name: f.bank_name.trim(),
  account_holder: f.account_holder.trim(),
  account_number: f.account_number.replace(/\s/g, ""),
  ifsc: f.ifsc.replace(/\s/g, "").toUpperCase(),
});

export function BankSheet({ employeeId, s, onClose, onSaved }: { employeeId: string; s: Salary } & Saved) {
  const p = s.profile;
  const [f, setF] = useState<BankForm>({ ...EMPTY_BANK, bank_name: p?.bank_name ?? "", account_holder: p?.account_holder ?? "", ifsc: p?.ifsc ?? "" });
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const a = useAction();
  return (
    <SheetForm
      title="Bank account"
      submit="Save"
      busy={a.busy}
      error={a.error}
      onClose={onClose}
      onSubmit={() => {
        const e = bankErrors(f, false);
        setErrors(e);
        if (Object.keys(e).length) return;
        const b = bankPayload(f);
        void a.run(async () => {
          await rpc("set_employee_bank", { p_employee_id: employeeId, p_bank_name: b.bank_name, p_account_holder: b.account_holder, p_account_number: b.account_number, p_ifsc: b.ifsc });
          await onSaved();
        }, "Could not save the bank account.");
      }}
    >
      {p?.account_last4 && <p className="text-body-md text-text-secondary">Now: {maskAccount(p.account_last4)}. Enter the full number again.</p>}
      <BankFields f={f} set={setF} errors={{ ...a.fields, ...errors }} />
    </SheetForm>
  );
}

/* ───────────────────────── A day's times ───────────────────────── */

export function DaySheet({ employeeId, row, today, onClose, onSaved }: { employeeId: string; row: DayRow; today: string } & Saved) {
  const machine = row.effective_source !== "wfh" && row.effective_source !== "outside";
  const [inTime, setIn] = useState(machine ? timeField(row.effective_in_at, row.timezone) : "");
  const [outTime, setOut] = useState(machine ? timeField(row.effective_out_at, row.timezone) : "");
  const [reason, setReason] = useState("");
  const a = useAction();
  const corrected = row.effective_source === "manual" || row.effective_source === "mixed";
  const send = (i: string, o: string) => {
    if (reason.trim().length < 3) return a.setError("Give a reason.");
    if (i && !o && row.shift_date < today) return a.setError("Enter the punch-out time.");
    void a.run(async () => {
      await rpc("set_attendance_day", { p_employee_id: employeeId, p_date: row.shift_date, p_in_time: i || null, p_out_time: o || null, p_reason: reason.trim() });
      await onSaved();
    }, "Could not change this day.");
  };
  return (
    <SheetForm title={`Change ${dayLabel(row.shift_date)}`} submit="Save" busy={a.busy} error={a.error} onClose={onClose} onSubmit={() => (inTime ? send(inTime, outTime) : a.setError("Enter the punch-in time."))}>
      <div className="grid grid-cols-2 gap-3">
        <TextField label="Punch in" type="time" value={inTime} onChange={(e) => setIn(e.target.value)} error={a.fields.in_time} />
        <TextField label="Punch out" type="time" value={outTime} onChange={(e) => setOut(e.target.value)} error={a.fields.out_time} />
      </div>
      <TextArea label="Reason" value={reason} onChange={setReason} maxLength={300} error={a.fields.reason} />
      {corrected && (
        <Button type="button" variant="text" disabled={a.busy} onClick={() => send("", "")}>
          Bring back the machine times
        </Button>
      )}
    </SheetForm>
  );
}

/* ───────────────────────── Leave ───────────────────────── */

export function RecordLeaveSheet({ employeeId, day, onClose, onSaved }: { employeeId: string; day: string } & Saved) {
  const types = useRpc<LeaveType[]>("list_leave_types", { p_include_inactive: false });
  const [type, setType] = useState("");
  const [start, setStart] = useState(day);
  const [end, setEnd] = useState(day);
  const [half, setHalf] = useState("");
  const [reason, setReason] = useState("");
  const a = useAction();
  return (
    <SheetForm
      title="Add leave"
      submit="Save leave"
      busy={a.busy}
      error={a.error}
      onClose={onClose}
      onSubmit={() => {
        if (!type) return a.setError("Choose the kind of leave.");
        if (!start || (!half && end < start)) return a.setError("Check the dates.");
        if (reason.trim().length < 3) return a.setError("Give a reason.");
        void a.run(async () => {
          await rpc("record_leave", { p_employee_id: employeeId, p_leave_type_id: type, p_start_date: start, p_end_date: half ? start : end, p_half: half || null, p_reason: reason.trim() });
          await onSaved();
        }, "Could not save the leave.");
      }}
    >
      <Select label="Kind of leave" value={type} onChange={setType} options={(types.data ?? []).map((t) => ({ value: t.id, label: t.name }))} placeholder="Choose" error={a.fields.leave_type_id} />
      <Select label="How long" value={half} onChange={setHalf} options={[{ value: "", label: "Full day" }, { value: "AM", label: `Half day · ${SLOT_LABEL.AM}` }, { value: "PM", label: `Half day · ${SLOT_LABEL.PM}` }]} />
      <div className={half ? "" : "grid grid-cols-2 gap-3"}>
        <TextField label={half ? "Date" : "From"} type="date" value={start} onChange={(e) => (setStart(e.target.value), end < e.target.value && setEnd(e.target.value))} error={a.fields.start_date} />
        {!half && <TextField label="To" type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} error={a.fields.end_date} />}
      </div>
      <TextArea label="Reason" value={reason} onChange={setReason} maxLength={500} />
      <p className="text-body-sm text-text-secondary">It counts as approved straight away and is taken from the balance.</p>
    </SheetForm>
  );
}

export function RemoveLeaveSheet({ id, name, onClose, onSaved }: { id: string; name: string } & Saved) {
  const [reason, setReason] = useState("");
  const a = useAction();
  return (
    <SheetForm
      title={`Remove ${name.toLowerCase()}?`}
      submit="Remove leave"
      busy={a.busy}
      error={a.error}
      onClose={onClose}
      onSubmit={() => {
        if (reason.trim().length < 3) return a.setError("Give a reason.");
        void a.run(async () => {
          await rpc("remove_leave", { p_request_id: id, p_reason: reason.trim() });
          await onSaved();
        }, "Could not remove the leave.");
      }}
    >
      <p className="text-body-md">All days of this request are taken back and returned to the balance.</p>
      <TextArea label="Reason" value={reason} onChange={setReason} maxLength={500} />
    </SheetForm>
  );
}

/* ───────────────────────── Money added or cut ───────────────────────── */

export function AdjustPaySheet({ employeeId, month, monthLabel, onClose, onSaved }: { employeeId: string; month: string; monthLabel: string } & Saved) {
  const [kind, setKind] = useState("add");
  const [label, setLabel] = useState("");
  const [amount, setAmount] = useState("");
  const a = useAction();
  return (
    <SheetForm
      title={`Add or cut · ${monthLabel}`}
      submit="Save"
      busy={a.busy}
      error={a.error}
      onClose={onClose}
      onSubmit={() => {
        const n = parseAmount(amount);
        if (label.trim().length < 2) return a.setError("Say what it is for, like Bonus.");
        if (n == null || Number(n) <= 0) return a.setError("Enter an amount, like 1500.");
        void a.run(async () => {
          await rpc("save_pay_adjustment", { p_employee_id: employeeId, p_month: month, p_label: label.trim(), p_amount: kind === "cut" ? -Number(n) : Number(n) });
          await onSaved();
        }, "Could not save.");
      }}
    >
      <Select label="What" value={kind} onChange={setKind} options={[{ value: "add", label: "Add to the pay" }, { value: "cut", label: "Cut from the pay" }]} />
      <TextField label="For" value={label} maxLength={80} placeholder={kind === "cut" ? "Advance" : "Bonus"} onChange={(e) => setLabel(e.target.value)} error={a.fields.label} />
      <TextField label="Amount (₹)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={a.fields.amount} />
    </SheetForm>
  );
}

/** Payroll: what a late arrival costs, for the whole company. */
export function LateRuleCard({ onSaved }: { onSaved: () => void }) {
  const q = useRpc<{ late_rule: string; can_edit: boolean }>("get_pay_rules", {});
  const a = useAction();
  if (!q.data?.can_edit) return null;
  return (
    <SectionCard>
      {a.error && <Banner>{a.error}</Banner>}
      <Select
        label="When someone comes late"
        value={q.data.late_rule}
        onChange={(v) =>
          void a.run(async () => {
            await rpc("save_pay_rules", { p_late_rule: v });
            await q.mutate();
            onSaved();
          }, "Could not save.")
        }
        options={[
          { value: "four_lates_half", label: "Cut half a day for every 4 late days" },
          { value: "time", label: "Cut only the time missed" },
          { value: "four_lates", label: "Cut 1 day for every 4 late days" },
          { value: "none", label: "No cut" },
        ]}
      />
      <p className="mt-1.5 text-body-sm text-text-secondary">Counts from this month. Earlier months stay as they were.</p>
    </SectionCard>
  );
}
