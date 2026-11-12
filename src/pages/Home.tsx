import { useEffect, useMemo, useRef, useState } from "react";
import { navigate, useStore } from "../lib/store";
import { bytes, pct, plural } from "../lib/format";
import { sections } from "../components/ui";
import { createHall, webglAvailable, type Hall } from "../three/gateHall";

/** Resolves a CSS custom property to a colour three.js understands. */
function cssColor(name: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || "#888888";
}

/** One sentence about the PC right now, built only from live readings. */
function useStatusLine(): string {
  return useStore((s) => {
    const f = s.frame;
    if (!f) return "Reading this PC";
    const warnings = s.insights?.filter((i) => i.severity === "warning") ?? [];
    if (warnings.length) return warnings.length === 1 ? warnings[0].text : `${warnings.length} findings need a look. ${warnings[0].text}`;
    const ram = f.point.ram;
    const cpu = f.system.cpu.utility_pct.value;
    const parts = [`CPU ${pct(cpu)}`, `memory ${pct(ram)}`];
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

export default function Home() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef<(HTMLButtonElement | null)[]>([]);
  const hall = useRef<Hall | null>(null);
  const [focus, setFocus] = useState(0);
  const [entering, setEntering] = useState<number | null>(null);
  const settings = useStore((s) => s.settings);
  const reduced = useStore((s) => s.reducedMotion);
  const status = useStatusLine();
  const quality = settings?.appearance.quality_3d ?? "high";
  const fpsCap = settings?.performance.fps_cap ?? 60;
  // If the renderer can't start (no GPU, driver problem), the sections stay reachable as a plain grid.
  const [failed, setFailed] = useState(false);
  const use3d = useMemo(() => quality !== "off" && !failed && webglAvailable(), [quality, failed]);

  const enter = (i: number) => {
    if (entering != null) return;
    setEntering(i);
    const go = () => navigate(sections[i].page);
    if (hall.current && use3d) hall.current.enter(i, go);
    else go();
  };

  useEffect(() => {
    if (!use3d || !canvas.current) return;
    let h: Hall;
    try {
      h = createHall(canvas.current, {
        colors: sections.map((s) => cssColor(s.color.slice(4, -1))),
        quality: quality === "low" ? "low" : "high",
        fpsCap,
        reducedMotion: reduced,
        background: cssColor("--color-deep"),
      });
    } catch {
      setFailed(true);
      return;
    }
    hall.current = h;
    // Labels follow the gates; positions only change on resize and with the gentle camera drift.
    let raf = 0;
    const place = () => {
      raf = requestAnimationFrame(place);
      if (document.hidden) return;
      h.anchors().forEach((a, i) => {
        const el = labels.current[i];
        if (el) {
          el.style.transform = `translate(${a.x}px, ${a.y}px) translate(-50%, 0)`;
          el.style.visibility = a.visible ? "visible" : "hidden";
        }
      });
    };
    raf = requestAnimationFrame(place);
    const observer = new ResizeObserver(() => h.resize());
    observer.observe(canvas.current);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      h.dispose();
      hall.current = null;
    };
  }, [use3d, quality, fpsCap, reduced]);

  useEffect(() => {
    hall.current?.setHover(entering ?? focus);
  }, [focus, entering]);

  // On the window, so the shortcuts work before anything has focus.
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const next = (focus + (e.key === "ArrowRight" ? 1 : sections.length - 1)) % sections.length;
      setFocus(next);
      labels.current[next]?.focus();
    } else if (/^[1-6]$/.test(e.key)) {
      enter(Number(e.key) - 1);
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="relative h-full overflow-hidden bg-deep">
      {use3d && <canvas ref={canvas} aria-hidden className="absolute inset-0 h-full w-full" />}

      <header className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start gap-6 px-8 pt-7">
        <div className="pointer-events-auto max-w-[min(720px,70vw)]">
          <p className="t-display">Command Center</p>
          <p role="status" className="pt-1 text-dim">
            {status}
          </p>
        </div>
        <button
          onClick={() => navigate("overview")}
          className="pointer-events-auto ml-auto h-7 cursor-pointer rounded-[var(--radius-ctl)] border border-line-strong px-2.5 text-dim hover:text-ink"
        >
          Skip to PC overview
        </button>
      </header>

      {use3d ? (
        <nav aria-label="Sections" className="absolute inset-0 z-10">
          {sections.map((s, i) => (
            <button
              key={s.page}
              ref={(el) => {
                labels.current[i] = el;
              }}
              onClick={() => enter(i)}
              onFocus={() => setFocus(i)}
              onMouseEnter={() => setFocus(i)}
              tabIndex={focus === i ? 0 : -1}
              aria-keyshortcuts={s.key}
              className="absolute top-0 left-0 w-[168px] cursor-pointer rounded-[var(--radius-ctl)] px-2 py-1.5 text-center outline-offset-2"
              style={{ visibility: "hidden" }}
            >
              <span className="t-heading block" style={{ color: focus === i ? s.color : undefined }}>
                {s.label}
              </span>
              <GateLine page={s.page} />
            </button>
          ))}
        </nav>
      ) : (
        <nav aria-label="Sections" className="absolute inset-x-0 top-36 bottom-0 z-10 overflow-y-auto px-8 pb-8">
          <div className="grid max-w-5xl grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {sections.map((s, i) => (
              <button
                key={s.page}
                onClick={() => enter(i)}
                className="cursor-pointer rounded-[var(--radius-panel)] border border-line bg-panel p-4 text-left hover:bg-raised"
                style={{ boxShadow: `inset 3px 0 0 ${s.color}` }}
              >
                <span className="t-heading block">{s.label}</span>
                <span className="block pt-1 text-dim">{s.blurb}</span>
                <span className="block pt-2">
                  <GateLine page={s.page} />
                </span>
              </button>
            ))}
          </div>
        </nav>
      )}

      <p className="pointer-events-none absolute inset-x-0 bottom-5 z-10 text-center t-small text-faint">
        {use3d ? "Arrow keys choose a gate, Enter opens it, 1 to 6 jump straight in." : "1 to 6 jump straight into a section."} Ctrl+0 returns here from any section.
      </p>
    </div>
  );
}
