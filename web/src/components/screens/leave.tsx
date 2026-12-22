"use client";

// leave_screen.dart (balances) and leave_apply_screen.dart (apply or edit with
// a live server preview).

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, newOperationId, rpc } from "@/lib/api";
import { dayLabel, todayIn } from "@/lib/attendance";
import {
  type Balances,
  type LeaveType,
  type Preview,
  type Slot,
  balanceAfter,
  balancesOn,
  daysLabel,
  halfDayType,
  leaveYearOf,
  leaveFormErrors,
  mapLeaveFields,
  needsCertificate,
  normalizeSlots,
  shortNotice,
  slotOptions,
} from "@/lib/leave";
import { type RequestDetail, currentPayload, requestDates, requestTitle, stateOf } from "@/lib/requests";
import { caps } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { useRpc } from "@/lib/use-rpc";
import { type FileClass, uploadFile } from "@/lib/files";
import { FilePicker } from "../files";
import { Glyph } from "../glyphs";
import { Banner, Button, EmptyState, ErrorState, LoadingState, PageTitle, SectionCard, StatusChip, TextArea, TextField, cx } from "../ui";

const msg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/* ───────────────────────── Balances ───────────────────────── */

/** "2026", or "Apr 2026 – Mar 2027" when the leave year does not start in January. */
export function leaveYearLabel(year: number, startMonth = 1): string {
  if (startMonth === 1) return String(year);
  const mon = (m: number) => new Date(Date.UTC(2000, m - 1, 1)).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" });
  return `${mon(startMonth)} ${year} – ${mon(startMonth - 1)} ${year + 1}`;
}

const plainDays = (units: number | null | undefined) => {
  const d = (units ?? 0) / 2;
  return String(d);
};

export function LeaveBalances() {
  const [year, setYear] = useState<number | null>(null);
  const bal = useRpc<Balances>("get_leave_balances", { p_leave_year: year });
  const shown = bal.data?.leave_year ?? year;

  return (
      <div className="flex flex-col gap-3">
        {shown != null && (
          <div className="flex items-center">
            <button type="button" onClick={() => setYear(shown - 1)} aria-label="Previous leave year" className="grid size-12 place-items-center rounded-full">
              <Glyph name="chevron_right" className="rotate-180" />
            </button>
            <p className="flex-1 text-center text-title-md font-medium" aria-live="polite">
              Leave year {leaveYearLabel(shown, bal.data?.leave_year_start_month)}
            </p>
            <button type="button" onClick={() => setYear(shown + 1)} aria-label="Next leave year" className="grid size-12 place-items-center rounded-full">
              <Glyph name="chevron_right" />
            </button>
          </div>
        )}
        {bal.error ? (
          <ErrorState message={msg(bal.error, "Could not load balances.")} onRetry={() => bal.mutate()} />
        ) : !bal.data ? (
          <LoadingState />
        ) : bal.data.balances.length === 0 ? (
          <EmptyState art="beach" title="No leave types yet" body="Your Admin has not published leave types for this organisation." />
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2" aria-label="Balances">
            {bal.data.balances.map((b) => (
              <li key={b.leave_type.id}>
                <SectionCard className="bg-leave-card">
                  <div className="flex items-center gap-2">
                    <p className="flex-1 text-title-md font-medium">{b.leave_type.name}</p>
                    {b.leave_type.paid ? (
                      <p className="text-leave-action">
                        <span className="text-[28px] font-bold">{b.available_units == null ? "∞" : plainDays(b.available_units)}</span>
                        {" days left"}
                      </p>
                    ) : (
                      <StatusChip label="Unpaid" tone="neutral" />
                    )}
                  </div>
                  {b.leave_type.paid && (
                    <dl className="mt-3 flex">
                      {(
                        [
                          ["Allocated", b.allocated_units],
                          ["Used", b.used_units],
                          ["Pending", b.reserved_units],
                          ...(b.expired_units > 0 ? ([["Expired", b.expired_units]] as [string, number][]) : []),
                        ] as [string, number][]
                      ).map(([label, units]) => (
                        <div key={label} className="flex-1">
                          <dt className="text-body-sm text-text-secondary">{label}</dt>
                          <dd className="text-[16px] font-semibold">{plainDays(units)}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  {b.monthly && (
                    <p className="mt-2 text-body-sm text-text-secondary">
                      1 day is added each month. Days not taken stay yours until the year ends.
                      {(b.later_units ?? 0) > 0 && ` ${daysLabel(b.later_units)} still to come.`}
                    </p>
                  )}
                </SectionCard>
              </li>
            ))}
          </ul>
        )}
      </div>
  );
}

/* ───────────────────────── Apply / edit ───────────────────────── */

function SlotPicker({ legend, value, options, onChange }: { legend: string; value: Slot; options: { value: Slot; label: string }[]; onChange: (s: Slot) => void }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-body-md font-medium text-text-secondary">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <label
            key={o.value}
            className={cx(
              "inline-flex min-h-10 cursor-pointer items-center rounded-[20px] px-4 text-body-md font-semibold",
              value === o.value ? "bg-primary text-white" : "border border-border bg-surface text-text",
            )}
          >
            <input type="radio" className="sr-only" name={legend} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Debounced server preview. Answers are keyed by their inputs, so a late
 * answer for old dates is never shown for new ones. */
function usePreview(typeId: string, start: string, end: string, startSlot: Slot, endSlot: Slot, delay = 300) {
  const [result, setResult] = useState<{ key: string; preview: Preview } | null>(null);
  const ready = !!typeId && /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end) && end >= start;
  const key = ready ? [typeId, start, end, startSlot, endSlot].join("|") : "";
  useEffect(() => {
    if (!key) return;
    let live = true;
    const t = setTimeout(() => {
      rpc<Preview>("preview_leave", { p_leave_type_id: typeId, p_start_date: start, p_end_date: end, p_start_slot: startSlot, p_end_slot: endSlot })
        .then((p) => live && setResult({ key, preview: p }))
        .catch((e) => live && setResult({ key, preview: { valid: false, errors: { start_date: msg(e, "Could not check these dates.") } } }));
    }, delay);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key, typeId, start, end, startSlot, endSlot, delay]);
  const current = key && result?.key === key ? result.preview : null;
  return { preview: current, loading: !!key && !current };
}

/**
 * `initialType`: the kind was already picked from a tile, so the form does not ask again.
 * `half`: the "Half day" tile, one shift of one day.
 */
export function LeaveApply({ editId, initialType, half: halfTile = false, now = new Date(), embedded = false }: { editId?: string; initialType?: string; half?: boolean; now?: Date; embedded?: boolean }) {
  const router = useRouter();
  const { context } = useSession();
  const isAdmin = caps(context).isAdmin;
  const tz = context?.org.timezone ?? "Asia/Kolkata";
  const today = todayIn(tz, now);
  const types = useRpc<LeaveType[]>("list_leave_types", { p_include_inactive: false });
  const existing = useRpc<RequestDetail>(editId ? "get_my_request" : null, { p_request_id: editId });

  const [pickedType, setTypeId] = useState(initialType ?? "");
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [startSlot, setStartSlot] = useState<Slot>(halfTile ? "AM" : "FULL");
  const [endSlot, setEndSlot] = useState<Slot>("FULL");
  const [wasMixed, setWasMixed] = useState(false);
  const [reason, setReason] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [kept, setKept] = useState<string | null>(null);
  const uploaded = useRef<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<RequestDetail | null>(null);
  const loaded = useRef(false);
  const op = useRef<string | null>(null);

  // The balance of the leave's own year, as it is on its first day.
  const thisYear = useRpc<Balances>("get_leave_balances", { p_leave_year: null });
  const leaveYear = thisYear.data && /^\d{4}-\d{2}-\d{2}$/.test(start) ? leaveYearOf(start, thisYear.data.leave_year_start_month) : null;
  const otherYear = useRpc<Balances>(leaveYear != null && leaveYear > thisYear.data!.leave_year ? "get_leave_balances" : null, { p_leave_year: leaveYear });
  const bal = balancesOn(leaveYear != null && leaveYear > thisYear.data!.leave_year ? otherYear.data : thisYear.data, start, today);

  // Fill the form once from the request being edited.
  useEffect(() => {
    const r = existing.data;
    if (!r || loaded.current) return;
    loaded.current = true;
    const p = currentPayload(r);
    setTypeId(String(p.leave_type_id ?? r.leave_type?.id ?? ""));
    setStart(String(p.start_date ?? r.start_date ?? today));
    setEnd(String(p.end_date ?? r.end_date ?? today));
    setStartSlot((p.start_slot as Slot) ?? "FULL");
    setEndSlot((p.end_slot as Slot) ?? "FULL");
    setReason(String(p.reason ?? ""));
    setWasMixed(p.start_date !== p.end_date && [p.start_slot, p.end_slot].some((x) => x === "AM" || x === "PM"));
    setKept(p.attachment_file_version_id ? String(p.attachment_file_version_id) : null);
  }, [existing.data, today]);

  const halfType = halfTile ? halfDayType(types.data ?? [], bal) : undefined;
  const typeId = halfTile ? (halfType?.id ?? "") : pickedType;
  const type = types.data?.find((t) => t.id === typeId);
  const single = start === end;
  const datesOk = /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end) && !Number.isNaN(Date.parse(start)) && !Number.isNaN(Date.parse(end)) && end >= start;
  const halfDay = type?.half_day_allowed ?? true;
  const slots = normalizeSlots(startSlot, endSlot, single, halfDay);
  const half = halfDay && single && startSlot !== "FULL";
  const mixed = halfDay && !single && (wasMixed || slots.start !== "FULL" || slots.end !== "FULL");
  const medical = type?.attachment_class === "medical";
  // Half days have their own tile; only medical leave asks here as well.
  const askLength = halfDay && !mixed && !halfTile && (!initialType || medical);
  const proof = needsCertificate(type);
  const { preview, loading } = usePreview(typeId, start, end, slots.start, slots.end);
  const balance = bal?.balances.find((b) => b.leave_type.id === typeId);
  const after = type?.paid ? balanceAfter(balance?.available_units, preview?.units) : null;
  const previewErrors = useMemo(() => Object.values(preview?.errors ?? {}), [preview]);
  const editable = !existing.data || ["draft", "submitted", "returned"].includes(existing.data.state);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const v = leaveFormErrors({ typeId, start, end, reason, hasAttachment: !!file || !!kept }, type, today);
    setErrors(v);
    setError(null);
    if (Object.keys(v).length || fileProblem) return;
    setBusy(true);
    op.current ??= newOperationId();
    try {
      if (file && !uploaded.current) uploaded.current = await uploadFile(file, { cls: attachmentClass(type) });
      const r = await rpc<RequestDetail>("save_leave_request", {
        p_request_id: editId ?? null,
        p_leave_type_id: typeId,
        p_start_date: start,
        p_end_date: end,
        p_start_slot: slots.start,
        p_end_slot: single ? slots.start : slots.end,
        p_reason: reason.trim(),
        p_attachment_file_version_id: file ? uploaded.current : kept,
        p_submit: true,
        p_expected_version: existing.data?.version ?? null,
        p_operation_key: op.current,
      });
      op.current = null;
      setDone(r);
    } catch (x) {
      if (!(x instanceof ApiError && x.isNetwork)) op.current = null;
      if (x instanceof ApiError) {
        setErrors(mapLeaveFields(x.fieldErrors));
        setError(x.code === "STALE_VERSION" ? "This request changed since you opened it. Reload to see the latest version." : x.message);
      } else setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const title = editId ? "Edit leave" : "Apply for leave";
  if (editId && existing.error) {
    return (
      <>
        <PageTitle title={title} back="/requests" />
        <ErrorState message={msg(existing.error, "Could not load this request.")} onRetry={() => existing.mutate()} />
      </>
    );
  }
  return (
    <>
      {!embedded && <PageTitle title={title} back={editId ? `/requests/${editId}` : "/leave"} />}
      <div className="mx-auto flex max-w-xl md:max-w-3xl flex-col gap-4 p-page">
        {done ? (
          <SectionCard className="bg-success-soft">
            <div role="status">
              <p className="text-title-md font-semibold text-success">{done.state === "approved" ? "Leave approved" : editId ? "Changes sent" : "Leave request sent"}</p>
              <p className="mt-1 text-body-md text-text">
                {requestTitle(done)} · {requestDates(done)} · {daysLabel(done.units)}.{" "}
                {done.state === "approved" ? "As Admin, your leave is approved straight away." : "You can edit it until your approver opens it."}
              </p>
            </div>
            <div className="mt-3 flex gap-4">
              <Link href={`/requests/${done.id}`} className="inline-flex min-h-12 items-center font-semibold text-primary">
                View request
              </Link>
              <Link href="/leave" className="inline-flex min-h-12 items-center font-semibold text-primary">
                Leave balance
              </Link>
            </div>
          </SectionCard>
        ) : (editId && !existing.data) || !types.data ? (
          types.error ? <ErrorState message={msg(types.error, "Could not load leave types.")} onRetry={() => types.mutate()} /> : <LoadingState />
        ) : !editable ? (
          <Banner tone="warning">This request can no longer be edited ({stateOf(existing.data!.state).label.toLowerCase()}).</Banner>
        ) : types.data.length === 0 ? (
          <>
            <EmptyState
              art="leave"
              title="No leave types available"
              body={isAdmin ? "Add or activate a leave type before applying for leave." : "Ask your Admin to add or activate a leave type, then open this page again."}
            />
            {isAdmin && (
              <Link href="/admin/leave-policies?tab=types" className="inline-flex min-h-12 items-center justify-center font-semibold text-primary">
                Manage leave types
              </Link>
            )}
          </>
        ) : (
          <form noValidate onSubmit={submit} className="flex flex-col gap-4">
            {error && <Banner>{error}</Banner>}
            {existing.data?.state === "returned" && <Banner tone="warning">Your approver returned this request. Change what they asked for and send it again.</Banner>}
            {!initialType && !halfTile && <div>
              <label htmlFor="leave-type" className="mb-1.5 block text-body-md font-medium text-text-secondary">
                Leave type
              </label>
              <select
                id="leave-type"
                value={typeId}
                onChange={(e) => setTypeId(e.target.value)}
                aria-invalid={errors.leave_type_id ? true : undefined}
                className={cx("min-h-[52px] w-full rounded-input border bg-white px-3.5 text-body-lg", errors.leave_type_id ? "border-error" : "border-rim")}
              >
                <option value="">Choose…</option>
                {types.data.map((t) => {
                  const b = bal?.balances.find((x) => x.leave_type.id === t.id);
                  return (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {t.paid && b?.available_units != null ? ` · ${daysLabel(b.available_units)} left` : t.paid ? "" : " · unpaid"}
                    </option>
                  );
                })}
              </select>
              {errors.leave_type_id && <p className="mt-1 text-body-sm text-error">{errors.leave_type_id}</p>}
            </div>}
            {askLength && (
              <SlotPicker
                legend="How long?"
                value={half ? "AM" : "FULL"}
                options={[
                  { value: "FULL", label: "Full day" },
                  { value: "AM", label: "Half day" },
                ]}
                onChange={(s) => {
                  setStartSlot(s);
                  setEndSlot("FULL");
                  if (s !== "FULL") setEnd(start);
                }}
              />
            )}
            <div className={cx("grid gap-3", !half && "grid-cols-2")}>
              <TextField
                label={half ? "Date" : "From"}
                type="date"
                value={start}
                onChange={(e) => {
                  setStart(e.target.value);
                  if (half || end < e.target.value) setEnd(e.target.value);
                }}
                error={errors.start_date}
              />
              {!half && <TextField label="To" type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} error={errors.end_date} />}
            </div>
            {half && <SlotPicker legend="Which half?" value={slots.start} options={slotOptions(true, "start", true).filter((o) => o.value !== "FULL")} onChange={setStartSlot} />}
            {half && (
              <p className="-mt-1 text-body-sm text-text-secondary">
                {slots.start === "AM" ? "Off in the morning, at work in the afternoon." : "At work in the morning, off in the afternoon."}
                {halfTile && type && (type.paid ? " Uses half a day of your paid leave." : " No paid leave is left, so half a day's salary is cut.")}
              </p>
            )}
            {!medical && !editId && shortNotice(start, today) && <p className="-mt-1 text-body-sm text-text-secondary">For planned leave, please ask 4 days ahead when you can.</p>}
            {medical && <p className="-mt-1 text-body-sm text-text-secondary">You can ask for many days together, up to all 12 of the year. Salary is not cut once HR approves.</p>}
            {type && !type.paid && !halfTile && <p className="-mt-1 text-body-sm text-text-secondary">Salary is cut for these days.</p>}
            {/* Only when an older request mixes full and half days. */}
            {mixed && datesOk && (
              <div className="grid gap-3 sm:grid-cols-2">
                <SlotPicker legend={`First day (${dayLabel(start)})`} value={slots.start} options={slotOptions(false, "start", true)} onChange={setStartSlot} />
                <SlotPicker legend={`Last day (${dayLabel(end)})`} value={slots.end} options={slotOptions(false, "end", true)} onChange={setEndSlot} />
              </div>
            )}
            <TextArea label="Reason" value={reason} onChange={setReason} error={errors.reason} />
            {kept && !file ? (
              <div className="flex items-center justify-between rounded-input border border-rim bg-white px-4 py-3">
                <span className="text-body-md">{medical ? "Medical certificate added" : "Document added"}</span>
                <Button variant="text" type="button" onClick={() => setKept(null)}>
                  Replace
                </Button>
              </div>
            ) : (
              <FilePicker
                label={medical ? "Medical certificate" : proof ? "Supporting document" : "Document (optional)"}
                cls={attachmentClass(type)}
                file={file}
                error={fileProblem ?? errors.attachment}
                hint={medical ? "Photo or PDF of the doctor's certificate. Only HR sees it." : "Photo or PDF, up to 5 MB."}
                onChange={(f, p) => {
                  setFile(f);
                  setFileProblem(p);
                  uploaded.current = null;
                }}
              />
            )}
            {(preview || loading) && (
              <SectionCard className={previewErrors.length ? "bg-error-soft" : "bg-leave-card"}>
                <div aria-live="polite">
                  {loading && !preview ? (
                    <p className="text-body-md text-text-secondary">Checking these dates…</p>
                  ) : previewErrors.length ? (
                    <ul className="list-disc pl-5 text-body-md text-error">
                      {previewErrors.map((m) => (
                        <li key={m}>{m}</li>
                      ))}
                    </ul>
                  ) : preview ? (
                    <>
                      <p className="text-title-md font-semibold">{daysLabel(preview.units)} of leave</p>
                      <p className="text-body-sm text-text-secondary">Holidays and weekly offs are not counted.</p>
                      {after != null && <p className={cx("mt-2 font-semibold", after < 0 ? "text-error" : "text-text")}>Balance after: {daysLabel(after)}</p>}
                      {(preview.attendance_conflicts ?? 0) > 0 && (
                        <p className="mt-2 text-body-md text-warning">You already have attendance on {preview.attendance_conflicts} of these days. HR will need to resolve it before approving.</p>
                      )}
                    </>
                  ) : null}
                </div>
              </SectionCard>
            )}
            <p className="text-body-sm text-text-secondary">
              {isAdmin ? "As Admin, your leave is approved straight away." : "HR will approve it. You can change it until they open it."}
            </p>
            <Button type="submit" busy={busy} disabled={previewErrors.length > 0}>
              {editId ? "Save and send" : "Send request"}
            </Button>
            {editId && (
              <Button type="button" variant="text" onClick={() => router.push(`/requests/${editId}`)}>
                Cancel
              </Button>
            )}
          </form>
        )}
      </div>
    </>
  );
}

/** Which upload class a leave type's document uses. */
export function attachmentClass(type: { attachment_class: string | null } | undefined): FileClass {
  return type?.attachment_class === "medical" ? "medical_attachment" : "leave_attachment";
}
