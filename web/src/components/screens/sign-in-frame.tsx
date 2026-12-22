"use client";

// The sign-in page's frame: the form on cream, beside photos of the group's
// companies. Motion is off for people who ask for less of it or save data.

import { useEffect, useState, type ReactNode } from "react";
import { Glyph } from "../glyphs";
import { Logo, cx } from "../ui";

const SCENES = [
  { key: "valley", name: "Star Managed Farmlands", caption: "Coorg, Karnataka", url: "https://www.starmanagedfarmlands.com" },
  { key: "studio", name: "Star Production House", caption: "Film production", url: "https://starproductionhouse.com" },
  { key: "spaces", name: "Star Spaces", caption: "Interior design", url: "https://starspaces.in" },
];

const lessMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)");
const savesData = () => Boolean((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData);

function Scenery() {
  const [at, setAt] = useState(0);
  const [play, setPlay] = useState(false);
  useEffect(() => {
    const reduced = lessMotion();
    // Starts after the form is on screen, so the video never delays signing in.
    const start = setTimeout(() => setPlay(!reduced?.matches && !savesData()), 600);
    const stop = () => reduced?.matches && setPlay(false);
    reduced?.addEventListener("change", stop);
    return () => {
      clearTimeout(start);
      reduced?.removeEventListener("change", stop);
    };
  }, []);
  const s = SCENES[at];
  const step = (by: number) => setAt((at + by + SCENES.length) % SCENES.length);
  const round = "press grid size-11 shrink-0 place-items-center rounded-full border border-white/45 bg-[#2b1a17]/35 text-white backdrop-blur-md hover:bg-[#2b1a17]/60";
  return (
    <div className="relative isolate h-[230px] overflow-hidden rounded-[22px] bg-[#4a2a22] shadow-lift sm:h-[300px] lg:h-auto lg:min-h-0">
      <div key={s.key} aria-hidden className="appear absolute inset-0 -z-10">
        <div className={cx("scene absolute inset-0", `scene-${s.key}`, play && "scene-moving")} />
        {play && at === 0 && (
          <video autoPlay playsInline muted loop disablePictureInPicture onError={() => setPlay(false)} className="absolute inset-0 size-full object-cover mix-blend-multiply">
            <source src="/scenes/flight.mp4" type="video/mp4" />
            <source src="/scenes/flight.webm" type="video/webm" />
          </video>
        )}
        <div className="absolute inset-0 bg-[linear-gradient(200deg,#b3261e2e_0%,transparent_45%,#3a120ce0_100%)]" />
      </div>
      <div role="group" aria-label="Group companies" className="absolute inset-x-0 bottom-0 flex items-end gap-2 p-4 text-white sm:p-6">
        <div className="mr-auto min-w-0" aria-live="polite">
          <p className="text-body-sm text-white/85">{s.caption}</p>
          <a href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-9 items-center gap-1.5 text-[17px] font-semibold tracking-[-0.02em] sm:text-[20px]">
            {s.name}
            <Glyph name="north_east" size={17} className="shrink-0" />
          </a>
          <div aria-hidden className="mt-1.5 flex gap-1.5">
            {SCENES.map((x, i) => (
              <i key={x.key} className={cx("h-1 rounded-full transition-all duration-300", i === at ? "w-7 bg-white" : "w-3 bg-white/45")} />
            ))}
          </div>
        </div>
        <button type="button" className={round} aria-label="Previous scene" onClick={() => step(-1)}>
          <Glyph name="chevron_right" size={22} className="rotate-180" />
        </button>
        <button type="button" className={round} aria-label="Next scene" onClick={() => step(1)}>
          <Glyph name="chevron_right" size={22} />
        </button>
        <button type="button" className={round} aria-label={play ? "Pause motion" : "Play motion"} onClick={() => setPlay(!play)}>
          <Glyph name={play ? "pause" : "play"} size={20} />
        </button>
      </div>
    </div>
  );
}

export function SignInFrame({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="grid min-h-dvh gap-x-4 p-3 pt-[max(12px,env(safe-area-inset-top))] max-lg:content-start lg:grid-cols-[minmax(0,46fr)_minmax(0,54fr)] lg:p-4">
      <div className="flex flex-col px-3 sm:px-8 lg:px-12">
        <p className="flex items-center gap-3 py-3 lg:pt-6">
          <Logo size={52} />
          <span className="text-[24px] font-bold tracking-[-0.03em]">HRMS</span>
        </p>
        <div className="my-3 lg:hidden">
          <Scenery />
        </div>
        <main className="rise mx-auto my-auto w-full max-w-[430px] py-6">
          <h1 className="display text-[clamp(36px,4vw,54px)]">{title}</h1>
          <p className="mb-7 mt-2.5 text-[16px] text-text-secondary">{subtitle}</p>
          {children}
        </main>
        <footer className="flex flex-wrap items-center justify-between gap-x-4 pb-[max(8px,env(safe-area-inset-bottom))] text-body-sm text-text-secondary">
          <span>HRMS</span>
          <a href="https://www.stargroups.info/companies" target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1 font-medium hover:text-primary">
            Our companies <Glyph name="north_east" size={14} />
          </a>
        </footer>
      </div>
      <div className="hidden lg:grid">
        <Scenery />
      </div>
    </div>
  );
}
