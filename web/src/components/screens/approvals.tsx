"use client";

// Approvals for HR and Admin. Every request is one card that shows who asks,
// for what, when and why, with its photo or bill, and two buttons: Approve and
// Reject. Approving takes one tap; the card leaves at once and comes back, with
// the reason, if the server refuses. Money and bank changes ask once more.
// The server checks who may decide and that nothing changed since the card was
// drawn (review_request, review_outdoor_punch, review_punch_fix).

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ApiError, rpc } from "@/lib/api";
import { clock, dayLabel } from "@/lib/attendance";
import { fetchFile } from "@/lib/files";
import { SLOT_LABEL, daysLabel } from "@/lib/leave";
import { type OrgStructure, money } from "@/lib/people";
import { ago } from "@/lib/push";
import { type Decision, type RequestDetail, type ReviewFile, type ReviewRow, KIND_ART, QUICK_REASONS, REVIEW_GROUPS, asksToTakeBack, chipOf, confirmsFirst, groupOf, payloadRows, reasonError, requestDates, requestTitle } from "@/lib/requests";
import { caps } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { useQueryState } from "@/lib/url-state";
import { useRpc } from "@/lib/use-rpc";
import { FileViewer } from "../files";
import { Select } from "../forms";
import { Glyph } from "../glyphs";
import { Art, Avatar, Banner, Button, EmptyState, ErrorState, KeyValue, LoadingState, PageTitle, Sheet, StatusChip, TextArea, TextField, cx } from "../ui";
import { Details, FilterButton, Timeline, usePaged } from "./requests";

const msg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
const DIRECT: Record<string, string> = { outdoor: "review_outdoor_punch", punch_fix: "review_punch_fix" };

/** Sends one decision, whatever the request is stored as. */
function sendDecision(r: ReviewRow, decision: Decision, reason: string) {
  const direct = DIRECT[r.kind];
  return direct
    ? rpc(direct, { p_id: r.id, p_approve: decision === "approve", p_note: reason || null })
    : rpc("review_request", { p_request_id: r.id, p_decision: decision, p_reason: reason || null, p_expected_version: r.version });
}

/* ───────────────────────── what a card says ───────────────────────── */

/** The line that matters most: the dates, or the clock times asked for. */
function when(r: ReviewRow, tz: string): string {
  if (r.expense) return `${money(r.expense.amount)} · ${dayLabel(r.expense.spent_on)}`;
  const p = r.payload ?? {};
  const at = (k: string) => (typeof p[k] === "string" ? clock(p[k] as string, tz) : null);
  const day = requestDates(r);
  const span = (a: string | null, b: string | null, inWord: string, outWord: string) => [a && `${inWord} ${a}`, b && `${outWord} ${b}`].filter(Boolean).join(" · ");
  const times =
    r.kind === "permission" ? [at("from_at"), at("to_at")].filter(Boolean).join(" – ")
    : r.kind === "outdoor" ? span(at("punch_in_at"), at("punch_out_at"), "In", "Out")
    : r.kind === "correction" || r.kind === "punch_fix" ? span(at("proposed_in_at"), at("proposed_out_at"), "In", "Out")
    : "";
  return [day, times].filter(Boolean).join(" · ");
}

/** Smaller facts under it. */
function facts(r: ReviewRow): string[] {
  const out: string[] = [];
  if (r.kind === "leave") {
    const slot = r.units === 1 ? r.payload?.start_slot : null;
    out.push(slot === "AM" || slot === "PM" ? `Half day, ${SLOT_LABEL[slot].toLowerCase()}` : daysLabel(r.units));
    if (r.balance_left != null) out.push(`${daysLabel(r.balance_left)} left`);
  }
  if (r.expense) out.push(r.expense.category_label);
  if (r.edited) out.push("Edited after sending");
  return out;
}

/** A picture shows itself once the card is near the screen; a PDF or a medical paper opens on tap. */
function FileTile({ file, title, quiet, onOpen }: { file: ReviewFile; title: string; quiet?: boolean; onOpen: () => void }) {
  const box = useRef<HTMLButtonElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const picture = !quiet && (file.mime ?? "").startsWith("image/");
  useEffect(() => {
    if (!picture) return;
    let live = true;
    let made: string | null = null;
    const load = () =>
      fetchFile(file.id)
        .then((f) => {
          if (!live) return;
          made = URL.createObjectURL(f.blob);
          setUrl(made);
        })
        .catch(() => undefined); // the tile still opens the viewer, which says what is wrong
    let seen: IntersectionObserver | null = null;
    if (typeof IntersectionObserver === "undefined") void load();
    else {
      seen = new IntersectionObserver((e) => {
        if (!e.some((x) => x.isIntersecting)) return;
        seen?.disconnect();
        void load();
      }, { rootMargin: "200px" });
      if (box.current) seen.observe(box.current);
    }
    return () => {
      live = false;
      seen?.disconnect();
      if (made) URL.revokeObjectURL(made);
    };
  }, [file.id, picture]);
  return (
    <button ref={box} type="button" onClick={onOpen} aria-label={`Open ${title}`} className="press relative grid size-[76px] shrink-0 place-items-center overflow-hidden rounded-row border border-border bg-sunken text-text-secondary hover:border-rim">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- blob URL from memory
        <img src={url} alt="" className="size-full object-cover" />
      ) : (
        <span className="grid place-items-center gap-1 text-[11px] font-semibold">
          <Art name={picture ? "image" : quiet ? "medical" : "picture_as_pdf"} size={24} />
          {picture ? "Photo" : quiet ? "Certificate" : "PDF"}
        </span>
      )}
    </button>
  );
}

function Files({ r }: { r: ReviewRow }) {
  const [open, setOpen] = useState<number | null>(null);
  const files = r.files ?? [];
  const name = r.medical ? "medical certificate" : r.kind === "outdoor" ? "photo" : r.kind === "expense" ? "bill" : "file";
  const title = (i: number) => (files.length > 1 ? `${name} ${i + 1}` : name);
  if (!files.length) return r.proof_missing ? <Banner tone="warning">{r.medical ? "No medical certificate was added." : "No document was added."}</Banner> : null;
  return (
    <div className="flex flex-wrap gap-2">
      {files.map((f, i) => (
        <FileTile key={f.id} file={f} title={title(i)} quiet={r.medical} onOpen={() => setOpen(i)} />
      ))}
      {open != null && files[open] && <FileViewer versionId={files[open].id} title={title(open).replace(/^./, (c) => c.toUpperCase())} onClose={() => setOpen(null)} />}
    </div>
  );
}

const hrefOf = (r: ReviewRow) => (r.kind === "outdoor" ? "/attendance/outdoor" : r.kind === "punch_fix" ? "/attendance/fixes" : `/approvals/${r.id}`);

/** One request, with everything needed to decide on it. */
function ApprovalCard({ r, tz, problem, busy, link = true, onApprove, onReject, onPaid }: { r: ReviewRow; tz: string; problem?: string; busy?: boolean; link?: boolean; onApprove: () => void; onReject: () => void; onPaid?: () => void }) {
  const s = chipOf(r);
  const art = KIND_ART[r.kind] ?? { tile: "bg-approvals-card", art: "assignment" };
  const waiting = ["submitted", "under_review", "withdrawal_pending", "cancellation_pending"].includes(r.state);
  const back = asksToTakeBack(r.state);
  const conflicts = back ? 0 : (r.attendance_conflicts ?? 0);
  const title = requestTitle(r);
  const line = when(r, tz);
  const small = facts(r);
  const rows = groupOf(r.kind) === "people_pay" ? payloadRows(r.payload ?? {}, tz) : [];
  const what = `${title.toLowerCase()} for ${r.employee.name}`;
  return (
    <article aria-label={`${r.employee.name}, ${title}`} tabIndex={-1} className="panel rise flex h-full flex-col gap-3.5 p-4 outline-none sm:p-5">
      <header className="flex items-center gap-3">
        <Avatar name={r.employee.name} size={44} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[16px] font-semibold tracking-[-0.01em]">{r.employee.name}</h2>
          <p className="truncate text-body-sm text-text-secondary">{[r.department, r.submitted_at && ago(r.submitted_at)].filter(Boolean).join(" · ")}</p>
        </div>
        {!waiting && <StatusChip label={s.label} tone={s.tone} />}
        {link && (
          <Link href={hrefOf(r)} aria-label={`Details of ${what}`} className="press -mr-2 grid size-10 shrink-0 place-items-center rounded-full text-text-secondary hover:bg-sunken">
            <Glyph name="chevron_right" size={20} />
          </Link>
        )}
      </header>

      <div className="flex items-start gap-3 rounded-row bg-background p-3.5">
        <span className={cx("grid size-10 shrink-0 place-items-center rounded-[12px]", art.tile)}>
          <Art name={art.art} size={21} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-body-md text-text-secondary">{title}</p>
          {line && <p className="text-[17px] font-semibold leading-snug tracking-[-0.015em]">{line}</p>}
          {small.length > 0 && <p className="mt-0.5 text-body-md text-text-secondary">{small.join(" · ")}</p>}
          {r.target_employee && r.target_employee.id !== r.employee.id && <p className="text-body-md text-text-secondary">About {r.target_employee.name}</p>}
        </div>
      </div>

      {back && (
        <Banner tone="info">
          {r.state === "cancellation_pending" ? "Wants to cancel this approved leave." : "Wants to take this request back."}
          {r.ask_reason ? ` “${r.ask_reason}”` : ""}
        </Banner>
      )}
      {rows.length > 0 && (
        <div>
          {rows.map((x) => (
            <KeyValue key={x.k} k={x.k} v={x.v} />
          ))}
        </div>
      )}
      {r.reason && <p className="whitespace-pre-line text-[15px] leading-relaxed [overflow-wrap:anywhere]">{r.reason}</p>}
      <Files r={r} />
      {r.place && (
        <a href={`https://www.google.com/maps?q=${r.place.latitude},${r.place.longitude}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 items-center gap-1.5 self-start text-body-md font-semibold text-primary">
          <Art name="location_on" size={18} /> See the place
        </a>
      )}
      {conflicts > 0 && (
        <Banner tone="warning">
          Already has attendance on {conflicts === 1 ? "one of these days" : `${conflicts} of these days`}. Reject it and ask for other dates.
        </Banner>
      )}
      {!waiting && r.decision_note && <p className="text-body-md text-text-secondary">Reason: {r.decision_note}</p>}
      {problem && <Banner>{problem}</Banner>}
      {onPaid && r.expense && r.state === "approved" && !r.expense.paid_at && (
        <Button className="mt-auto" busy={busy} onClick={onPaid} aria-label={`Mark ${money(r.expense.amount)} for ${r.employee.name} as paid`}>
          <Glyph name="check" size={19} /> Mark as paid
        </Button>
      )}

      {waiting &&
        (r.can_decide === false ? (
          <p className="mt-auto flex min-h-12 items-center justify-center rounded-button bg-sunken px-4 text-body-md font-semibold text-text-secondary">Waiting for Admin</p>
        ) : (
          <div className="mt-auto grid grid-cols-2 gap-2.5">
            <Button variant="outlined" disabled={busy} onClick={onReject} aria-label={`Reject ${what}`}>
              Reject
            </Button>
            <Button busy={busy} disabled={conflicts > 0} onClick={onApprove} aria-label={`Approve ${what}`}>
              <Glyph name="check" size={19} /> Approve
            </Button>
          </div>
        ))}
    </article>
  );
}

/* ───────────────────────── deciding ───────────────────────── */

/** Why not, in one tap or a few words. Asking for changes is a choice here, not another button on the card. */
function RejectSheet({ r, initial = "", onClose, onSend }: { r: ReviewRow; initial?: string; onClose: () => void; onSend: (d: Decision, reason: string) => void }) {
  const back = asksToTakeBack(r.state);
  const canReturn = !back && !DIRECT[r.kind];
  const [decision, setDecision] = useState<Decision>("reject");
  const [reason, setReason] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const send = () => {
    const e = reasonError(reason, true) ?? (reason.trim().length < 3 ? "Say why in a few words." : null);
    setErr(e);
    if (!e) onSend(decision, reason.trim());
  };
  return (
    <Sheet title={back ? "Keep the request as it is?" : `Reject ${r.employee.name.split(" ")[0]}'s request`} onClose={onClose}>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        {canReturn && (
          <div role="radiogroup" aria-label="What should happen?" className="grid grid-cols-2 gap-1 rounded-row bg-sunken p-1">
            {([["reject", "Reject"], ["return", "Ask for changes"]] as const).map(([id, label]) => (
              <button key={id} type="button" role="radio" aria-checked={decision === id} onClick={() => setDecision(id)} className={cx("press min-h-11 rounded-[11px] text-body-md font-semibold", decision === id ? "bg-surface text-text shadow-card" : "text-text-secondary")}>
                {label}
              </button>
            ))}
          </div>
        )}
        {!back && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Quick reasons">
            {QUICK_REASONS[groupOf(r.kind)].map((q) => (
              <button key={q} type="button" onClick={() => (setReason(q), setErr(null))} className={cx("press min-h-10 rounded-full border px-3.5 text-body-md font-medium", reason === q ? "border-primary bg-primary-soft text-primary" : "border-border bg-surface")}>
                {q}
              </button>
            ))}
          </div>
        )}
        <TextArea label="Reason" hint={`${r.employee.name.split(" ")[0]} sees this.`} value={reason} onChange={setReason} error={err} rows={3} />
        <Button type="submit" variant={decision === "return" || back ? "filled" : "danger"}>
          {back ? "Keep it" : decision === "return" ? "Ask for changes" : "Reject"}
        </Button>
      </form>
    </Sheet>
  );
}

/** Money and bank changes: one more look before it is final. */
function ConfirmSheet({ r, tz, pay, onClose, onSend }: { r: ReviewRow; tz: string; pay?: boolean; onClose: () => void; onSend: () => void }) {
  const title = r.expense ? `${pay ? "Paid" : "Approve"} ${money(r.expense.amount)} ${pay ? "to" : "for"} ${r.employee.name}?` : `Approve for ${r.employee.name}?`;
  return (
    <Sheet title={title} onClose={onClose}>
      <div className="flex flex-col gap-4">
        {pay && <p className="text-body-md text-text-secondary">{r.employee.name.split(" ")[0]} is told that the money was sent. This cannot be undone.</p>}
        <div>
          <KeyValue k="Request" v={requestTitle(r)} />
          {payloadRows(r.payload ?? {}, tz).map((x) => (
            <KeyValue key={x.k} k={x.k} v={x.v} />
          ))}
        </div>
        <Button onClick={onSend}>{pay ? "Yes, it is paid" : "Yes, approve"}</Button>
      </div>
    </Sheet>
  );
}

/** Which sheet is open for a request, and what each button does. */
function useDeciding(send: (r: ReviewRow, d: Decision, reason: string) => void, tz: string) {
  const [ask, setAsk] = useState<{ r: ReviewRow; what: "reject" | "confirm"; reason?: string } | null>(null);
  const go = (r: ReviewRow, d: Decision, reason = "") => {
    setAsk(null);
    send(r, d, reason);
  };
  return {
    approve: (r: ReviewRow) => (confirmsFirst(r) ? setAsk({ r, what: "confirm" }) : go(r, "approve")),
    reject: (r: ReviewRow, reason?: string) => setAsk({ r, what: "reject", reason }),
    sheet:
      ask?.what === "reject" ? (
        <RejectSheet r={ask.r} initial={ask.reason} onClose={() => setAsk(null)} onSend={(d, reason) => go(ask.r, d, reason)} />
      ) : ask ? (
        <ConfirmSheet r={ask.r} tz={tz} onClose={() => setAsk(null)} onSend={() => go(ask.r, "approve")} />
      ) : null,
  };
}

const DONE_TEXT: Record<Decision, string> = { approve: "Approved", reject: "Rejected", return: "Sent back for changes" };
const doneText = (r: ReviewRow, d: Decision) => `${asksToTakeBack(r.state) && d === "reject" ? "Kept" : DONE_TEXT[d]} · ${r.employee.name}`;

/* ───────────────────────── the page ───────────────────────── */

interface CenterSummary {
  waiting: number;
  /** Approved expenses to pay; only for Admin. */
  to_pay?: { count: number; amount: number } | null;
  by_group?: Record<string, number>;
}
const RESULTS = [
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Not approved" },
  { value: "cancelled", label: "Cancelled" },
  { value: "unpaid", label: "Expenses to pay" },
];
const NO_FILTER = { search: "", from: "", to: "", department: "", result: "" };
type Filter = typeof NO_FILTER;

function FilterSheet({ value, done, onClose, onApply }: { value: Filter; done: boolean; onClose: () => void; onApply: (f: Filter) => void }) {
  const [f, setF] = useState(value);
  const structure = useRpc<OrgStructure>("list_org_structure", {});
  const set = (k: keyof Filter) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const badRange = Boolean(f.from && f.to && f.to < f.from);
  return (
    <Sheet title="Find a request" onClose={onClose}>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!badRange) onApply({ ...f, search: f.search.trim() });
        }}
      >
        <TextField label="Employee" type="search" placeholder="Name or ID" value={f.search} onChange={(e) => set("search")(e.target.value)} />
        <Select label="Company" value={f.department} onChange={set("department")} placeholder="All" options={(structure.data?.departments ?? []).filter((d) => d.active).map((d) => ({ value: d.id, label: d.name }))} />
        <div className="grid grid-cols-2 gap-3">
          <TextField label="Sent from" type="date" value={f.from} onChange={(e) => set("from")(e.target.value)} />
          <TextField label="Sent to" type="date" value={f.to} onChange={(e) => set("to")(e.target.value)} error={badRange ? "Must be on or after the start date." : undefined} />
        </div>
        {done && <Select label="Result" value={f.result} onChange={set("result")} placeholder="All" options={RESULTS} />}
        <Button type="submit">Show</Button>
        {Object.values(f).some(Boolean) && (
          <Button type="button" variant="text" onClick={() => onApply(NO_FILTER)}>
            Clear
          </Button>
        )}
      </form>
    </Sheet>
  );
}

const keyOf = (r: ReviewRow) => `${r.id}:${r.version}:${r.state}`;

export function Approvals() {
  const { context } = useSession();
  const c = caps(context);
  const tz = context?.org.timezone ?? "Asia/Kolkata";
  const [tab, setTab] = useQueryState("tab", null, "waiting");
  const [group, setGroup] = useQueryState("show", null, "");
  const [filter, setFilter] = useState(NO_FILTER);
  const [filtering, setFiltering] = useState(false);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [sending, setSending] = useState(0);
  const [failed, setFailed] = useState<Record<string, { text: string; reason: string }>>({});
  const [paying, setPaying] = useState<ReviewRow | null>(null);
  const [toast, setToast] = useState<{ n: number; text: string } | null>(null);
  const last = useRef(0);
  const list = useRef<HTMLUListElement>(null);
  const done = tab === "done";
  const summary = useRpc<CenterSummary>(c.canReview ? "request_center_summary" : null, {});
  const paged = usePaged<ReviewRow>(
    c.canReview ? "list_request_center" : null,
    { p_kind: group || null, p_state: done ? filter.result || "completed" : null, p_search: filter.search || null, p_department_id: filter.department || null, p_from: filter.from || null, p_to: filter.to || null },
    "p_before_submitted_at",
    (r) => r.submitted_at,
  );
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(t);
  }, [toast]);

  const rows = paged.rows?.filter((r) => !gone.has(keyOf(r)));
  const send = async (r: ReviewRow, d: Decision, reason: string) => {
    last.current = Date.now();
    const at = (rows ?? []).findIndex((x) => x.id === r.id);
    setGone((g) => new Set(g).add(keyOf(r)));
    setFailed((f) => Object.fromEntries(Object.entries(f).filter(([k]) => k !== r.id)));
    setToast({ n: Date.now(), text: doneText(r, d) });
    setSending((n) => n + 1);
    // The buttons under the finger are gone: keyboard focus goes to the card that took their place.
    requestAnimationFrame(() => list.current?.querySelectorAll<HTMLElement>("article")[Math.max(0, at)]?.focus({ preventScroll: true }));
    try {
      await sendDecision(r, d, reason);
      await Promise.all([summary.mutate(), rows && rows.length <= 3 && paged.hasMore ? paged.reload() : paged.refresh()]);
    } catch (e) {
      const stale = e instanceof ApiError && e.code === "STALE_VERSION";
      setToast(null);
      setGone((g) => new Set([...g].filter((k) => k !== keyOf(r))));
      setFailed((f) => ({ ...f, [r.id]: { text: stale ? "This request changed. Look at it again before you decide." : msg(e, "Could not save the decision."), reason } }));
      if (stale) await paged.reload();
    } finally {
      setSending((n) => n - 1);
    }
  };
  const deciding = useDeciding((r, d, reason) => void send(r, d, reason), tz);
  const pay = async (r: ReviewRow) => {
    setPaying(null);
    setFailed((f) => Object.fromEntries(Object.entries(f).filter(([k]) => k !== r.id)));
    try {
      await rpc("mark_expense_paid", { p_request_id: r.id });
      setToast({ n: Date.now(), text: `Paid · ${r.employee.name}` });
      await Promise.all([summary.mutate(), paged.reload()]);
    } catch (e) {
      setFailed((f) => ({ ...f, [r.id]: { text: msg(e, "Could not save it."), reason: "" } }));
    }
  };
  const toPay = summary.data?.to_pay;
  // The second tap of a double tap must not approve the next card.
  const calm = (fn: () => void) => () => {
    if (Date.now() - last.current > 350) fn();
  };

  if (!c.canReview)
    return (
      <>
        <PageTitle title="Approvals" back="/home" />
        <EmptyState art="lock" title="Only HR or Admin can review requests" />
      </>
    );

  const waiting = Math.max(0, (summary.data?.waiting ?? 0) - sending);
  const active = Object.values(filter).filter(Boolean).length;
  return (
    <>
      <PageTitle title="Approvals" back="/home" action={<FilterButton active={active} onClick={() => setFiltering(true)} />} />
      <div className="mx-auto flex max-w-xl flex-col gap-4 px-page pb-28 md:max-w-3xl lg:max-w-none">
        <div role="tablist" aria-label="Approvals" className="grid grid-cols-2 gap-1 rounded-[15px] bg-sunken p-1 md:w-80">
          {([["waiting", "Waiting"], ["done", "Done"]] as const).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={(id === "done") === done}
              onClick={() => {
                setTab(id);
                if (id === "waiting") setFilter((f) => ({ ...f, result: "" }));
              }} className={cx("press flex min-h-11 items-center justify-center gap-2 rounded-[12px] text-[15px] font-semibold", (id === "done") === done ? "bg-surface text-text shadow-card" : "text-text-secondary")}>
              {label}
              {id === "waiting" && waiting > 0 && <span className="min-w-6 rounded-full bg-primary px-1.5 py-0.5 text-center text-[12px] leading-tight text-white">{waiting}</span>}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Show" className="-mx-page flex gap-2 overflow-x-auto px-page [scrollbar-width:none] md:mx-0 md:flex-wrap md:px-0 [&::-webkit-scrollbar]:hidden">
          {REVIEW_GROUPS.map((g) => {
            const n = done ? 0 : (summary.data?.by_group?.[g.id] ?? 0);
            return (
              <button key={g.id} type="button" aria-pressed={group === g.id} onClick={() => setGroup(g.id)} className={cx("press min-h-10 shrink-0 rounded-full border px-4 text-body-md font-semibold", group === g.id ? "border-primary bg-primary-soft text-primary" : "border-border bg-surface text-text hover:border-rim")}>
                {g.label}
                {n > 0 && <span className="ml-1.5 text-text-secondary">{n}</span>}
              </button>
            );
          })}
        </div>
        {!done && !!toPay?.count && (!group || group === "expenses") && (
          <button
            type="button"
            onClick={() => {
              setGroup("expenses");
              setFilter({ ...NO_FILTER, result: "unpaid" });
              setTab("done");
            }}
            className="press panel flex min-h-14 items-center gap-3 px-4 py-3 text-left hover:border-rim"
          >
            <Art name="receipt_long" size={22} />
            <span className="min-w-0 flex-1 text-[15px] font-semibold">
              {toPay.count} approved {toPay.count === 1 ? "expense" : "expenses"} to pay · {money(toPay.amount)}
            </span>
            <Glyph name="chevron_right" size={20} />
          </button>
        )}
        {active > 0 && (
          <div className="flex items-center justify-between gap-3 text-body-md text-text-secondary">
            <span>{filter.search ? `Showing “${filter.search}”` : done && filter.result === "unpaid" ? "Showing expenses to pay" : "Showing some requests only"}</span>
            <button type="button" onClick={() => setFilter(NO_FILTER)} className="min-h-10 font-semibold text-primary">
              Show all
            </button>
          </div>
        )}

        {paged.error ? (
          <ErrorState message={msg(paged.error, "Could not load requests.")} onRetry={() => void paged.reload()} />
        ) : !rows ? (
          <LoadingState />
        ) : rows.length === 0 ? (
          <EmptyState art={done || active ? "fact_check" : "task_alt"} title={active ? "No requests match" : done ? "Nothing decided yet" : "All done"} body={active || done ? "" : "Nothing is waiting for you."} />
        ) : (
          <ul ref={list} aria-label={done ? "Decided requests" : "Waiting requests"} className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
            {rows.map((r) => (
              <li key={r.id}>
                <ApprovalCard r={r} tz={tz} problem={failed[r.id]?.text} onApprove={calm(() => deciding.approve(r))} onReject={() => deciding.reject(r, failed[r.id]?.reason)} onPaid={c.isAdmin ? () => setPaying(r) : undefined} />
              </li>
            ))}
          </ul>
        )}
        {paged.moreError && <Banner>{paged.moreError}</Banner>}
        {rows && paged.hasMore && (
          <Button variant="outlined" busy={paged.busy} onClick={paged.more} className="md:self-center md:px-8">
            Show more
          </Button>
        )}
      </div>
      {deciding.sheet}
      {paying && <ConfirmSheet r={paying} tz={tz} pay onClose={() => setPaying(null)} onSend={() => void pay(paying)} />}
      {filtering && (
        <FilterSheet
          value={filter}
          done={done}
          onClose={() => setFiltering(false)}
          onApply={(f) => {
            setFilter(f);
            setFiltering(false);
          }}
        />
      )}
      <div role="status" className="pointer-events-none fixed inset-x-0 bottom-[calc(92px+env(safe-area-inset-bottom))] z-40 flex justify-center px-4 md:bottom-8">
        {toast && (
          <span key={toast.n} className="rise flex items-center gap-2 rounded-full bg-text px-4 py-2.5 text-body-md font-semibold text-white shadow-lift">
            <Glyph name="check" size={18} /> {toast.text}
          </span>
        )}
      </div>
    </>
  );
}

/* ───────────────────────── one request ───────────────────────── */

/** Opened from a notification or the arrow on a card: the card, all its days and its history. */
export function ApprovalDetail({ id }: { id: string }) {
  const { context } = useSession();
  const tz = context?.org.timezone ?? "Asia/Kolkata";
  const c = caps(context);
  const q = useRpc<RequestDetail & ReviewRow>("get_review_request", { p_request_id: id });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ text: string; reason: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [paying, setPaying] = useState(false);
  const pay = (r: ReviewRow) => {
    setPaying(false);
    setBusy(true);
    setProblem(null);
    rpc("mark_expense_paid", { p_request_id: r.id })
      .then(() => setNotice(`Paid · ${r.employee.name}`))
      .catch((e) => setProblem({ text: msg(e, "Could not save it."), reason: "" }))
      .then(() => q.mutate())
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };
  const deciding = useDeciding((r, d, reason) => {
    setBusy(true);
    setProblem(null);
    setNotice(null);
    sendDecision(r, d, reason)
      .then(() => setNotice(doneText(r, d)))
      .catch((e) => setProblem({ text: e instanceof ApiError && e.code === "STALE_VERSION" ? "This request changed. Look at it again before you decide." : msg(e, "Could not save the decision."), reason }))
      .then(() => q.mutate())
      .catch(() => undefined)
      .finally(() => setBusy(false));
  }, tz);
  const r = q.data;
  const waiting = r?.can_decide;
  return (
    <>
      <PageTitle title="Request" back="/approvals" />
      {q.error && !r ? (
        <ErrorState message={q.error.code === "ACCESS_DENIED" ? "You cannot review this request." : msg(q.error, "Could not open this request.")} onRetry={() => void q.mutate()} />
      ) : !r ? (
        <LoadingState />
      ) : (
        <div className="mx-auto flex max-w-xl flex-col gap-4 px-page pb-28 md:max-w-2xl">
          {notice && <Banner tone="success">{notice}</Banner>}
          <ApprovalCard r={r} tz={tz} link={false} busy={busy} problem={problem?.text} onApprove={() => deciding.approve(r)} onReject={() => deciding.reject(r, problem?.reason)} onPaid={c.isAdmin ? () => setPaying(true) : undefined} />
          {Array.isArray(r.payload?.days) && (r.payload.days as unknown[]).length > 1 && <Details r={r} timeZone={tz} />}
          <Timeline events={r.events ?? []} timeZone={tz} ownerId={r.employee.id} />
          {c.isAdmin && waiting && r.kind !== "expense" && (
            <Button variant="text" onClick={() => setAssigning(true)}>
              Give it to someone else
            </Button>
          )}
        </div>
      )}
      {deciding.sheet}
      {r && paying && <ConfirmSheet r={r} tz={tz} pay onClose={() => setPaying(false)} onSend={() => pay(r)} />}
      {r && assigning && (
        <ReassignSheet
          current={r.reviewer?.id ?? null}
          requester={r.employee.id}
          onClose={() => setAssigning(false)}
          onConfirm={async (who, reason) => {
            await rpc("reassign_request", { p_request_id: id, p_expected_version: r.version, p_new_reviewer_id: who, p_reason: reason });
            setAssigning(false);
            setNotice("Approver changed.");
            await q.mutate();
          }}
        />
      )}
    </>
  );
}

interface Candidate {
  id: string;
  code: string;
  name: string;
  roles: string[];
}

function ReassignSheet({
  current,
  requester,
  onClose,
  onConfirm,
}: {
  current: string | null;
  requester: string;
  onClose: () => void;
  onConfirm: (who: string, reason: string) => Promise<void>;
}) {
  const list = useRpc<Candidate[]>("list_reviewer_candidates", {});
  const options = (list.data ?? []).filter((p) => p.id !== requester && p.id !== current);
  const [who, setWho] = useState("");
  const [reason, setReason] = useState("");
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    const e: Record<string, string> = {};
    if (!who) e.who = "Choose an approver.";
    const re = reasonError(reason, true);
    if (re) e.reason = re;
    setErrs(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(who, reason.trim());
    } catch (x) {
      setError(msg(x, "Could not reassign."));
      setBusy(false);
    }
  };
  return (
    <Sheet title="Give it to someone else" onClose={onClose}>
      <div className="flex flex-col gap-4">
        {error && <Banner>{error}</Banner>}
        {list.error ? (
          <Banner>{msg(list.error, "Could not load approvers.")}</Banner>
        ) : !list.data ? (
          <LoadingState />
        ) : options.length === 0 ? (
          <p className="text-body-md text-text-secondary">Nobody else can review this request.</p>
        ) : (
          <fieldset>
            <legend className="mb-1.5 text-body-md font-medium text-text-secondary">Approver</legend>
            <div className="flex flex-col gap-1">
              {options.map((p) => (
                <label key={p.id} className="flex min-h-12 items-center gap-3 rounded-row px-2">
                  <input type="radio" name="reviewer" value={p.id} checked={who === p.id} onChange={() => setWho(p.id)} />
                  <span>
                    {p.name} · {p.code}
                    <span className="ml-1 text-body-sm text-text-secondary">({p.roles.join(", ")})</span>
                  </span>
                </label>
              ))}
            </div>
            {errs.who && <p className="mt-1 text-body-sm text-error">{errs.who}</p>}
          </fieldset>
        )}
        <TextArea label="Reason" value={reason} onChange={setReason} error={errs.reason} rows={3} />
        <Button busy={busy} disabled={options.length === 0} onClick={go}>
          Assign
        </Button>
      </div>
    </Sheet>
  );
}
