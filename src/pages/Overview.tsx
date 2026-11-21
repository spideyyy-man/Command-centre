import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { navigate, useStore, watchApps, type ChannelKey } from "../lib/store";
import { bytes, duration, pct, plural, rate } from "../lib/format";
import type { App, Metric } from "../lib/types";
import { Badge, Button, Empty, Meter } from "../components/ui";
import { Sparkline } from "../components/Sparkline";
import { FindingList } from "../components/Findings";
import { cssColor, webglAvailable } from "../three/kit";
import { createHelix, DESTINATIONS, type Helix } from "../three/helix";
import LiveTraces from "../views/LiveTraces";
import Hardware from "../views/Hardware";
import Connections from "../views/Connections";

type DestKey = "health" | "cpu" | "memory" | "gpu" | "storage" | "network" | "environment";

const destinations: { key: DestKey; label: string; color: string; channel?: ChannelKey; percent?: boolean; route: { label: string; go: () => void } }[] = [
  { key: "health", label: "System health", color: "var(--color-sec-overview)", route: { label: "Explore in Insights and history", go: () => navigate("insights") } },
  { key: "cpu", label: "CPU", color: "var(--color-cpu)", channel: "cpu", percent: true, route: { label: "See what's using it", go: () => navigate("resources") } },
  { key: "memory", label: "Memory", color: "var(--color-ram)", channel: "ram", percent: true, route: { label: "See what's using it", go: () => navigate("resources") } },
  { key: "gpu", label: "GPU", color: "var(--color-gpu)", channel: "gpu", percent: true, route: { label: "See applications", go: () => navigate("resources") } },
  { key: "storage", label: "Storage", color: "var(--color-disk)", channel: "disk", route: { label: "Explore in Storage explorer", go: () => navigate("storage") } },
  { key: "network", label: "Network", color: "var(--color-net)", channel: "net", route: { label: "", go: () => undefined } },
  { key: "environment", label: "Active environment", color: "var(--color-sec-dev)", route: { label: "Explore in Dev environments", go: () => navigate("dev") } },
];

type Detail = "traces" | "hardware" | "connections" | null;

// The journey resumes where it was when the page is opened again.
let lastDestination = 0;

const num = (i: number) => String(i + 1).padStart(2, "0");

/** A metric's value, or why it isn't there. Never a zero for missing data. */
function shown<T>(m: Metric<T> | undefined, format: (v: T) => string): { text: string; missing: string | null; estimate: boolean } {
  if (!m) return { text: "–", missing: "Waiting for the first reading", estimate: false };
  if (m.value == null) return { text: "Unavailable", missing: m.provenance.kind === "unavailable" ? m.provenance.reason : "Not reported", estimate: false };
  return { text: format(m.value), missing: null, estimate: m.provenance.kind === "estimate" };
}

function Big({ label, value, color, note, estimate }: { label: string; value: ReactNode; color?: string; note?: ReactNode; estimate?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="t-small text-faint">{label}</div>
      <div className={`t-readout truncate ${estimate ? "is-estimate" : ""}`} style={{ color }}>
        {value}
      </div>
      {note && <div className="t-small text-faint">{note}</div>}
    </div>
  );
}

function TopList({ apps, by }: { apps: App[]; by: "ram" | "cpu" }) {
  const rows = [...apps].filter((a) => a.kind !== "system" && !a.excluded).sort((a, b) => (by === "ram" ? b.ram - a.ram : (b.cpu ?? 0) - (a.cpu ?? 0))).slice(0, 4);
  const max = Math.max(1, ...rows.map((a) => (by === "ram" ? a.ram : (a.cpu ?? 0))));
  if (!rows.length) return <p className="t-small text-faint">Grouping processes into applications</p>;
  return (
    <ul className="space-y-1.5">
      {rows.map((a) => (
        <li key={a.key}>
          <button className="w-full cursor-pointer text-left" onClick={() => navigate("resources", a.key)}>
            <span className="flex justify-between gap-2 t-small">
              <span className="truncate">{a.name}</span>
              <span className="text-dim">{by === "ram" ? bytes(a.ram) : pct(a.cpu, 1)}</span>
            </span>
            <Meter value={by === "ram" ? a.ram : (a.cpu ?? 0)} max={max} color={by === "ram" ? "var(--color-ram)" : "var(--color-cpu)"} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function Trend({ dest }: { dest: (typeof destinations)[number] }) {
  if (!dest.channel) return null;
  return (
    <div>
      <div className="t-small text-faint">Last two minutes</div>
      <Sparkline channel={dest.channel} color={dest.color} percent={dest.percent} label={`${dest.label}, last two minutes`} />
    </div>
  );
}

/** The analysis for one destination, from live readings only. */
function Analysis({ index, onDetail }: { index: number; onDetail: (d: Detail) => void }) {
  const dest = destinations[index];
  const f = useStore((s) => s.frame);
  const apps = useStore((s) => s.apps) ?? [];
  const insights = useStore((s) => s.insights) ?? [];
  const volumes = useStore((s) => s.volumes);
  const sockets = useStore((s) => s.sockets);
  const projects = useStore((s) => s.projects);
  const thermal = useStore((s) => s.thermal);
  const intervalMs = useStore((s) => s.intervalMs);
  const limits = useStore((s) => s.settings?.thresholds);
  const sys = f?.system;
  let body: ReactNode = null;

  if (!f || !sys) body = <p className="text-dim">Waiting for the first reading</p>;
  else if (dest.key === "health") {
    const warnings = insights.filter((i) => i.severity === "warning");
    body = (
      <>
        <div className="grid grid-cols-3 gap-3">
          <Big label="Condition" value={warnings.length ? `${warnings.length} to look at` : "Within limits"} color={warnings.length ? "var(--color-warn)" : "var(--color-ok)"} />
          <Big label="Windows running for" value={duration(f.uptime_seconds * 1000)} note="Sleep included" />
          <Big label="Processes" value={f.process_count.toLocaleString()} />
        </div>
        <p className="t-small text-dim">
          Readings every {intervalMs / 1000} s; findings use your limits ({limits ? `CPU ${limits.cpu_pct}%, memory ${limits.memory_pct}%, sustained ${limits.sustain_seconds} s` : "loading"}).
        </p>
        <div className="-mx-3">
          <FindingList insights={insights} limit={4} />
        </div>
      </>
    );
  } else if (dest.key === "cpu") {
    const u = shown(sys.cpu.utility_pct, (v) => pct(v));
    const time = shown(sys.cpu.time_pct, (v) => pct(v));
    const cores = sys.cpu.per_core_utility;
    body = (
      <>
        <div className="grid grid-cols-3 gap-3">
          <Big label="Utility" value={u.text} color={dest.color} note={u.missing ?? "As Task Manager shows it"} />
          <Big label="Time busy" value={time.text} note={time.missing ?? "Share of time not idle"} />
          <Big label="Temperature" value={thermal?.cpu_c.value != null ? `${thermal.cpu_c.value.toFixed(0)} °C` : "Unavailable"} note={thermal?.cpu_c.value != null ? "Firmware thermal zone, an estimate" : thermal?.cpu_c.provenance.kind === "unavailable" ? thermal.cpu_c.provenance.reason : "Not read"} estimate={thermal?.cpu_c.value != null} />
        </div>
        <Trend dest={dest} />
        {cores.length > 0 && (
          <div>
            <div className="t-small text-faint">{plural(cores.length, "logical core")}</div>
            <div className="flex h-10 items-end gap-px pt-1" role="img" aria-label="Load per logical core">
              {cores.map(([name, v]) => (
                <span key={name} title={`${name}: ${pct(v)}`} className="min-w-[2px] flex-1 rounded-t-[1px]" style={{ height: `${Math.max(3, Math.min(100, v))}%`, background: dest.color, opacity: 0.35 + Math.min(1, v / 100) * 0.65 }} />
              ))}
            </div>
          </div>
        )}
        <div>
          <div className="t-small text-faint pb-1">Using the most CPU now</div>
          <TopList apps={apps} by="cpu" />
        </div>
      </>
    );
  } else if (dest.key === "memory") {
    const mem = sys.memory.value;
    const used = mem ? mem.used / mem.total : null;
    const commit = shown(sys.commit_bytes, (v) => bytes(v));
    body = (
      <>
        <div className="grid grid-cols-3 gap-3">
          <Big label="In use" value={mem ? bytes(mem.used) : "Unavailable"} color={dest.color} note={mem ? `${pct((used ?? 0) * 100)} of ${bytes(mem.total)}` : shown(sys.memory, () => "").missing} />
          <Big label="Available" value={mem ? bytes(mem.available) : "–"} />
          <Big label="Committed" value={commit.text} note={commit.missing ?? "Promised to programs"} />
        </div>
        <Trend dest={dest} />
        {mem && (
          <p className="t-small text-dim">
            {mem.available / mem.total < 0.1
              ? `Under pressure: less than 10% is available, so Windows may be moving memory to disk.`
              : `${pct((mem.available / mem.total) * 100)} is available. Measured, not estimated.`}
          </p>
        )}
        <div>
          <div className="t-small text-faint pb-1">Largest applications (private memory)</div>
          <TopList apps={apps} by="ram" />
        </div>
      </>
    );
  } else if (dest.key === "gpu") {
    const g = shown(sys.gpu.total_pct, (v) => pct(v));
    const ded = shown(sys.gpu.dedicated_bytes, (v) => bytes(v));
    const sh = shown(sys.gpu.shared_bytes, (v) => bytes(v));
    body = (
      <>
        <div className="grid grid-cols-3 gap-3">
          <Big label="Busiest engine" value={g.text} color={dest.color} note={g.missing ?? sys.gpu.busiest_engine ?? "Engine load"} />
          <Big label="Dedicated memory" value={ded.text} note={ded.missing ?? "In use"} />
          <Big label="Shared memory" value={sh.text} note={sh.missing ?? "In use"} />
        </div>
        <Trend dest={dest} />
        <p className="t-small text-dim">
          {sys.gpu.render_adapters.length ? `Adapters: ${sys.gpu.render_adapters.join(", ")}. ` : ""}GPU load is the busiest single engine, not a sum of engines. GPU temperature isn't read: Windows doesn't offer it without vendor tools.
        </p>
      </>
    );
  } else if (dest.key === "storage") {
    const read = shown(sys.disk_read_bps, (v) => rate(v));
    const write = shown(sys.disk_write_bps, (v) => rate(v));
    const busy = shown(sys.disk_busy_pct, (v) => pct(v));
    body = (
      <>
        <div className="grid grid-cols-3 gap-3">
          <Big label="Reading" value={read.text} color={dest.color} note={read.missing} />
          <Big label="Writing" value={write.text} note={write.missing} />
          <Big label="Busy" value={busy.text} note={busy.missing ?? "Share of time"} />
        </div>
        <Trend dest={dest} />
        <ul className="space-y-1.5">
          {(volumes ?? []).map((v) => {
            const usedPart = (v.total - v.free) / v.total;
            const low = limits && (v.free / v.total) * 100 < limits.drive_free_pct;
            return (
              <li key={v.root}>
                <button className="w-full cursor-pointer text-left" onClick={() => navigate("storage", v.root)}>
                  <span className="flex justify-between gap-2 t-small">
                    <span>
                      {v.root.slice(0, 2)} {low && <Badge tone="warn">Low space</Badge>}
                    </span>
                    <span className="text-dim">
                      {bytes(v.free)} free of {bytes(v.total)}
                    </span>
                  </span>
                  <Meter value={v.total - v.free} max={v.total} color={usedPart > 0.9 ? "var(--color-alarm)" : dest.color} />
                </button>
              </li>
            );
          }) ?? null}
        </ul>
      </>
    );
  } else if (dest.key === "network") {
    const down = shown(sys.net_recv_bps, (v) => rate(v));
    const up = shown(sys.net_sent_bps, (v) => rate(v));
    body = (
      <>
        <div className="grid grid-cols-3 gap-3">
          <Big label="Download" value={down.text} color={dest.color} note={down.missing} />
          <Big label="Upload" value={up.text} note={up.missing} />
          <Big label="Listening ports" value={sockets ? sockets.listeners.length : "–"} note={sockets ? `${plural(sockets.established.length, "open connection")}` : "Read every few seconds"} />
        </div>
        <Trend dest={dest} />
        <p className="t-small text-dim">Totals across network adapters. Per-adapter figures aren't collected.</p>
      </>
    );
  } else {
    const running = (projects ?? []).slice(0, 4);
    const userApps = apps.filter((a) => a.kind !== "system");
    body = (
      <>
        <div className="grid grid-cols-3 gap-3">
          <Big label="Applications" value={f.app_count} color={dest.color} />
          <Big label="Dev projects" value={f.project_count} />
          <Big label="Their memory" value={bytes(userApps.reduce((t, a) => t + a.ram, 0))} note="Private, apps and projects" />
        </div>
        {running.length ? (
          <ul className="space-y-1">
            {running.map((p) => (
              <li key={p.key}>
                <button className="flex w-full cursor-pointer justify-between gap-2 text-left hover:underline" onClick={() => navigate("dev", p.key)}>
                  <span className="truncate">
                    {p.name} <span className="text-faint">{p.frameworks.slice(0, 2).join(", ")}</span>
                  </span>
                  <span className="text-dim">{bytes(p.ram)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-dim">No dev projects running.</p>
        )}
        <div>
          <div className="t-small text-faint pb-1">Largest applications</div>
          <TopList apps={apps} by="ram" />
        </div>
      </>
    );
  }

  return (
    <div className="space-y-3">
      {body}
      <div className="flex flex-wrap gap-1.5 border-t border-line pt-3">
        {dest.key === "network" ? (
          <Button size="sm" variant="primary" onClick={() => onDetail("connections")}>
            Explore connections
          </Button>
        ) : (
          <Button size="sm" variant="primary" onClick={dest.route.go}>
            {dest.route.label}
          </Button>
        )}
        {(dest.key === "cpu" || dest.key === "memory" || dest.key === "gpu" || dest.key === "storage") && (
          <Button size="sm" variant="ghost" onClick={() => onDetail("traces")}>
            Live traces
          </Button>
        )}
        {(dest.key === "cpu" || dest.key === "gpu" || dest.key === "health") && (
          <Button size="sm" variant="ghost" onClick={() => onDetail("hardware")}>
            Hardware
          </Button>
        )}
      </div>
    </div>
  );
}

function OwnCost() {
  const self = useStore((s) => (s.frame?.self_key ? s.apps?.find((a) => a.key === s.frame?.self_key) : undefined));
  const budget = useStore((s) => s.settings?.performance.budget_mb ?? 400);
  if (!self) return null;
  const over = self.ram > budget * 1024 * 1024;
  return (
    <span className={over ? "text-warn" : undefined}>
      Command Center: {bytes(self.ram)}, {pct(self.cpu, 1)} CPU{over ? `, above your ${budget} MB budget` : ""}
    </span>
  );
}

/** One value per destination for the scene's rings and surfaces, and which ones cross your limits. */
function useSceneMetrics(): { values: (number | null)[]; alerts: boolean[] } {
  const f = useStore((s) => s.frame);
  const apps = useStore((s) => s.apps);
  const insights = useStore((s) => s.insights);
  const volumes = useStore((s) => s.volumes);
  const limits = useStore((s) => s.settings?.thresholds);
  return useMemo(() => {
    const sys = f?.system;
    const mem = sys?.memory.value;
    const warnings = (insights ?? []).filter((i) => i.severity === "warning").length;
    const net = sys && sys.net_recv_bps.value != null && sys.net_sent_bps.value != null ? sys.net_recv_bps.value + sys.net_sent_bps.value : null;
    const fullest = volumes?.length ? Math.max(...volumes.map((v) => (v.total - v.free) / v.total)) : null;
    const appRam = apps ? apps.filter((a) => a.kind !== "system").reduce((t, a) => t + a.ram, 0) : null;
    const cpu = sys?.cpu.utility_pct.value ?? null;
    const ram = mem ? mem.used / mem.total : null;
    return {
      values: [
        f ? 1 : null,
        cpu == null ? null : cpu / 100,
        ram,
        sys?.gpu.total_pct.value == null ? null : sys.gpu.total_pct.value / 100,
        fullest,
        // Activity on a log scale up to about 1 Gbit/s; a hint of motion, not a percentage.
        net == null ? null : Math.min(1, Math.log10(net + 1) / Math.log10(125_000_000)),
        appRam != null && mem ? appRam / mem.total : null,
      ],
      alerts: [
        warnings > 0,
        cpu != null && !!limits && cpu > limits.cpu_pct,
        ram != null && !!limits && ram * 100 > limits.memory_pct,
        false,
        !!limits && !!volumes?.some((v) => (v.free / v.total) * 100 < limits.drive_free_pct),
        false,
        false,
      ],
    };
  }, [f, apps, insights, volumes, limits]);
}

function DetailOverlay({ detail, onClose }: { detail: NonNullable<Detail>; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  // Focus moves in, and returns to the button that opened it. The scene behind is hidden, so Tab can't reach it.
  useEffect(() => {
    const opener = document.activeElement;
    box.current?.focus();
    return () => {
      setTimeout(() => opener instanceof HTMLElement && opener.focus(), 0);
    };
  }, []);
  return (
    <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label={detail === "traces" ? "Live traces" : detail === "hardware" ? "Hardware" : "Connections"} className="drawer-enter absolute inset-0 z-30 flex flex-col bg-ground outline-none">
      <div className="flex items-center gap-3 border-b border-line px-5 py-2.5">
        <h2 className="t-title">{detail === "traces" ? "Live traces" : detail === "hardware" ? "Hardware" : "Connections"}</h2>
        <Button className="ml-auto" variant="ghost" onClick={onClose}>
          Back to the observatory
        </Button>
      </div>
      {detail === "traces" && <LiveTraces />}
      {detail === "hardware" && <Hardware />}
      {detail === "connections" && <Connections />}
    </div>
  );
}

function Flat({ onDetail }: { onDetail: (d: Detail) => void }) {
  return (
    <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-5">
      <p className="pb-4 text-dim">The 3D observatory is off or couldn't start on this PC's graphics, so the seven destinations are listed here.</p>
      <div className="grid gap-4 lg:grid-cols-2">
        {destinations.map((d, i) => (
          <section key={d.key} className="panel rounded-[var(--radius-panel)] border border-line p-4" style={{ boxShadow: `inset 0 2px 0 ${d.color}` }}>
            <h2 className="t-heading pb-3">
              <span className="text-faint">{num(i)}</span> {d.label}
            </h2>
            <Analysis index={i} onDetail={onDetail} />
          </section>
        ))}
      </div>
    </div>
  );
}

export default function Overview() {
  useEffect(() => watchApps(), []);
  const host = useRef<HTMLDivElement>(null);
  const labels = useRef<(HTMLDivElement | null)[]>([]);
  const panel = useRef<HTMLDivElement>(null);
  const helix = useRef<Helix | null>(null);
  const settings = useStore((s) => s.settings);
  const reduced = useStore((s) => s.reducedMotion);
  const live = useStore((s) => s.frame !== null);
  const preview = useStore((s) => s.preview);
  const intervalMs = useStore((s) => s.intervalMs);
  const quality = settings?.appearance.quality_3d ?? "high";
  const fpsCap = settings?.performance.fps_cap ?? 60;
  const [failed, setFailed] = useState(false);
  const use3d = useMemo(() => quality !== "off" && !failed && webglAvailable(), [quality, failed]);
  const [nearest, setNearest] = useState(lastDestination);
  const [arrived, setArrived] = useState(true);
  const [hovered, setHovered] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const [overPanel, setOverPanel] = useState(false);
  const [detail, setDetail] = useState<Detail>(null);
  const metrics = useSceneMetrics();
  const anchorsRef = useRef<{ x: number; y: number; r: number; visible: boolean; near: number }[]>([]);

  // Moving from the sphere to its panel briefly leaves both; a short grace keeps the panel from flickering away.
  const [sticky, setSticky] = useState<number | null>(null);
  useEffect(() => {
    if (hovered != null) {
      setSticky(hovered);
      return;
    }
    const t = setTimeout(() => setSticky(null), 300);
    return () => clearTimeout(t);
  }, [hovered]);
  const open = arrived && (sticky === nearest || pinned === nearest || overPanel) ? nearest : null;
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    if (!use3d || !host.current) return;
    let h: Helix;
    try {
      h = createHelix(host.current, {
        colors: destinations.map((d) => cssColor(d.color.slice(4, -1))),
        quality: quality === "low" ? "low" : "high",
        fpsCap,
        reducedMotion: reduced,
        background: cssColor("--color-deep"),
        line: cssColor("--color-line-strong"),
        warn: cssColor("--color-warn"),
        initial: lastDestination,
        onState: (s) => {
          setNearest(s.nearest);
          setArrived(s.arrived);
          lastDestination = s.nearest;
          if (!s.arrived) setPinned(null);
        },
        onHover: setHovered,
        onPick: (i) => setPinned((p) => (p === i ? null : i)),
        onFrame: (anchors) => {
          anchorsRef.current = anchors;
          anchors.forEach((a, i) => {
            const el = labels.current[i];
            if (!el) return;
            el.style.opacity = a.visible ? String(0.35 + a.near * 0.65) : "0";
            el.style.transform = `translate(${Math.round(a.x)}px, ${Math.round(a.y - a.r - 10)}px) translate(-50%, -100%) scale(${0.85 + a.near * 0.15})`;
          });
          const p = panel.current;
          const i = openRef.current;
          if (p && i != null && anchors[i]) {
            // Beside the sphere, on the side away from the core, kept on screen.
            const a = anchors[i];
            const box = host.current!.getBoundingClientRect();
            const w = p.offsetWidth;
            const hgt = p.offsetHeight;
            const right = a.x < box.width * 0.55;
            const x = Math.max(16, Math.min(box.width - w - 16, right ? a.x + a.r + 28 : a.x - a.r - 28 - w));
            const y = Math.max(72, Math.min(box.height - hgt - 64, a.y - hgt / 2));
            p.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
          }
        },
      });
    } catch {
      setFailed(true);
      return;
    }
    helix.current = h;
    return () => {
      h.dispose();
      helix.current = null;
    };
  }, [use3d, quality, fpsCap, reduced]);

  useEffect(() => {
    helix.current?.setMetrics(metrics.values, metrics.alerts);
  }, [metrics, use3d]);

  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e: KeyboardEvent) => {
    if (detail || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const h = helix.current;
    if (!h) return;
    if (["ArrowUp", "ArrowRight", "PageDown"].includes(e.key)) {
      e.preventDefault();
      h.step(1);
    } else if (["ArrowDown", "ArrowLeft", "PageUp"].includes(e.key)) {
      e.preventDefault();
      h.step(-1);
    } else if (e.key === "Home") h.goTo(0);
    else if (e.key === "End") h.goTo(DESTINATIONS - 1);
    else if (/^[1-7]$/.test(e.key)) h.goTo(Number(e.key) - 1);
    else if (e.key === "Enter" && arrived && !(e.target instanceof HTMLButtonElement)) setPinned((p) => (p === nearest ? null : nearest));
    else if (e.key === "Escape") setPinned(null);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const current = destinations[nearest];

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {use3d ? (
        <div ref={host} className={`relative min-h-0 flex-1 overflow-hidden bg-deep ${detail ? "invisible" : ""}`}>
          <header className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start gap-4 px-6 pt-5">
            <div className="rounded-[var(--radius-ctl)] bg-deep px-2 py-1">
              <h1 className="t-title">PC overview</h1>
              <p className="pt-0.5 text-dim" aria-live="polite">
                <span className="text-faint">{num(nearest)} / 07</span> <span style={{ color: current.color }}>{current.label}</span>
                {metrics.alerts[nearest] && <span className="text-warn"> · needs attention</span>}
                {!arrived && <span className="text-faint"> · travelling</span>}
              </p>
            </div>
            <p className="ml-auto flex items-center gap-2 t-small text-faint">
              {live && <span className="live-dot" aria-hidden />}
              {preview ? "Preview data" : live ? `Live, every ${intervalMs / 1000} s` : "Connecting"}
            </p>
          </header>

          {destinations.map((d, i) => (
            <div
              key={d.key}
              ref={(el) => {
                labels.current[i] = el;
              }}
              aria-hidden
              className="pointer-events-none absolute top-0 left-0 z-10 text-center whitespace-nowrap opacity-0"
            >
              <span className="t-small block text-faint">{num(i)}</span>
              <span className="t-heading block" style={{ color: i === nearest ? d.color : undefined }}>
                {d.label}
              </span>
              {/* The sphere's warning tint matches the CPU colour, so the state is also said in words. */}
              {metrics.alerts[i] && <span className="t-small block text-warn">Needs attention</span>}
            </div>
          ))}

          <nav aria-label="Destinations" className="absolute top-1/2 left-5 z-10 -translate-y-1/2 rounded-[var(--radius-panel)] border border-line bg-deep p-1">
            <ol className="flex flex-col-reverse gap-1">
              {destinations.map((d, i) => (
                <li key={d.key}>
                  <button
                    onClick={() => helix.current?.goTo(i)}
                    aria-current={i === nearest ? "location" : undefined}
                    className={`group flex h-7 cursor-pointer flex-row-reverse items-center justify-end gap-2 rounded-[var(--radius-ctl)] px-2 ${i === nearest ? "text-ink" : "text-faint hover:text-ink"}`}
                    title={`${d.label} (${i + 1})`}
                  >
                    <span className="t-small opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" style={{ opacity: i === nearest ? 1 : undefined }}>
                      {d.label}
                    </span>
                    <span className="t-small w-5">{num(i)}</span>
                    <span aria-hidden className="h-2 w-2 rounded-[1.5px] border" style={{ background: i === nearest ? d.color : "transparent", borderColor: i <= nearest ? d.color : "var(--color-line-strong)" }} />
                  </button>
                </li>
              ))}
            </ol>
          </nav>

          {open != null && (
            <div
              ref={panel}
              role="region"
              aria-label={`${destinations[open].label} analysis`}
              onPointerEnter={() => setOverPanel(true)}
              onPointerLeave={() => setOverPanel(false)}
              className="drawer-enter absolute top-0 left-0 z-20 w-[min(400px,calc(100%-32px))] rounded-[var(--radius-panel)] border border-line-strong bg-panel p-4"
              style={{ boxShadow: `inset 0 2px 0 ${destinations[open].color}, 0 24px 60px -20px rgb(0 0 0 / 0.8)` }}
            >
              <div className="flex items-center gap-2 pb-3">
                <h2 className="t-heading">{destinations[open].label}</h2>
                {pinned === open ? (
                  <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setPinned(null)}>
                    Unpin
                  </Button>
                ) : (
                  <span className="ml-auto t-small text-faint">Click the sphere or press Enter to keep this open</span>
                )}
              </div>
              <Analysis index={open} onDetail={setDetail} />
            </div>
          )}

          <footer className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex flex-wrap items-end gap-3 px-6 pb-4 t-small text-faint">
            <p>Scroll or press ↑ ↓ to climb, 1 to 7 to jump. Hover the sphere in front of you for its analysis.</p>
            <span className="pointer-events-auto ml-auto flex gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => setDetail("traces")}>
                Live traces
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setDetail("hardware")}>
                Hardware
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setDetail("connections")}>
                Connections
              </Button>
            </span>
            <span className="w-full text-right">
              <OwnCost />
            </span>
          </footer>
        </div>
      ) : !live ? (
        <Empty title="Reading this PC" />
      ) : (
        <Flat onDetail={setDetail} />
      )}
      {detail && <DetailOverlay detail={detail} onClose={() => setDetail(null)} />}
    </div>
  );
}
