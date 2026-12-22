"use client";

// "More tools": what HR and Admin open now and then, as plain tiles under
// short headings. Everything used daily is in the sidebar and is not repeated.

import { moreTools } from "@/lib/menu";
import { useSession } from "@/lib/session";
import { ActionRow, EmptyState, PageTitle } from "../ui";

export function Action() {
  const { caps } = useSession();
  const sections = moreTools(caps);
  return (
    <>
      <PageTitle title="More tools" back="/home" />
      <div className="mx-auto flex max-w-xl flex-col gap-6 px-page pb-6 md:max-w-3xl lg:max-w-6xl">
        {sections.length === 0 && <EmptyState art="lock" title="Only for HR and Admin" />}
        {sections.map((s) => (
          <section key={s.title} aria-label={s.title}>
            <h2 className="mb-2.5 text-title-md font-semibold tracking-[-0.02em]">{s.title}</h2>
            <div className="flex flex-col gap-2 md:grid md:grid-cols-2 md:gap-3 lg:grid-cols-4">
              {s.items.map((it) => (
                <ActionRow key={it.href} art={it.art} label={it.label} subtitle={it.hint} tile="bg-primary-soft" href={it.href} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
