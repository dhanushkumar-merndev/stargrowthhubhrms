"use client";

// "My profile": what HR keeps about the person. Only to read; HR and Admin
// change it on the person's page (People).

import Link from "next/link";
import { shiftDaysLabel } from "@/lib/admin";
import { dayLabel } from "@/lib/attendance";
import { EMPLOYMENT, type Profile, PRIVATE_FIELDS } from "@/lib/people";
import { caps, roleLabel } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { useRpc } from "@/lib/use-rpc";
import { Avatar } from "../files";
import { Art, ErrorState, KeyValue, LoadingState, PageTitle, SectionCard, StatusChip } from "../ui";

const msg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

const hhmm = (t: string | null | undefined) => (t ? t.slice(0, 5) : "—");

/* ───────────────────────── Profile ───────────────────────── */

export function ProfileScreen() {
  const { context } = useSession();
  const q = useRpc<Profile>("get_my_profile", {});

  if (q.error) return <><PageTitle title="My profile" back="/home" /><ErrorState message={msg(q.error, "Could not load your profile.")} onRetry={() => q.mutate()} /></>;
  if (!q.data) return <><PageTitle title="My profile" back="/home" /><LoadingState /></>;
  const p = q.data;

  const canEditWork = caps(context).canMasterData;
  const hasPrivate = PRIVATE_FIELDS.some((f) => String(p.private?.[f.key] ?? "").trim() !== "");
  const settingsLink = (
    <Link href="/settings" className="inline-flex min-h-12 items-center gap-1.5 rounded-full px-3 text-[15px] font-semibold text-primary">
      <Art name="settings" size={20} />
      Settings
    </Link>
  );

  return (
    <>
      <PageTitle title="My profile" back="/home" action={settingsLink} />
      <div className="mx-auto flex max-w-xl flex-col gap-4 p-page md:max-w-3xl lg:max-w-none">
        <SectionCard>
          <div className="flex items-center gap-4">
            <Avatar name={p.name} versionId={p.avatar_file_version_id} size={72} />
            <div className="min-w-0 flex-1">
              <p className="text-title-lg font-medium">{p.name}</p>
              <p className="text-body-md text-text-secondary">
                {p.code}
                {p.designation ? ` · ${p.designation}` : ""}
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <StatusChip label={roleLabel(p.role)} tone="info" />
                {p.position_label === "manager" && <StatusChip label="Manager" tone="neutral" />}
              </div>
            </div>
          </div>
        </SectionCard>

        <SectionCard>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-title-sm font-semibold">Work</h2>
            {canEditWork && context && (
              <Link href={`/employees/${context.employee.id}`} className="inline-flex min-h-10 items-center gap-1 px-2 font-semibold text-primary">
                Edit
              </Link>
            )}
          </div>
          {p.department && <KeyValue k="Department" v={p.department.name} />}
          {p.team && <KeyValue k="Team" v={p.team.name} />}
          {p.manager && <KeyValue k="Reports to" v={p.manager.name} />}
          <KeyValue k="Office" v={p.office?.name ?? "Not assigned"} />
          <KeyValue k="Shift" v={p.shift ? `${p.shift.name} · ${hhmm(p.shift.start_local)}–${hhmm(p.shift.end_local)}` : "Not assigned"} />
          {p.shift && <KeyValue k="Working days" v={shiftDaysLabel(p.shift.weekly_mask)} />}
          <KeyValue k="Joined" v={p.join_date ? dayLabel(p.join_date) : "—"} />
          {p.employment_type && p.employment_type !== "employee" && <KeyValue k="Works as" v={EMPLOYMENT[p.employment_type] ?? p.employment_type} />}
          {p.university && <KeyValue k="University" v={p.university} />}
          {p.end_date && <KeyValue k="Last day" v={dayLabel(p.end_date)} />}
          {p.business_email && <KeyValue k="Work email" v={p.business_email} />}
          {p.business_phone && <KeyValue k="Work phone" v={p.business_phone} />}
        </SectionCard>

        <SectionCard>
          <h2 className="text-title-sm font-semibold">Personal details</h2>
          <p className="text-body-sm text-text-secondary">Visible only to you, HR and Admin.</p>
          <div className="mt-2">
            {hasPrivate ? (
              PRIVATE_FIELDS.map((f) => {
                const v = p.private?.[f.key];
                return v ? <KeyValue key={f.key} k={f.label} v={f.key === "date_of_birth" ? dayLabel(String(v)) : String(v)} /> : null;
              })
            ) : (
              <p className="py-2 text-body-md text-text-secondary">HR has not added these yet.</p>
            )}
          </div>
        </SectionCard>
        {!canEditWork && <p className="text-center text-body-md text-text-secondary">Something wrong? Tell HR or Admin; they change these details.</p>}
      </div>
    </>
  );
}

