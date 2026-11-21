import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { dismissToast, useStore, type Page } from "../lib/store";
import type { Basis } from "../lib/types";

export const sections: { page: Exclude<Page, "home">; label: string; color: string; blurb: string; key: string }[] = [
  { page: "overview", label: "PC overview", color: "var(--color-sec-overview)", blurb: "Health, top consumers and what needs a look", key: "1" },
  { page: "resources", label: "Resource manager", color: "var(--color-sec-resources)", blurb: "Applications, their processes and safe actions", key: "2" },
  { page: "dev", label: "Dev environments", color: "var(--color-sec-dev)", blurb: "Running projects, services and previews", key: "3" },
  { page: "storage", label: "Storage explorer", color: "var(--color-sec-storage)", blurb: "Drives, folders and project footprints", key: "4" },
  { page: "insights", label: "Insights and history", color: "var(--color-sec-insights)", blurb: "What happened, when, and the evidence", key: "5" },
  { page: "settings", label: "Settings", color: "var(--color-sec-settings)", blurb: "Monitoring, safety, previews and appearance", key: "6" },
];

export const sectionOf = (page: Page) => sections.find((s) => s.page === page);

type Variant = "quiet" | "primary" | "danger" | "ghost" | "outline";

const variants: Record<Variant, string> = {
  quiet: "bg-raised text-ink hover:bg-hover",
  primary: "btn-primary text-deep font-semibold",
  danger: "border border-alarm/70 text-alarm hover:border-alarm hover:bg-alarm/15",
  ghost: "text-dim hover:text-ink hover:bg-raised",
  outline: "border border-line-strong text-ink hover:bg-raised hover:border-ink",
};

export function Button({ variant = "quiet", size = "md", className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" }) {
  const pad = size === "sm" ? "h-7 px-2.5 t-small" : "h-8 px-3.5";
  return (
    <button
      type="button"
      className={`btn inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[var(--radius-ctl)] font-medium whitespace-nowrap disabled:cursor-default disabled:opacity-40 ${pad} ${variants[variant]} ${className}`}
      {...rest}
    />
  );
}

export function Badge({ tone = "neutral", children, title }: { tone?: "neutral" | "ok" | "warn" | "alarm" | "info" | "accent"; children: ReactNode; title?: string }) {
  const color = {
    neutral: "text-dim border-line-strong bg-raised/60",
    ok: "text-ok border-ok/35 bg-ok/10",
    warn: "text-warn border-warn/35 bg-warn/10",
    alarm: "text-alarm border-alarm/45 bg-alarm/10",
    info: "text-ram border-ram/35 bg-ram/10",
    accent: "text-accent border-accent/35 bg-accent/10",
  }[tone];
  return (
    <span title={title} className={`inline-flex items-center rounded-[3px] border px-1.5 t-small font-medium whitespace-nowrap ${color}`}>
      {children}
    </span>
  );
}

const basisText: Record<Basis, { label: string; tone: "ok" | "neutral" | "warn"; detail: string }> = {
  package: { label: "Confirmed", tone: "ok", detail: "Runs inside this app's installed package" },
  path: { label: "Confirmed", tone: "ok", detail: "Same program file" },
  name: { label: "Name only", tone: "warn", detail: "Windows didn't reveal the file, so only the name matched" },
  parent: { label: "Started by it", tone: "neutral", detail: "Inferred: started by this app, directly or through a shell" },
  project: { label: "Project folder", tone: "neutral", detail: "Inferred from the working folder and command line" },
};

export function BasisBadge({ basis }: { basis: Basis }) {
  const b = basisText[basis];
  return (
    <Badge tone={b.tone} title={b.detail}>
      {b.label}
    </Badge>
  );
}

export function basisDetail(basis: Basis) {
  return basisText[basis].detail;
}

export function Meter({ value, max, color, label }: { value: number; max: number; color: string; label?: string }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="meter" role={label ? "img" : undefined} aria-label={label}>
      <span style={{ width: `${pct}%`, background: color }} />
    </div>
  );
}

export function PageHeader({ page, title, summary, children }: { page: Page; title: string; summary?: ReactNode; children?: ReactNode }) {
  const s = sectionOf(page);
  return (
    <header className="relative flex flex-wrap items-end gap-x-6 gap-y-2 px-6 pt-6 pb-4">
      <span aria-hidden className="absolute inset-x-6 bottom-0 h-px bg-line" />
      <span aria-hidden className="absolute bottom-0 left-6 h-[3px] w-12" style={{ background: s?.color }} />
      <div className="min-w-0">
        <h1 className="t-title flex items-center gap-3">
          <span aria-hidden className="h-[18px] w-1.5 rounded-[1px]" style={{ background: s?.color }} />
          {title}
        </h1>
        {summary && <div className="pt-1 pl-[18px] text-dim">{summary}</div>}
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div>
    </header>
  );
}

export function Tabs<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="seg flex gap-0.5 rounded-[var(--radius-ctl)] border border-line bg-deep p-[2px]">
      {options.map(([v, text]) => (
        <button
          key={v}
          role="tab"
          aria-selected={value === v}
          onClick={() => onChange(v)}
          className={`h-7 cursor-pointer rounded-[3px] px-3 whitespace-nowrap ${value === v ? "text-ink" : "text-dim hover:bg-raised hover:text-ink"}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export function Panel({ title, action, children, className = "" }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel rounded-[var(--radius-panel)] border border-line ${className}`}>
      {(title || action) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line/70 px-4 py-2.5">
          {title && <h2 className="t-heading whitespace-nowrap">{title}</h2>}
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">{action}</div>
        </div>
      )}
      {children}
    </section>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-4 py-6 text-center">
      <p className="t-heading">{title}</p>
      {children && <div className="mx-auto max-w-md pt-1 text-dim">{children}</div>}
    </div>
  );
}

/** A modal confirmation. With `requireText`, the confirm button stays disabled until that text is typed. */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  tone = "primary",
  requireText,
  busy,
  onConfirm,
  onCancel,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  tone?: "primary" | "danger";
  requireText?: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState("");
  useEffect(() => ref.current?.showModal(), []);
  const ready = !requireText || typed.trim().toLowerCase() === requireText.trim().toLowerCase();
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onCancel();
      }}
      className="dialog-pop m-auto w-[min(480px,calc(100vw-32px))] rounded-[var(--radius-panel)] border border-line-strong bg-panel p-6 text-ink shadow-[0_30px_60px_-24px_rgb(0_0_0/0.9)]"
    >
      <h2 className="t-title pb-2">{title}</h2>
      <div className="space-y-2 text-dim">{children}</div>
      {requireText && (
        <label className="block pt-3">
          <span className="text-dim">
            Type <span className="font-semibold text-ink">{requireText}</span> to confirm
          </span>
          <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} className="mt-1 h-8 w-full rounded-[var(--radius-ctl)] bg-raised px-2.5" />
        </label>
      )}
      <div className="flex justify-end gap-2 pt-4">
        <Button autoFocus={!requireText} onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button variant={tone === "danger" ? "danger" : "primary"} disabled={busy || !ready} onClick={onConfirm}>
          {busy ? "Working" : confirmLabel}
        </Button>
      </div>
    </dialog>
  );
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-[min(420px,calc(100vw-32px))] flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className="pointer-events-auto flex items-start gap-3 rounded-[var(--radius-panel)] border border-line-strong bg-raised px-4 py-3 shadow-[0_20px_40px_-18px_rgb(0_0_0/0.9)] drawer-enter"
        >
          <span aria-hidden className={`mt-[6px] size-2 shrink-0 rounded-[1.5px] ${t.tone === "ok" ? "bg-ok" : t.tone === "warn" ? "bg-warn" : "bg-alarm"}`} />
          <p className="flex-1">{t.text}</p>
          <button className="grid size-6 cursor-pointer place-items-center rounded-[3px] text-dim hover:bg-hover hover:text-ink" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
            <Glyph name="close" />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Labelled value pair used in inspectors. */
export function Fact({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[132px_1fr] gap-3 py-1">
      <dt className="text-dim">{label}</dt>
      <dd className={`min-w-0 break-words ${mono ? "t-path" : ""}`}>{children}</dd>
    </div>
  );
}

const glyphs = {
  close: "M4 4l8 8M12 4l-8 8",
  home: "M2.5 7.5L8 3l5.5 4.5M4 6.5V13h3V9.5h2V13h3V6.5",
  plus: "M8 3v10M3 8h10",
  minus: "M3 8h10",
  right: "M6 4l4 4-4 4",
  down: "M4 6l4 4 4-4",
};

/** Small drawn marks for controls, one stroke weight throughout. */
export function Glyph({ name, size = 14 }: { name: keyof typeof glyphs; size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square">
      <path d={glyphs[name]} />
    </svg>
  );
}
