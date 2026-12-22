"use client";

// my_requests_screen.dart, approvals_screen.dart, approval_detail_screen.dart
// and request_widgets.dart. Every write sends the version the screen showed;
// a STALE_VERSION answer reloads instead of overwriting someone else's change.

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ApiError, rpc } from "@/lib/api";
import { dayLabel } from "@/lib/attendance";
import { type LeaveType, SLOT_LABEL, type Slot, daysLabel, needsCertificate } from "@/lib/leave";
import {
  type Decision,
  type RequestDetail,
  type RequestEvent,
  type RequestRow,
  KIND_ART,
  MY_KINDS,
  MY_STATES,
  myEmptyTitle,
  REVIEW_KINDS,
  appendPage,
  currentPayload,
  editHref,
  eventLabel,
  nextCursor,
  ownerActions,
  payloadRows,
  payloadText,
  reasonError,
  reasonRequired,
  requestDates,
  requestTitle,
  returnReason,
  reviewerPanel,
  stamp,
  stateOf,
} from "@/lib/requests";
import { caps } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { useRpc } from "@/lib/use-rpc";
import { useQueryState } from "@/lib/url-state";
import type { OrgStructure } from "@/lib/people";
import { Glyph } from "../glyphs";
import { FileViewer } from "../files";
import { HalfDays } from "./half-day";
import { Art, Banner, Button, EmptyState, ErrorState, KeyValue, LoadingState, PageTitle, PillTabs, SectionCard, Sheet, StatusChip, TextArea, TextField, cx } from "../ui";

const LIMIT = 25;
const msg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/* ───────────────────────── shared pieces ───────────────────────── */

function RequestCard({ r, href, showWho }: { r: RequestRow; href: string; showWho?: boolean }) {
  const s = stateOf(r.state);
  const art = KIND_ART[r.kind] ?? { tile: "bg-approvals-card", art: "assignment" };
  return (
    <Link href={href} className="flex items-center gap-3 panel p-4 sm:p-card">
      <span className={cx("grid size-12 shrink-0 place-items-center rounded-[14px]", art.tile)}>
        <Art name={art.art} size={26} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span className="truncate font-semibold">{showWho ? `${r.employee.name} · ${r.employee.code}` : requestTitle(r)}</span>
          <StatusChip label={s.label} tone={s.tone} />
        </span>
        <span className="mt-0.5 block truncate text-body-md text-text-secondary">
          {showWho ? `${requestTitle(r)} · ` : ""}
          {requestDates(r) || "No dates"}
          {r.kind === "leave" && r.units != null ? ` · ${daysLabel(r.units)}` : ""}
          {r.edited ? " · edited" : ""}
        </span>
      </span>
    </Link>
  );
}

/** Keyset paging over list_my_requests / list_review_queue. */
function usePaged(name: string | null, args: Record<string, unknown>, atKey: string, at: (r: RequestRow) => string | null) {
  const first = useRpc<RequestRow[]>(name, { ...args, p_limit: LIMIT });
  const listName = name ?? "";
  const key = JSON.stringify(args);
  const [state, setState] = useState<{ key: string; extra: RequestRow[]; full: boolean | null }>({ key, extra: [], full: null });
  if (state.key !== key) setState({ key, extra: [], full: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rows = first.data ? appendPage(first.data, state.extra) : null;
  const lastFull = state.full ?? (first.data ? first.data.length >= LIMIT : false);
  const more = async () => {
    if (!rows) return;
    const c = nextCursor(rows, rows.length, at);
    if (!c) return;
    setBusy(true);
    setError(null);
    try {
      const page = await rpc<RequestRow[]>(listName, { ...args, p_limit: LIMIT, [atKey]: c.at, p_before_id: c.id });
      setState((s) => ({ key: s.key, extra: appendPage(s.extra, page), full: page.length >= LIMIT }));
    } catch (e) {
      setError(msg(e, "Could not load more."));
    } finally {
      setBusy(false);
    }
  };
  const reload = () => {
    setState({ key, extra: [], full: null });
    return first.mutate();
  };
  return { rows, error: first.error, moreError: error, hasMore: lastFull, busy, more, reload };
}

function List({ paged, empty, href, showWho, row }: { paged: ReturnType<typeof usePaged>; empty: React.ReactNode; href: (r: RequestRow) => string; showWho?: boolean; row?: (r: RequestRow) => React.ReactNode }) {
  if (paged.error) return <ErrorState message={msg(paged.error, "Could not load requests.")} onRetry={() => paged.reload()} />;
  if (!paged.rows) return <LoadingState />;
  if (paged.rows.length === 0) return <>{empty}</>;
  return (
    <>
      <ul className="flex flex-col gap-2">
        {paged.rows.map((r) => (
          <li key={r.id}>
            {row?.(r) ?? <RequestCard r={r} href={href(r)} showWho={showWho} />}
          </li>
        ))}
      </ul>
      {paged.moreError && <Banner>{paged.moreError}</Banner>}
      {paged.hasMore && (
        <Button variant="outlined" busy={paged.busy} onClick={paged.more}>
          Load more
        </Button>
      )}
    </>
  );
}

// Who reviewed a request is never shown: a step taken by someone other than
// the person who asked shows no name.
function Timeline({ events, timeZone, ownerId }: { events: RequestEvent[]; timeZone: string; ownerId: string }) {
  if (!events.length) return null;
  return (
    <SectionCard>
      <h2 className="mb-2 text-title-sm font-semibold">History</h2>
      <ol className="flex flex-col gap-3" aria-label="History">
        {events.map((e, i) => (
          <li key={i} className="border-l-2 border-border pl-3">
            <p className="font-semibold">{eventLabel(e.action)}</p>
            <p className="text-body-sm text-text-secondary">
              {e.actor && e.actor.id === ownerId ? `${e.actor.name} · ` : ""}
              {stamp(e.created_at, timeZone)}
              {e.revision_no && e.revision_no > 1 ? ` · version ${e.revision_no}` : ""}
            </p>
            {e.reason && <p className="mt-1 text-body-md">“{e.reason}”</p>}
          </li>
        ))}
      </ol>
    </SectionCard>
  );
}

/** The proof sent with a leave request. `review`: says clearly when there is none. */
function Proof({ r, review }: { r: RequestDetail; review?: boolean }) {
  const [open, setOpen] = useState(false);
  const types = useRpc<LeaveType[]>(r.kind === "leave" ? "list_leave_types" : null, { p_include_inactive: true }).data;
  if (r.kind !== "leave") return null;
  const type = types?.find((t) => t.id === r.leave_type?.id);
  const medical = type?.attachment_class === "medical";
  const name = medical ? "Medical certificate" : "Document";
  const id = payloadText(currentPayload(r), "attachment_file_version_id");
  if (!id) return review && needsCertificate(type) ? <Banner tone="warning">{medical ? "No medical certificate was added." : "No document was added."}</Banner> : null;
  return (
    <SectionCard>
      <div className="flex items-center gap-3">
        <span className="grid size-12 shrink-0 place-items-center rounded-[14px] bg-primary-soft">
          <Art name={medical ? "medical" : "attach_file"} size={24} />
        </span>
        <span className="min-w-0 flex-1 font-semibold">
          {name}
          {medical && <span className="block text-body-sm font-normal text-text-secondary">Removed 7 days after it was sent.</span>}
        </span>
        <Button variant="outlined" onClick={() => setOpen(true)} aria-label={`View ${name.toLowerCase()}`}>
          View
        </Button>
      </div>
      {open && <FileViewer versionId={id} title={name} onClose={() => setOpen(false)} />}
    </SectionCard>
  );
}

function Details({ r, timeZone }: { r: RequestDetail; timeZone: string }) {
  const p = currentPayload(r);
  const days = Array.isArray(p.days) ? (p.days as { day: string; slot: Slot; units: number }[]) : [];
  const reason = payloadText(p, "reason");
  const rows = payloadRows(p, timeZone);
  return (
    <SectionCard>
      <h2 className="mb-2 text-title-sm font-semibold">Details</h2>
      {requestDates(r) && <KeyValue k={r.start_date === r.end_date || !r.end_date ? "Date" : "Dates"} v={requestDates(r)} />}
      {r.kind === "leave" && <KeyValue k="Length" v={daysLabel(r.units)} />}
      {rows.map((x) => (
        <KeyValue key={x.k} k={x.k} v={x.v} />
      ))}
      {days.length > 1 && (
        <ul className="mt-2 text-body-md" aria-label="Days">
          {days.map((d) => (
            <li key={d.day}>
              • {dayLabel(d.day)} — {SLOT_LABEL[d.slot] ?? d.slot}
            </li>
          ))}
        </ul>
      )}
      {reason && (
        <div className="mt-3">
          <p className="text-body-md text-text-secondary">Reason</p>
          <p className="text-body-lg">{reason}</p>
        </div>
      )}
    </SectionCard>
  );
}

function Header({ r, who, extra }: { r: RequestDetail; who?: boolean; extra?: React.ReactNode }) {
  const s = stateOf(r.state);
  return (
    <SectionCard>
      {who && (
        <p className="text-title-md font-semibold">
          {r.employee.name} · {r.employee.code}
        </p>
      )}
      <p className={who ? "text-body-lg" : "text-title-md font-semibold"}>{requestTitle(r)}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <StatusChip label={s.label} tone={s.tone} />
        {r.edited && <StatusChip label={`Edited · version ${r.current_revision}`} tone="neutral" />}
        {extra}
      </div>
    </SectionCard>
  );
}

/** A confirm sheet with an optional or required reason. */
function ReasonSheet({
  title,
  body,
  confirm,
  danger,
  required,
  onClose,
  onConfirm,
}: {
  title: string;
  body?: string;
  confirm: string;
  danger?: boolean;
  required: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    const e = reasonError(reason, required);
    setErr(e);
    if (e) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
    } catch (x) {
      if (x instanceof ApiError && x.fieldErrors.reason) setErr(x.fieldErrors.reason);
      setError(msg(x, "Could not save."));
      setBusy(false);
    }
  };
  return (
    <Sheet title={title} onClose={onClose}>
      <div className="flex flex-col gap-4">
        {body && <p className="text-body-md text-text-secondary">{body}</p>}
        {error && <Banner>{error}</Banner>}
        <TextArea label={required ? "Reason" : "Reason (optional)"} value={reason} onChange={setReason} error={err} rows={3} />
        <Button variant={danger ? "danger" : "filled"} busy={busy} onClick={go}>
          {confirm}
        </Button>
      </div>
    </Sheet>
  );
}

/* ───────────────────────── filter sheet (filter_sheet.dart) ───────────────────────── */

interface FilterGroup {
  title: string;
  options: readonly { id: string; label: string }[];
  value: string;
  onPick: (id: string) => void;
}

function FilterButton({ active, onClick }: { active: number; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={active ? `Filters, ${active} active` : "Filters"} className="relative grid size-12 place-items-center rounded-full">
      <Glyph name="filter_list" />
      {active > 0 && <span className="absolute right-2 top-2 grid size-4 place-items-center rounded-full bg-primary text-[10px] font-bold text-white">{active}</span>}
    </button>
  );
}

function FilterSheet({ groups, onClose }: { groups: FilterGroup[]; onClose: () => void }) {
  return (
    <Sheet title="Filters" onClose={onClose}>
      <div className="flex flex-col gap-4">
        {groups.map((g) => (
          <fieldset key={g.title}>
            <legend className="mb-2 text-title-sm font-semibold">{g.title}</legend>
            <div className="flex flex-wrap gap-2">
              {g.options.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  aria-pressed={g.value === o.id}
                  onClick={() => g.onPick(o.id)}
                  className={cx(
                    "min-h-10 rounded-full border px-4 text-body-md font-semibold",
                    g.value === o.id ? "border-primary bg-attendance-card text-primary" : "border-border bg-surface text-text",
                  )}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </fieldset>
        ))}
        <Button onClick={onClose}>Done</Button>
      </div>
    </Sheet>
  );
}

/* ───────────────────────── My requests ───────────────────────── */

type MyKind = (typeof MY_KINDS)[number]["id"];

export function MyRequests({ embedded = false, kinds = MY_KINDS, initialKind = "" }: { embedded?: boolean; kinds?: readonly { id: MyKind; label: string }[]; initialKind?: MyKind } = {}) {
  const [kind, setKind] = useState<MyKind>(initialKind);
  const [state, setState] = useState<string>("");
  const [sheet, setSheet] = useState(false);
  const paged = usePaged("list_my_requests", { p_kind: kind || null, p_state: state || null }, "p_before_created_at", (r) => r.created_at);
  return (
    <>
      {!embedded && <PageTitle title="My requests" back="/home" action={<FilterButton active={state ? 1 : 0} onClick={() => setSheet(true)} />} />}
      <div className={cx("mx-auto flex flex-col gap-4", embedded ? "" : "max-w-xl p-page md:max-w-3xl lg:max-w-none")}>
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <PillTabs label="Request type" tabs={kinds} value={kind} onChange={setKind} />
          </div>
          {embedded && <FilterButton active={state ? 1 : 0} onClick={() => setSheet(true)} />}
        </div>
        <List
          paged={paged}
          href={(r) => `/requests/${r.id}`}
          empty={<EmptyState art="assignment" title={myEmptyTitle(state)} body={state === "completed" ? "Approved, not approved and cancelled requests appear here." : ""} />}
        />
      </div>
      {sheet && (
        <FilterSheet
          onClose={() => setSheet(false)}
          groups={[
            {
              title: "Status",
              options: MY_STATES,
              value: state,
              onPick: (v) => {
                setState(v);
                setSheet(false);
              },
            },
          ]}
        />
      )}
    </>
  );
}

export function MyRequestDetail({ id }: { id: string }) {
  const { context } = useSession();
  const tz = context?.org.timezone ?? "Asia/Kolkata";
  const isAdmin = caps(context).isAdmin;
  const q = useRpc<RequestDetail>("get_my_request", { p_request_id: id });
  const [sheet, setSheet] = useState<"withdraw" | "cancel" | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "warning"; text: string } | null>(null);

  const act = async (fn: string, reason: string, done: string) => {
    try {
      const r = await rpc<RequestDetail>(fn, { p_request_id: id, p_expected_version: q.data!.version, p_reason: reason || null });
      void q.mutate(r, { revalidate: true });
      setSheet(null);
      setNotice({ tone: "success", text: done });
    } catch (e) {
      if (e instanceof ApiError && e.code === "STALE_VERSION") {
        setSheet(null);
        setNotice({ tone: "warning", text: "This request changed. We reloaded it; check it and try again." });
        void q.mutate();
        return;
      }
      throw e;
    }
  };

  if (q.error)
    return (
      <>
        <PageTitle title="Request" back="/leave?tab=history" />
        <ErrorState message={q.error.code === "NOT_FOUND" ? "This request does not exist or is not yours." : msg(q.error, "Could not load this request.")} onRetry={() => q.mutate()} />
      </>
    );
  if (!q.data)
    return (
      <>
        <PageTitle title="Request" back="/leave?tab=history" />
        <LoadingState />
      </>
    );
  const r = q.data;
  const a = ownerActions(r, isAdmin);
  const edit = a.edit ? editHref(r) : null;
  const ret = returnReason(r);

  return (
    <>
      <PageTitle title={requestTitle(r)} back="/leave?tab=history" />
      <div className="mx-auto flex max-w-xl md:max-w-3xl lg:max-w-none flex-col gap-4 p-page pb-32">
        {notice && <Banner tone={notice.tone}>{notice.text}</Banner>}
        <Header r={r} />
        {r.state === "returned" && <Banner tone="warning">Returned for changes{ret ? `: “${ret}”` : "."} Edit and send it again.</Banner>}
        {r.state === "withdrawal_pending" && <Banner tone="info">Your approver has to accept the withdrawal.</Banner>}
        {r.state === "cancellation_pending" && <Banner tone="info">Your approver has to approve the cancellation. The leave stays booked until then.</Banner>}
        <Proof r={r} />
        <Details r={r} timeZone={tz} />
        <Timeline events={r.events ?? []} timeZone={tz} ownerId={r.employee.id} />
        {(edit || a.withdraw || a.cancel) && (
          <div className="flex flex-col gap-2">
            {edit && (
              <Link href={edit} className="inline-flex min-h-[52px] items-center justify-center rounded-button bg-primary px-4 font-semibold text-white">
                {a.editLabel}
              </Link>
            )}
            {a.withdraw && (
              <Button variant="outlined" onClick={() => setSheet("withdraw")}>
                {a.withdrawLabel}
              </Button>
            )}
            {a.cancel && (
              <Button variant="outlined" className="text-error" onClick={() => setSheet("cancel")}>
                {a.cancelLabel}
              </Button>
            )}
          </div>
        )}
      </div>
      {sheet === "withdraw" && (
        <ReasonSheet
          title={a.withdrawNeedsApproval ? "Ask to withdraw?" : "Withdraw this request?"}
          body={a.withdrawNeedsApproval ? "Your approver has opened this request, so they must accept the withdrawal." : "It will be cancelled and nobody needs to review it."}
          confirm={a.withdrawLabel}
          required={false}
          onClose={() => setSheet(null)}
          onConfirm={(reason) => act("withdraw_request", reason, a.withdrawNeedsApproval ? "Withdrawal requested." : "Request withdrawn.")}
        />
      )}
      {sheet === "cancel" && (
        <ReasonSheet
          title={isAdmin ? "Revoke this leave?" : "Cancel this leave?"}
          body={isAdmin ? "The leave is cancelled and the days go back to your balance." : "Your approver must approve the cancellation. The leave stays booked until then."}
          confirm={a.cancelLabel}
          danger
          required
          onClose={() => setSheet(null)}
          onConfirm={(reason) => act("request_leave_cancellation", reason, isAdmin ? "Leave revoked." : "Cancellation requested.")}
        />
      )}
    </>
  );
}


/* ───────────────────────── Request center (HR / Admin) ───────────────────────── */

interface CenterSummary {
  waiting: number;
  approved: number;
  rejected: number;
  by_kind: Record<string, number>;
  outdoor_waiting: number;
  punch_fixes_waiting: number;
}

/** The request kinds, with outdoor punch-ins and punch fixes beside leave, WFH and late arrivals. */
export const CENTER_KINDS = [
  REVIEW_KINDS[0],
  REVIEW_KINDS[1],
  { id: "outdoor", label: "Outdoor punch-ins" },
  { id: "punch_fix", label: "Punch fixes" },
  ...REVIEW_KINDS.slice(2),
] as const;
type CenterKind = (typeof CENTER_KINDS)[number]["id"];

/** Outdoor punch-ins and punch fixes change attendance, so they are decided here with the server's own checks. */
function DirectDecision({ r, onDone }: { r: RequestRow; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const rpcName = r.kind === "outdoor" ? "review_outdoor_punch" : "review_punch_fix";
  const s = stateOf(r.state);
  const decide = async (approve: boolean) => {
    if (!approve && note.trim().length < 3) {
      setProblem("Say why it is not approved (at least 3 characters).");
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await rpc(rpcName, { p_id: r.id, p_approve: approve, p_note: approve ? null : note.trim() });
      setRejecting(false);
      setNote("");
      onDone();
    } catch (e) {
      setProblem(msg(e, "Could not save the decision."));
    } finally {
      setBusy(false);
    }
  };
  const art = KIND_ART[r.kind] ?? { tile: "bg-approvals-card", art: "assignment" };
  return (
    <div className="flex flex-col gap-2 panel p-4 sm:p-card">
      <div className="flex items-center gap-3">
        <span className={cx("grid size-12 shrink-0 place-items-center rounded-[14px]", art.tile)}>
          <Art name={art.art} size={26} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center justify-between gap-2">
            <span className="truncate font-semibold">
              {r.employee.name} · {r.employee.code}
            </span>
            <StatusChip label={s.label} tone={s.tone} />
          </span>
          <span className="mt-0.5 block truncate text-body-md text-text-secondary">
            {requestTitle(r)} · {requestDates(r)}
          </span>
        </span>
      </div>
      {r.reason && <p className="text-body-md">“{r.reason}”</p>}
      {r.kind === "outdoor" && (
        <Link href="/attendance/outdoor" className="self-start font-semibold text-primary">
          See the photo
        </Link>
      )}
      {problem && <Banner>{problem}</Banner>}
      {r.state === "submitted" && (
        <div className="flex gap-2">
          <Button busy={busy && !rejecting} onClick={() => void decide(true)} aria-label={`Approve ${requestTitle(r).toLowerCase()} for ${r.employee.name}`}>
            Approve
          </Button>
          <Button variant="outlined" onClick={() => setRejecting(true)} aria-label={`Reject ${requestTitle(r).toLowerCase()} for ${r.employee.name}`}>
            Reject
          </Button>
        </div>
      )}
      {rejecting && (
        <Sheet title="Why is it not approved?" onClose={() => setRejecting(false)}>
          <TextArea label="Reason" value={note} onChange={setNote} maxLength={300} rows={3} error={problem} />
          <Button variant="danger" busy={busy} onClick={() => void decide(false)}>
            Not approve
          </Button>
        </Sheet>
      )}
    </div>
  );
}

const CENTER_VIEWS = [
  { id: "requests", label: "Requests" },
  { id: "halfdays", label: "Half days" },
] as const;

export const CENTER_STATUS = [
  { id: "", label: "Waiting" },
  { id: "approved", label: "Approved" },
  { id: "rejected", label: "Not approved" },
  { id: "completed", label: "All decided" },
] as const;

/**
 * One inbox for HR and Admin: leave, work from home, late arrivals,
 * corrections and the rest, with counts and filters. Outdoor punch-ins and
 * punch fixes keep their own review screens (they change attendance), and
 * link from here with their waiting counts. Deciding a request still happens
 * on its detail page, where the server checks who may decide it.
 */
export function RequestCenter() {
  const { context } = useSession();
  const c = caps(context);
  const [status, setStatus] = useState<string>("");
  const [kind, setKind] = useState<CenterKind>("");
  const [view, setView] = useQueryState("view", null, "requests");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [department, setDepartment] = useState("");
  const [more, setMore] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);
  const badRange = Boolean(from && to && to < from);
  const dates = { p_from: from || null, p_to: badRange ? null : to || null };
  const summary = useRpc<CenterSummary>(c.canReview ? "request_center_summary" : null, dates);
  const structure = useRpc<OrgStructure>(c.canReview ? "list_org_structure" : null, {});
  const paged = usePaged(
    c.canReview ? "list_request_center" : null,
    { p_kind: kind || null, p_state: status || null, p_search: q || null, p_department_id: department || null, ...dates },
    "p_before_submitted_at",
    (r) => r.submitted_at,
  );
  if (!c.canReview)
    return (
      <>
        <PageTitle title="Approvals" back="/home" />
        <EmptyState art="lock" title="Only HR or Admin can review requests" />
      </>
    );
  const s = summary.data;
  const filtered = Boolean(q || kind || department || from || to);
  const extra = [kind, department, from, to].filter(Boolean).length;
  return (
    <>
      <PageTitle title="Approvals" back="/home" />
      <div className="mx-auto flex max-w-xl flex-col gap-4 p-page md:max-w-3xl lg:max-w-none">
        <PillTabs label="Section" tabs={CENTER_VIEWS} value={view === "halfdays" ? "halfdays" : "requests"} onChange={setView} />
        {view === "halfdays" ? (
          <HalfDays />
        ) : (
          <>
        <PillTabs label="Status" tabs={CENTER_STATUS.map((t) => (t.id === "" && s?.waiting ? { ...t, label: `Waiting (${s.waiting})` } : t))} value={status as (typeof CENTER_STATUS)[number]["id"]} onChange={setStatus} />
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1 md:max-w-sm">
            <TextField label="Employee" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or ID" />
          </div>
          <Button variant="outlined" aria-expanded={more} onClick={() => setMore(!more)}>
            {extra ? `Filters (${extra})` : "Filters"}
          </Button>
        </div>
        {more && (
          <section aria-label="Filters" className="grid gap-3 panel p-4 md:grid-cols-4">
            <div>
              <label htmlFor="rc-kind" className="mb-1.5 block text-body-md font-medium text-text-secondary">
                Request type
              </label>
              <select id="rc-kind" value={kind} onChange={(e) => setKind(e.target.value as CenterKind)} className="min-h-12 w-full rounded-input border border-rim bg-white px-4">
                {CENTER_KINDS.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="rc-department" className="mb-1.5 block text-body-md font-medium text-text-secondary">
                Department
              </label>
              <select id="rc-department" value={department} onChange={(e) => setDepartment(e.target.value)} className="min-h-12 w-full rounded-input border border-rim bg-white px-4">
                <option value="">All departments</option>
                {(structure.data?.departments ?? []).filter((d) => d.active).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <TextField label="Submitted from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            <TextField label="Submitted to" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} error={badRange ? "The end date must be on or after the start date." : undefined} />
          </section>
        )}
        <List
          paged={paged}
          showWho
          href={(r) => `/approvals/${r.id}`}
          row={(r) => (r.kind === "outdoor" || r.kind === "punch_fix" ? <DirectDecision r={r} onDone={() => { void paged.reload(); void summary.mutate(); }} /> : null)}
          empty={
            <EmptyState
              art="fact_check"
              title={filtered ? "No requests match these filters" : status ? "No requests here" : "Nothing waiting for you"}
              body=""
            />
          }
        />
          </>
        )}
      </div>
    </>
  );
}

type Pending = { kind: "decide"; decision: Decision } | { kind: "withdrawal" | "cancellation"; accept: boolean } | { kind: "reassign" } | null;

export function ApprovalDetail({ id }: { id: string }) {
  const { context } = useSession();
  const tz = context?.org.timezone ?? "Asia/Kolkata";
  const c = caps(context);
  const [r, setR] = useState<RequestDetail | null>(null);
  const [error, setError] = useState<ApiError | Error | null>(null);
  const [needsReason, setNeedsReason] = useState(false);
  const [openReason, setOpenReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "warning"; text: string } | null>(null);

  const open = useCallback(
    async (reason: string | null) => {
      setBusy(true);
      setError(null);
      try {
        const res = await rpc<RequestDetail>("open_request_for_review", { p_request_id: id, p_reason: reason });
        setR(res);
        setNeedsReason(false);
      } catch (e) {
        if (e instanceof ApiError && e.code === "VALIDATION_FAILED" && e.fieldErrors.reason) setNeedsReason(true);
        else setError(e instanceof Error ? e : new Error(String(e)));
      } finally {
        setBusy(false);
      }
    },
    [id],
  );
  useEffect(() => {
    // Opening locks the current revision for review; do it once on arrival.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading data on mount
    void open(null);
  }, [open]);

  const write = async (fn: string, args: Record<string, unknown>, done: string) => {
    try {
      const res = await rpc<RequestDetail>(fn, { p_request_id: id, p_expected_version: r!.version, ...args });
      setPending(null);
      setNotice({ tone: "success", text: done });
      // Decisions return the request; re-open only if it still needs a decision.
      if (res && typeof res === "object" && "state" in res) setR((old) => ({ ...(old as RequestDetail), ...res }));
    } catch (e) {
      if (e instanceof ApiError && e.code === "STALE_VERSION") {
        setPending(null);
        setNotice({ tone: "warning", text: "This request changed while you were looking. We reloaded it." });
        await open(null);
        return;
      }
      throw e;
    }
  };

  const title = "Review request";
  if (needsReason)
    return (
      <>
        <PageTitle title={title} back="/approvals" />
        <div className="mx-auto flex max-w-xl md:max-w-3xl lg:max-w-none flex-col gap-4 p-page">
          <Banner tone="warning">This request has no approver. As Admin you can review it yourself; say why. Reviewing locks the current version.</Banner>
          <TextArea label="Reason" value={openReason} onChange={setOpenReason} error={openReason.trim() ? null : undefined} rows={3} />
          <Button busy={busy} disabled={!openReason.trim()} onClick={() => open(openReason.trim())}>
            Review it myself
          </Button>
        </div>
      </>
    );
  if (error)
    return (
      <>
        <PageTitle title={title} back="/approvals" />
        <ErrorState
          message={error instanceof ApiError && error.code === "ACCESS_DENIED" ? "You cannot review this request." : msg(error, "Could not open this request.")}
          onRetry={() => open(null)}
        />
      </>
    );
  if (!r)
    return (
      <>
        <PageTitle title={title} back="/approvals" />
        <LoadingState />
      </>
    );

  const adminFallback = r.authority === "admin";
  const conflicts = r.attendance_conflicts ?? 0;
  const panel = reviewerPanel(r.state, c.canReview);
  const bal = r.balance?.[0];

  return (
    <>
      <PageTitle title={title} back="/approvals" />
      <div className="mx-auto flex max-w-xl md:max-w-3xl lg:max-w-none flex-col gap-4 p-page pb-32">
        {notice && <Banner tone={notice.tone}>{notice.text}</Banner>}
        <Header r={r} who extra={adminFallback ? <StatusChip label="Admin fallback" tone="warning" /> : null} />
        {r.kind === "leave" && bal && (
          <SectionCard className="bg-leave-card">
            <KeyValue k="Left after this request" v={bal.available == null ? "No limit" : daysLabel(bal.available)} />
            <KeyValue k="This request" v={daysLabel(r.units)} />
          </SectionCard>
        )}
        {conflicts > 0 && (
          <Banner tone="warning">
            {r.employee.name} already has attendance on {conflicts} of these day{conflicts === 1 ? "" : "s"}. Resolve it before approving.
          </Banner>
        )}
        <Proof r={r} review />
        <Details r={r} timeZone={tz} />
        <Timeline events={r.events ?? []} timeZone={tz} ownerId={r.employee.id} />

        {panel === "readonly" && <p className="text-body-md text-text-secondary">Only HR or Admin can approve, return or reject requests.</p>}
        {panel === "decide" && (
          <div className="flex flex-col gap-2">
            <Button disabled={conflicts > 0} onClick={() => setPending({ kind: "decide", decision: "approve" })}>
              Approve
            </Button>
            <Button variant="outlined" onClick={() => setPending({ kind: "decide", decision: "return" })}>
              Return for changes
            </Button>
            <Button variant="outlined" className="text-error" onClick={() => setPending({ kind: "decide", decision: "reject" })}>
              Not approve
            </Button>
          </div>
        )}
        {panel === "withdrawal" && (
          <div className="flex flex-col gap-2">
            <p className="text-body-md">The employee asked to withdraw this request.</p>
            <Button onClick={() => setPending({ kind: "withdrawal", accept: true })}>Accept withdrawal</Button>
            <Button variant="outlined" onClick={() => setPending({ kind: "withdrawal", accept: false })}>
              Decline withdrawal
            </Button>
          </div>
        )}
        {panel === "cancellation" && (
          <div className="flex flex-col gap-2">
            <p className="text-body-md">The employee asked to cancel this approved leave. It stays booked until you decide.</p>
            <Button onClick={() => setPending({ kind: "cancellation", accept: true })}>Approve cancellation</Button>
            <Button variant="outlined" onClick={() => setPending({ kind: "cancellation", accept: false })}>
              Keep the leave approved
            </Button>
          </div>
        )}
        {c.isAdmin && panel !== "none" && (
          <Button variant="text" onClick={() => setPending({ kind: "reassign" })}>
            Assign another approver
          </Button>
        )}
      </div>

      {pending?.kind === "decide" && (
        <ReasonSheet
          title={pending.decision === "approve" ? "Approve this request?" : pending.decision === "return" ? "Return for changes" : "Not approve this request?"}
          body={
            pending.decision === "return"
              ? "Say what needs to change. The employee can edit and send it again."
              : adminFallback
                ? "You are deciding as Admin without being the approver, so a reason is required."
                : undefined
          }
          confirm={pending.decision === "approve" ? "Approve" : pending.decision === "return" ? "Return" : "Not approve"}
          danger={pending.decision === "reject"}
          required={reasonRequired(pending.decision, adminFallback)}
          onClose={() => setPending(null)}
          onConfirm={(reason) =>
            write(
              "decide_request",
              { p_decision: pending.decision, p_reason: reason || null },
              pending.decision === "approve" ? "Approved." : pending.decision === "return" ? "Returned for changes." : "Marked not approved.",
            )
          }
        />
      )}
      {(pending?.kind === "withdrawal" || pending?.kind === "cancellation") && (
        <ReasonSheet
          title={
            pending.kind === "withdrawal"
              ? pending.accept
                ? "Accept the withdrawal?"
                : "Decline the withdrawal?"
              : pending.accept
                ? "Approve the cancellation?"
                : "Keep the leave approved?"
          }
          confirm={pending.accept ? "Confirm" : "Decline"}
          required={reasonRequired(pending.accept ? "accept" : "decline", adminFallback)}
          onClose={() => setPending(null)}
          onConfirm={(reason) =>
            write(
              pending.kind === "withdrawal" ? "resolve_withdrawal" : "resolve_cancellation",
              { p_accept: pending.accept, p_reason: reason || null },
              pending.kind === "withdrawal"
                ? pending.accept
                  ? "Withdrawal accepted."
                  : "Withdrawal declined."
                : pending.accept
                  ? "Cancellation approved."
                  : "Leave kept approved.",
            )
          }
        />
      )}
      {pending?.kind === "reassign" && (
        <ReassignSheet
          current={r.reviewer?.id ?? null}
          requester={r.employee.id}
          onClose={() => setPending(null)}
          onConfirm={async (who, reason) => {
            await write("reassign_request", { p_new_reviewer_id: who, p_reason: reason }, "Approver changed.");
            await open(null).catch(() => undefined);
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
    <Sheet title="Assign another approver" onClose={onClose}>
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
