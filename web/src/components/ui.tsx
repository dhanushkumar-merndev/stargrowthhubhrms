"use client";

// Shared building blocks in the cream and red style. Colours, radii and
// shadows come from the tokens in app/globals.css.

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { hasPreviousAppPage } from "@/lib/back-navigation";
import { Glyph } from "./glyphs";
import { Icon, hasIcon } from "./icons";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

/** A line icon by name; `big` names without an icon (holiday1…) are illustrations. */
export function Art({ name, size = 24, big = false, alt = "", className = "text-primary" }: { name: string; size?: number; big?: boolean; alt?: string; className?: string }) {
  if (!big || hasIcon(name)) return <Icon name={name} size={size} alt={alt} className={cx("shrink-0", className)} />;
  // eslint-disable-next-line @next/next/no-img-element -- tiny local SVGs; next/image adds nothing here
  return <img src={`/illustrations/${name}.svg`} width={size} height={size} alt={alt} draggable={false} loading="lazy" />;
}

/** The app's own logo. Never recoloured or replaced. */
export function Logo({ size = 40, className }: { size?: number; className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- one small local file
  return <img src={size > 72 ? "/icons/logo.png" : "/icons/logo-144.png"} width={size} height={size} alt="" draggable={false} className={cx("shrink-0", className)} />;
}

export function initialsOf(name: string | null | undefined): string {
  return (name || "?")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

const AVATAR = ["bg-people-card text-people-action", "bg-leave-card text-leave-action", "bg-documents-card text-documents-action"];

/** Initials in a warm circle; the tint is steady for a person. */
export function Avatar({ name, size = 40, className }: { name: string | null | undefined; size?: number; className?: string }) {
  const tint = AVATAR[[...(name ?? "")].reduce((n, c) => n + c.charCodeAt(0), 0) % AVATAR.length];
  return (
    <span aria-hidden className={cx("inline-grid shrink-0 place-items-center rounded-full font-semibold", tint, className)} style={{ width: size, height: size, fontSize: Math.round(size * 0.35) }}>
      {initialsOf(name)}
    </span>
  );
}

export function PageTitle({ title, back, action }: { title: string; back?: string | (() => void); action?: ReactNode }) {
  const router = useRouter();
  return (
    <header className="flex items-center gap-2 px-page pb-4 pt-5 md:pb-5 md:pt-7">
      {back !== undefined && (
        <button
          type="button"
          aria-label="Back"
          className="press grid size-11 shrink-0 place-items-center rounded-full border border-border bg-surface text-text hover:border-rim"
          onClick={() => {
            if (typeof back === "function") back();
            else if (hasPreviousAppPage()) router.back();
            else router.replace(back);
          }}
        >
          <Glyph name="arrow_back" size={21} />
        </button>
      )}
      <h1 className="display min-w-0 flex-1 text-[clamp(27px,3vw,38px)] text-text">{title}</h1>
      {action}
    </header>
  );
}

export function SectionCard({ children, className, onClick }: { children: ReactNode; className?: string; onClick?: () => void }) {
  const cls = cx("panel block w-full p-4 text-left sm:p-card", onClick && "press", className);
  return onClick ? (
    <button type="button" onClick={onClick} className={cls}>
      {children}
    </button>
  ) : (
    <section className={cls}>{children}</section>
  );
}

export function SectionHeader({ title, href, moreLabel }: { title: string; href?: string; moreLabel?: string }) {
  return (
    <div className="flex items-center">
      <h2 className="flex-1 text-title-md font-semibold tracking-[-0.02em]">{title}</h2>
      {href && (
        <Link href={href} aria-label={moreLabel ?? `Open ${title}`} className="grid size-11 place-items-center text-primary">
          <Glyph name="north_east" />
        </Link>
      )}
    </div>
  );
}

export function CountBadge({ text, tone = "error" }: { text: string; tone?: "error" | "primary" }) {
  return (
    <span className={cx("min-w-6 rounded-full px-2 py-0.5 text-center text-[12px] font-semibold text-white", tone === "error" ? "bg-error" : "bg-primary")}>
      {text}
    </span>
  );
}

export function ActionRow({
  art,
  label,
  subtitle,
  tile,
  href,
  onClick,
  badge,
}: {
  art: string;
  label: string;
  subtitle?: string;
  tile: string;
  href?: string;
  onClick?: () => void;
  badge?: string;
}) {
  const body = (
    <>
      <span className={cx("grid size-icon-tile shrink-0 place-items-center rounded-xl", tile)}>
        <Art name={art} size={22} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold text-text">{label}</span>
        {subtitle && <span className="mt-0.5 block text-body-sm text-text-secondary">{subtitle}</span>}
      </span>
      {badge && <CountBadge text={badge} />}
      <Glyph name="chevron_right" size={20} className="text-text-secondary" />
    </>
  );
  const cls = "panel press lift flex w-full items-center gap-3.5 p-3 text-left";
  return href ? (
    <Link href={href} className={cls}>
      {body}
    </Link>
  ) : (
    <button type="button" onClick={onClick} className={cls}>
      {body}
    </button>
  );
}

export function Pill({ label, color, href, onClick }: { label: string; color: string; href?: string; onClick?: () => void }) {
  const cls = cx("inline-flex min-h-12 items-center rounded-full px-[22px] py-3 text-[17px] font-semibold text-white", color);
  return href ? (
    <Link href={href} className={cls} onClick={(e) => e.stopPropagation()}>
      {label}
    </Link>
  ) : (
    <button
      type="button"
      className={cls}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
    >
      {label}
    </button>
  );
}

export interface ModuleAction {
  label: string;
  href: string;
}

/** Accordion card (cards.dart ModuleCard). */
export function ModuleCard({
  title,
  subtitle,
  card,
  action,
  art,
  expanded,
  onToggle,
  actions,
}: {
  title: string;
  subtitle: string;
  card: string;
  action: string;
  art: string;
  expanded: boolean;
  onToggle: () => void;
  actions: ModuleAction[];
}) {
  const panel = useId();
  return (
    <div className={cx("rounded-card p-card pr-3", card)}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={panel}
        className="flex w-full items-start gap-2 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="line-clamp-2 text-headline-md font-medium leading-[1.2] text-text">{title}</span>
            <Glyph
              name="expand_more"
              size={28}
              className={cx("shrink-0 text-text transition-transform duration-[180ms] motion-reduce:transition-none", expanded && "rotate-180")}
            />
          </span>
          <span className="mt-2 block text-[16px] leading-[1.35] text-text">{subtitle}</span>
        </span>
        <Art name={art} size={96} big />
      </button>
      {expanded && actions.length > 0 && (
        <div id={panel} className="mt-4 flex flex-wrap gap-3">
          {actions.map((a) => (
            <Pill key={a.label} label={a.label} color={action} href={a.href} />
          ))}
        </div>
      )}
    </div>
  );
}

export type Tone = "success" | "warning" | "error" | "info" | "neutral";
const TONES: Record<Tone, string> = {
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  error: "bg-error-soft text-error",
  info: "bg-info-soft text-info",
  neutral: "bg-sunken text-text-secondary",
};

export function StatusChip({ label, tone }: { label: string; tone: Tone }) {
  return <span className={cx("inline-flex shrink-0 items-center rounded-[9px] px-2.5 py-1 text-[12px] font-semibold leading-[1.35]", TONES[tone])}>{label}</span>;
}

export function Banner({ children, tone = "error" }: { children: ReactNode; tone?: "error" | "warning" | "success" | "info" }) {
  const cls = {
    error: "bg-error-soft text-error",
    warning: "bg-warning-soft text-warning",
    success: "bg-success-soft text-success",
    info: "bg-info-soft text-info",
  }[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={cx("rounded-input px-4 py-3 text-body-md font-medium", cls)}>
      {children}
    </div>
  );
}

export function Spinner({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} className={cx("animate-spin", className)} aria-hidden>
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity=".25" strokeWidth="2.4" />
      <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "filled" | "outlined" | "text" | "danger"; busy?: boolean };

export function Button({ variant = "filled", busy, disabled, className, children, ...rest }: ButtonProps) {
  const v = {
    filled: "min-h-12 bg-primary text-white shadow-[0_1px_2px_rgb(140_26_21/0.25)] hover:bg-primary-deep disabled:bg-border disabled:text-placeholder disabled:shadow-none",
    danger: "min-h-12 bg-error text-white disabled:opacity-50",
    outlined: "min-h-12 border border-rim bg-surface text-text hover:border-primary/50 disabled:opacity-50",
    text: "min-h-11 text-primary hover:bg-primary-soft disabled:opacity-50",
  }[variant];
  return (
    <button
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cx("press inline-flex items-center justify-center gap-2 rounded-button px-4 text-[15px] font-semibold", v, className)}
    >
      {busy ? <Spinner /> : children}
    </button>
  );
}

type FieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, "size"> & {
  label: string;
  error?: string | null;
  hint?: string;
  icon?: string;
  revealable?: boolean;
};

export function TextField({ label, error, hint, icon, revealable, type, id, className, ...rest }: FieldProps) {
  const auto = useId();
  const fid = id ?? auto;
  const [shown, setShown] = useState(false);
  const describedBy = error ? `${fid}-err` : hint ? `${fid}-hint` : undefined;
  return (
    <div className={className}>
      <label htmlFor={fid} className="mb-1.5 block text-body-md font-medium text-text-secondary">
        {label}
      </label>
      <div
        className={cx(
          "flex items-center rounded-input border bg-white focus-within:outline-2 focus-within:outline-primary",
          error ? "border-error" : "border-rim",
        )}
      >
        {icon && (
          <span className="pl-3.5">
            <Art name={icon} size={20} />
          </span>
        )}
        <input
          {...rest}
          id={fid}
          type={revealable ? (shown ? "text" : "password") : type}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className="min-h-12 w-full min-w-0 flex-1 bg-transparent px-3.5 py-3 text-body-lg text-text outline-none placeholder:text-placeholder"
        />
        {revealable && (
          <button
            type="button"
            onClick={() => setShown((s) => !s)}
            aria-label={shown ? "Hide password" : "Show password"}
            className="grid size-12 place-items-center text-text-secondary"
          >
            <Glyph name={shown ? "visibility_off" : "visibility"} />
          </button>
        )}
      </div>
      {error ? (
        <p id={`${fid}-err`} className="mt-1 text-body-sm text-error">
          {error}
        </p>
      ) : hint ? (
        <p id={`${fid}-hint`} className="mt-1 text-body-sm text-text-secondary">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** states.dart: loading / empty / error placeholders. */
export function LoadingState({ label = "Loading" }: { label?: string }) {
  return (
    <div role="status" className="grid place-items-center gap-3 py-16 text-primary">
      <Spinner size={32} />
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function EmptyState({ art = "inbox", title, body }: { art?: string; title: string; body?: string }) {
  return (
    <div className="grid place-items-center gap-2 px-6 py-14 text-center">
      <span className="grid size-[76px] place-items-center rounded-full bg-primary-soft">
        <Art name={art} size={34} />
      </span>
      <p className="mt-2 text-title-md font-semibold">{title}</p>
      {body && <p className="text-body-md text-text-secondary">{body}</p>}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="grid place-items-center gap-3 px-6 py-14 text-center">
      <span className="grid size-[76px] place-items-center rounded-full bg-primary-soft">
        <Art name="cloud_off" size={34} />
      </span>
      <p className="text-body-lg text-text">{message}</p>
      {onRetry && (
        <Button variant="outlined" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

/** dialogs.dart: bottom sheet on phones, centred dialog on wider screens. */
export function Sheet({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  // Keyboard focus moves into the sheet, so that Escape and Tab work in it, and back when it closes.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    if (!box.current?.contains(before)) box.current?.focus({ preventScroll: true });
    return () => {
      if (before?.isConnected && (document.activeElement === document.body || !document.activeElement)) before.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div
      ref={box}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onKeyDown={(e) => e.key === "Escape" && onClose()}
      className="fixed inset-0 z-50 flex items-end justify-center outline-none appear bg-[#2b1a17]/45 backdrop-blur-[5px] sm:items-center"
    >
      <div className="rise max-h-[92dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-[24px] border border-border bg-surface px-5 pb-[calc(24px+env(safe-area-inset-bottom))] shadow-2xl sm:rounded-[24px] sm:px-6 sm:pb-6">
        <div className="sticky top-0 z-10 mb-4 flex items-center justify-between gap-3 border-b border-border bg-surface py-3.5">
          <h2 className="text-[19px] font-semibold tracking-[-0.02em]">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="press grid size-11 shrink-0 place-items-center rounded-full bg-sunken text-text">
            <Glyph name="close" size={20} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** pill_tabs.dart: a row of filter pills. */
export function PillTabs<K extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: readonly { id: K; label: string }[];
  value: K;
  onChange: (k: K) => void;
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none] md:flex-wrap [&::-webkit-scrollbar]:hidden">
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          type="button"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cx(
            "press min-h-10 shrink-0 rounded-full px-4 text-body-md font-semibold",
            value === t.id ? "bg-primary text-white" : "border border-border bg-surface text-text hover:border-rim",
          )}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** Pills that open sibling pages (My work: Tasks, Daily report). */
export function LinkTabs({ label, tabs, current }: { label: string; tabs: readonly { href: string; label: string }[]; current: string }) {
  return (
    <nav aria-label={label} className="flex flex-wrap gap-2">
      {tabs.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={t.href === current ? "page" : undefined}
          className={cx("press inline-flex min-h-10 items-center rounded-full px-4 text-body-md font-semibold", t.href === current ? "bg-primary text-white" : "border border-border bg-surface text-text hover:border-rim")}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

/** A multi-line text field with the same label/error layout as TextField. */
export function TextArea({
  label,
  value,
  onChange,
  error,
  hint,
  rows = 4,
  maxLength = 500,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string | null;
  hint?: string;
  rows?: number;
  maxLength?: number;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-body-md font-medium text-text-secondary">
        {label}
      </label>
      <textarea
        id={id}
        value={value}
        maxLength={maxLength}
        rows={rows}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-err` : hint ? `${id}-hint` : undefined}
        className={cx(
          "w-full rounded-input border bg-white px-3.5 py-3 text-body-lg outline-none focus:outline-2 focus:outline-primary",
          error ? "border-error" : "border-rim",
        )}
      />
      {error ? (
        <p id={`${id}-err`} className="mt-1 text-body-sm text-error">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="mt-1 text-body-sm text-text-secondary">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** cards.dart KeyValueRow. */
export function KeyValue({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="flex flex-1 items-start justify-between gap-4 border-b border-border py-2.5 last:border-0">
      <span className="text-body-md text-text-secondary">{k}</span>
      <span className="text-right text-body-md font-medium text-text">{v}</span>
    </div>
  );
}
