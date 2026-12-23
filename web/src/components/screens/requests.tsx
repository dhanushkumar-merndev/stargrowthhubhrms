"use client";

// A person's own requests: the list, one request, and the pieces the approvals
// page (approvals.tsx) shares. Every write sends the version the screen showed;
// a STALE_VERSION answer reloads instead of overwriting someone else's change.

import Link from "next/link";
import { useState } from "react";
import { ApiError, rpc } from "@/lib/api";
import { dayLabel } from "@/lib/attendance";
import { type LeaveType, SLOT_LABEL, type Slot, daysLabel } from "@/lib/leave";
import {
  type RequestDetail,
  type RequestEvent,
  type RequestRow,
  KIND_ART,
  MY_KINDS,
  MY_STATES,
  myEmptyTitle,
  appendPage,
  currentPayload,
  editHref,
  eventLabel,
  nextCursor,
  ownerActions,
  payloadRows,
  payloadText,
  reasonError,
  requestDates,
  requestTitle,
  returnReason,
  stamp,
  chipOf,
} from "@/lib/requests";
import { money } from "@/lib/people";
import { caps } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { useRpc } from "@/lib/use-rpc";
import { Glyph } from "../glyphs";
import { FileViewer } from "../files";
import { Art, Banner, Button, EmptyState, ErrorState, KeyValue, LoadingState, PageTitle, PillTabs, SectionCard, Sheet, StatusChip, TextArea, cx } from "../ui";

const LIMIT = 25;
const msg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/* ───────────────────────── shared pieces ───────────────────────── */

function RequestCard({ r, href }: { r: RequestRow; href: string }) {
  const s = chipOf(r);
  const art = KIND_ART[r.kind] ?? { tile: "bg-approvals-card", art: "assignment" };
  return (
    <Link href={href} className="flex items-center gap-3 panel p-4 sm:p-card">
      <span className={cx("grid size-12 shrink-0 place-items-center rounded-[14px]", art.tile)}>
        <Art name={art.art} size={26} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span className="truncate font-semibold">{requestTitle(r)}</span>
          <StatusChip label={s.label} tone={s.tone} />
        </span>
        <span className="mt-0.5 block truncate text-body-md text-text-secondary">
          {r.expense ? `${money(r.expense.amount)} · ${dayLabel(r.expense.spent_on)}` : requestDates(r) || "No dates"}
          {r.kind === "leave" && r.units != null ? ` · ${daysLabel(r.units)}` : ""}
          {r.edited ? " · edited" : ""}
        </span>
      </span>
    </Link>
  );
}

/** Keyset paging over list_my_requests and list_request_center. */
export function usePaged<T extends RequestRow = RequestRow>(name: string | null, args: Record<string, unknown>, atKey: string, at: (r: T) => string | null) {
  const first = useRpc<T[]>(name, { ...args, p_limit: LIMIT });
  const listName = name ?? "";
  const key = JSON.stringify(args);
  const [state, setState] = useState<{ key: string; extra: T[]; full: boolean | null }>({ key, extra: [], full: null });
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
      const page = await rpc<T[]>(listName, { ...args, p_limit: LIMIT, [atKey]: c.at, p_before_id: c.id });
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
  /** Reads the first page again without losing later pages already shown. */
  const refresh = () => (state.extra.length ? Promise.resolve() : first.mutate());
  return { rows, error: first.error, moreError: error, hasMore: lastFull, busy, more, reload, refresh };
}

function List({ paged, empty, href }: { paged: ReturnType<typeof usePaged>; empty: React.ReactNode; href: (r: RequestRow) => string }) {
  if (paged.error) return <ErrorState message={msg(paged.error, "Could not load requests.")} onRetry={() => paged.reload()} />;
  if (!paged.rows) return <LoadingState />;
  if (paged.rows.length === 0) return <>{empty}</>;
  return (
    <>
      <ul className="flex flex-col gap-2">
        {paged.rows.map((r) => (
          <li key={r.id}>
            <RequestCard r={r} href={href(r)} />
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
export function Timeline({ events, timeZone, ownerId }: { events: RequestEvent[]; timeZone: string; ownerId: string }) {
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

/** The bills and screenshots sent with an expense. */
function Bills({ r }: { r: RequestDetail }) {
  const [open, setOpen] = useState<number | null>(null);
  const files = currentPayload(r).files;
  const ids = r.kind === "expense" && Array.isArray(files) ? (files as string[]) : [];
  if (!ids.length) return null;
  return (
    <SectionCard>
      <h2 className="mb-2 text-title-sm font-semibold">Bills</h2>
      <div className="flex flex-wrap gap-2">
        {ids.map((id, i) => (
          <Button key={id} variant="outlined" onClick={() => setOpen(i)}>
            <Art name="attach_file" size={18} /> Bill {i + 1}
          </Button>
        ))}
      </div>
      {open != null && <FileViewer versionId={ids[open]} title={`Bill ${open + 1}`} onClose={() => setOpen(null)} />}
    </SectionCard>
  );
}

/** The proof sent with a leave request. */
function Proof({ r }: { r: RequestDetail }) {
  const [open, setOpen] = useState(false);
  const types = useRpc<LeaveType[]>(r.kind === "leave" ? "list_leave_types" : null, { p_include_inactive: true }).data;
  if (r.kind !== "leave") return null;
  const type = types?.find((t) => t.id === r.leave_type?.id);
  const medical = type?.attachment_class === "medical";
  const name = medical ? "Medical certificate" : "Document";
  const id = payloadText(currentPayload(r), "attachment_file_version_id");
  if (!id) return null;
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

export function Details({ r, timeZone }: { r: RequestDetail; timeZone: string }) {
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
          <p className="text-body-md text-text-secondary">{r.kind === "expense" ? "Details" : "Reason"}</p>
          <p className="text-body-lg">{reason}</p>
        </div>
      )}
    </SectionCard>
  );
}

function Header({ r }: { r: RequestDetail }) {
  const s = chipOf(r);
  return (
    <SectionCard>
      <p className="text-title-md font-semibold">{requestTitle(r)}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <StatusChip label={s.label} tone={s.tone} />
        {r.edited && <StatusChip label={`Edited · version ${r.current_revision}`} tone="neutral" />}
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

export function FilterButton({ active, onClick }: { active: number; onClick: () => void }) {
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
        <Bills r={r} />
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
