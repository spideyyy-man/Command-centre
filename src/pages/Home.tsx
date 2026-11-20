import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { navigate, useStore } from "../lib/store";
import { bytes, pct, plural } from "../lib/format";
import { sections } from "../components/ui";
import { cssColor, webglAvailable } from "../three/kit";
import { createCorridor, type Corridor } from "../three/corridor";

/** One sentence about the PC right now, built only from live readings. */
function useStatusLine(): string {
  return useStore((s) => {
    const f = s.frame;
    if (!f) return "Reading this PC";
    const warnings = s.insights?.filter((i) => i.severity === "warning") ?? [];
    if (warnings.length) return warnings.length === 1 ? warnings[0].text : `${warnings.length} findings need a look. ${warnings[0].text}`;
    const parts = [`CPU ${pct(f.system.cpu.utility_pct.value)}`, `memory ${pct(f.point.ram)}`];
    if (f.project_count) parts.push(plural(f.project_count, "project") + " running");
    return `Within your limits: ${parts.join(", ")}.`;
  });
}

function GateLine({ page }: { page: string }) {
  const text = useStore((s) => {
    const f = s.frame;
    if (!f) return "";
    switch (page) {
      case "overview":
        return `CPU ${pct(f.system.cpu.utility_pct.value)}, memory ${pct(f.point.ram)}`;
      case "resources":
        return `${plural(f.app_count, "application")} running`;
      case "dev":
        return f.project_count ? `${plural(f.project_count, "project")} running` : "No projects running";
      case "storage": {
        const v = s.volumes?.slice().sort((a, b) => a.free / a.total - b.free / b.total)[0];
        return v ? `${v.root.slice(0, 2)} has ${bytes(v.free)} free` : "Drives";
      }
      case "insights": {
        const n = s.insights?.filter((i) => i.severity === "warning").length ?? 0;
        return n ? `${plural(n, "finding")} to look at` : "Nothing needs a look";
      }
      default:
        return "Monitoring, safety, appearance";
    }
  });
  return <span className="t-small block truncate text-dim">{text}</span>;
}

const num = (i: number) => String(i + 1).padStart(2, "0");
const clampTo = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function Flat({ onEnter }: { onEnter: (i: number) => void }) {
  return (
    <nav aria-label="Sections" className="absolute inset-x-0 top-36 bottom-0 z-10 overflow-y-auto px-8 pb-8">
      <div className="grid max-w-5xl grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {sections.map((s, i) => (
          <button
            key={s.page}
            onClick={() => onEnter(i)}
            className="lift cursor-pointer rounded-[var(--radius-panel)] border border-line p-4 text-left"
            style={{ "--sec": s.color, background: `linear-gradient(160deg, color-mix(in srgb, ${s.color} 14%, var(--color-panel)), var(--color-panel) 60%)` } as CSSProperties}
          >
            <span className="t-small block text-faint">{num(i)}</span>
            <span className="t-heading block">{s.label}</span>
            <span className="block pt-1 text-dim">{s.blurb}</span>
            <span className="block pt-2">
              <GateLine page={s.page} />
            </span>
          </button>
        ))}
      </div>
    </nav>
  );
}

export default function Home() {
  const host = useRef<HTMLDivElement>(null);
  const caption = useRef<HTMLDivElement>(null);
  const rail = useRef<(HTMLButtonElement | null)[]>([]);
  const corridor = useRef<Corridor | null>(null);
  const [focus, setFocus] = useState(-1);
  const [hovered, setHovered] = useState<number | null>(null);
  const [entering, setEntering] = useState<number | null>(null);
  const settings = useStore((s) => s.settings);
  const reduced = useStore((s) => s.reducedMotion);
  const status = useStatusLine();
  const quality = settings?.appearance.quality_3d ?? "high";
  const fpsCap = settings?.performance.fps_cap ?? 60;
  // If the renderer can't start (no GPU, driver problem), the sections stay reachable as a plain grid.
  const [failed, setFailed] = useState(false);
  const use3d = useMemo(() => quality !== "off" && !failed && webglAvailable(), [quality, failed]);
  const shown = hovered ?? focus;

  const enter = (i: number) => {
    if (entering != null) return;
    setEntering(i);
    const go = () => navigate(sections[i].page);
    if (corridor.current) corridor.current.enter(i, go);
    else go();
  };
  const enterRef = useRef(enter);
  enterRef.current = enter;

  useEffect(() => {
    if (!use3d || !host.current) return;
    let c: Corridor;
    try {
      c = createCorridor(host.current, {
        gates: sections.map((s, i) => ({ label: s.label, number: num(i), color: cssColor(s.color.slice(4, -1)) })),
        quality: quality === "low" ? "low" : "high",
        fpsCap,
        reducedMotion: reduced,
        background: cssColor("--color-deep"),
        line: cssColor("--color-line-strong"),
        ink: cssColor("--color-ink"),
        dim: cssColor("--color-dim"),
        onChange: (st) => {
          setFocus(st.focus);
          setHovered(st.hovered);
        },
        onPick: (i) => enterRef.current(i),
        onFrame: (a) => {
          const el = caption.current;
          if (!el) return;
          if (!a || !a.visible) {
            el.style.opacity = "0";
            return;
          }
          el.style.opacity = "1";
          // The caption sits on the corridor side of its gate, so it never covers the portal.
          // Kept clear of the page header and the gate rail whatever the window shape.
          const w = el.offsetWidth;
          const h = el.offsetHeight;
          const x = clampTo(a.side < 0 ? a.x + 20 : a.x - 20 - w, 16, window.innerWidth - w - 16);
          const y = clampTo(a.y - h / 2, 120, window.innerHeight - h - 110);
          el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
        },
      });
    } catch {
      setFailed(true);
      return;
    }
    corridor.current = c;
    return () => {
      c.dispose();
      corridor.current = null;
    };
  }, [use3d, quality, fpsCap, reduced]);

  // On the window, so the keys work before anything has focus.
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (/^[1-6]$/.test(e.key)) {
      enter(Number(e.key) - 1);
      return;
    }
    const c = corridor.current;
    if (!c) return;
    const forward = ["ArrowUp", "ArrowRight", "PageDown", "w", "d"].includes(e.key);
    const back = ["ArrowDown", "ArrowLeft", "PageUp", "s", "a"].includes(e.key);
    if (forward || back) {
      e.preventDefault();
      c.step(forward ? 1 : -1);
    } else if (e.key === "Home") {
      e.preventDefault();
      c.goTo(-1);
    } else if (e.key === "End") {
      e.preventDefault();
      c.goTo(sections.length - 1);
    } else if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement) && shown >= 0) {
      e.preventDefault();
      enter(shown);
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const current = shown >= 0 ? sections[shown] : null;

  return (
    <div ref={host} className="relative h-full overflow-hidden bg-deep">
      <header className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start gap-6 px-8 pt-7">
        <div className="pointer-events-auto max-w-[min(720px,70vw)]">
          <h1 className="t-display home-title">Command Center</h1>
          <p role="status" className="pt-1 text-dim">
            {status}
          </p>
        </div>
        <button
          onClick={() => navigate("overview")}
          className="btn pointer-events-auto ml-auto h-8 cursor-pointer rounded-full border border-line-strong bg-deep/60 px-3.5 text-dim backdrop-blur hover:border-accent hover:text-ink"
        >
          Skip to PC overview
        </button>
      </header>

      {use3d ? (
        <>
          <div ref={caption} aria-hidden className="pointer-events-none absolute top-0 left-0 z-10 w-64 opacity-0 transition-opacity duration-200">
            {current && (
              <div className="rounded-[var(--radius-panel)] border bg-deep/80 px-4 py-3 backdrop-blur-md" style={{ borderColor: `color-mix(in srgb, ${current.color} 45%, var(--color-line))`, boxShadow: `0 0 40px -14px ${current.color}` }}>
                <span className="t-small block text-faint">Gate {num(shown)}</span>
                <span className="t-heading block" style={{ color: current.color }}>
                  {current.label}
                </span>
                <span className="block pt-0.5 text-dim">{current.blurb}</span>
                <span className="block pt-1.5">
                  <GateLine page={current.page} />
                </span>
                <span className="t-small block pt-1.5 text-faint">Click or press Enter to open</span>
              </div>
            )}
          </div>

          <nav aria-label="Gates" className="absolute inset-x-0 bottom-0 z-10 flex flex-col items-center gap-2 pb-5">
            <ol className="flex max-w-full flex-wrap justify-center gap-1 rounded-full border border-line bg-deep/70 p-1.5 shadow-[0_20px_60px_-20px_rgb(0_0_0/0.9)] backdrop-blur-md">
              {sections.map((s, i) => {
                const here = shown === i;
                return (
                  <li key={s.page}>
                    <button
                      ref={(el) => {
                        rail.current[i] = el;
                      }}
                      onClick={() => enter(i)}
                      onFocus={() => corridor.current?.goTo(i)}
                      onMouseEnter={() => corridor.current?.goTo(i)}
                      aria-current={here ? "location" : undefined}
                      aria-label={s.label}
                      aria-keyshortcuts={s.key}
                      className={`flex h-9 cursor-pointer items-center gap-2 rounded-full px-3.5 hover:-translate-y-0.5 ${here ? "text-ink" : "text-dim hover:bg-raised/60 hover:text-ink"}`}
                      style={here ? { background: `linear-gradient(180deg, color-mix(in srgb, ${s.color} 26%, var(--color-raised)), var(--color-raised))`, boxShadow: `0 0 0 1px color-mix(in srgb, ${s.color} 40%, transparent), 0 0 24px -8px ${s.color}` } : undefined}
                    >
                      <span className="t-small text-faint">{num(i)}</span>
                      <span aria-hidden className="h-2 w-2 rounded-full transition-all" style={{ background: here ? s.color : "var(--color-line-strong)", boxShadow: here ? `0 0 8px ${s.color}` : undefined }} />
                      <span className="whitespace-nowrap max-[900px]:hidden">{s.label}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
            <p className="t-small text-faint">
              {focus < 0 ? "Scroll or press ↑ to walk down the corridor. " : "Scroll or use ↑ ↓ to move between gates. "}
              Enter opens a gate, 1 to 6 jump straight in, Ctrl+0 returns here.
            </p>
          </nav>
          {entering != null && <div aria-hidden className="pointer-events-none absolute inset-0 z-20 bg-deep home-fade" />}
        </>
      ) : (
        <>
          <Flat onEnter={enter} />
          <p className="pointer-events-none absolute inset-x-0 bottom-5 z-10 text-center t-small text-faint">1 to 6 jump straight into a section. Ctrl+0 returns here from any section.</p>
        </>
      )}
    </div>
  );
}
