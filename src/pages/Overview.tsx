import { useEffect, useMemo, useState, type ReactNode } from "react";
import { navigate, useStore, watchApps } from "../lib/store";
import { bytes, pct, plural, rate } from "../lib/format";
import type { App, Insight } from "../lib/types";
import { Badge, Button, Empty, Meter, PageHeader, Panel, Tabs } from "../components/ui";
import { Sparkline } from "../components/Sparkline";
import { AppInspector } from "../components/AppInspector";
import LiveTraces from "../views/LiveTraces";
import Hardware from "../views/Hardware";
import Connections from "../views/Connections";

type Tab = "summary" | "traces" | "hardware" | "connections";
type Rank = "ram" | "cpu" | "sustained";

function Gauge({ label, color, value, detail, channel, percent }: { label: string; color: string; value: ReactNode; detail: ReactNode; channel: "cpu" | "ram" | "gpu" | "disk" | "net"; percent?: boolean }) {
  return (
    <div className="min-w-0 rounded-[var(--radius-panel)] border border-line bg-panel px-3.5 pt-2.5 pb-2" style={{ boxShadow: `inset 0 2px 0 ${color}` }}>
      <div className="t-small text-dim">{label}</div>
      <div className="t-readout truncate" style={{ color }}>
        {value}
      </div>
      <div className="t-small truncate text-dim">{detail}</div>
      <div className="pt-1.5">
        <Sparkline channel={channel} color={color} percent={percent} label={`${label}, last two minutes`} />
      </div>
    </div>
  );
}

function Health() {
  const f = useStore((s) => s.frame);
  const sys = f?.system;
  const mem = sys?.memory.value;
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3">
      <Gauge label="CPU" color="var(--color-cpu)" channel="cpu" percent value={pct(sys?.cpu.utility_pct.value)} detail={`Time busy ${pct(sys?.cpu.time_pct.value)}, ${plural(f?.process_count ?? 0, "process", "processes")}`} />
      <Gauge label="Memory" color="var(--color-ram)" channel="ram" percent value={mem ? bytes(mem.used) : "–"} detail={mem ? `${pct((mem.used / mem.total) * 100)} of ${bytes(mem.total)}, ${bytes(mem.available)} free` : "–"} />
      <Gauge label="GPU" color="var(--color-gpu)" channel="gpu" percent value={pct(sys?.gpu.total_pct.value)} detail={sys?.gpu.busiest_engine ? `Busiest engine: ${sys.gpu.busiest_engine}` : "Busiest engine load"} />
      <Gauge
        label="Disk"
        color="var(--color-disk)"
        channel="disk"
        value={sys?.disk_busy_pct.value != null ? `${pct(sys.disk_busy_pct.value)} busy` : rate((sys?.disk_read_bps.value ?? 0) + (sys?.disk_write_bps.value ?? 0))}
        detail={`Read ${rate(sys?.disk_read_bps.value)}, write ${rate(sys?.disk_write_bps.value)}`}
      />
      <Gauge label="Network" color="var(--color-net)" channel="net" value={rate((sys?.net_recv_bps.value ?? 0) + (sys?.net_sent_bps.value ?? 0))} detail={`Down ${rate(sys?.net_recv_bps.value)}, up ${rate(sys?.net_sent_bps.value)}`} />
    </div>
  );
}

function Verdict() {
  const insights = useStore((s) => s.insights);
  const live = useStore((s) => s.frame !== null);
  const warnings = (insights ?? []).filter((i) => i.severity === "warning");
  if (!live) return <p className="text-dim">Reading this PC</p>;
  if (!warnings.length) return <p className="t-heading text-ok">Nothing is above your limits right now.</p>;
  return (
    <p className="t-heading text-warn">
      {warnings[0].text}
      {warnings.length > 1 && <span className="text-dim"> and {plural(warnings.length - 1, "more finding")}</span>}
    </p>
  );
}

function subjectTarget(i: Insight): (() => void) | null {
  const s = i.subject;
  if (!s) return null;
  if (s.kind === "app") return () => navigate("resources", s.key);
  if (s.kind === "project") return () => navigate("dev", s.key);
  if (s.kind === "drive") return () => navigate("storage", s.key);
  if (s.key === "memory" || s.key === "cpu" || s.key === "disk") return () => navigate("resources");
  return null;
}

export function FindingList({ insights, limit = 12 }: { insights: Insight[]; limit?: number }) {
  const [open, setOpen] = useState<string | null>(null);
  const sorted = [...insights].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "warning" ? -1 : 1)).slice(0, limit);
  if (!sorted.length) return <Empty title="No findings">Findings appear here when a reading crosses one of your limits, with the readings behind it.</Empty>;
  return (
    <ul className="divide-y divide-line">
      {sorted.map((i) => {
        const go = subjectTarget(i);
        const expanded = open === i.id;
        return (
          <li key={i.id} className="px-3.5 py-2">
            <div className="flex items-start gap-2">
              <span aria-hidden className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: i.severity === "warning" ? "var(--color-warn)" : "var(--color-faint)" }} />
              <button className="flex-1 cursor-pointer text-left" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : i.id)}>
                <span className={i.basis === "estimate" ? "is-estimate" : ""} title={i.basis === "estimate" ? "Identified from the program name and command line" : undefined}>
                  {i.text}
                </span>
              </button>
              {go && (
                <Button size="sm" variant="ghost" onClick={go}>
                  Show
                </Button>
              )}
            </div>
            {expanded && (
              <div className="pt-1 pl-3.5 t-small text-dim">
                <p>Basis: {i.basis === "measured" ? "measured directly" : i.basis === "derived" ? "calculated from measurements" : "an estimate"}</p>
                {i.evidence.map((e) => (
                  <p key={e}>{e}</p>
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function TopApps({ onPick, picked }: { onPick: (a: App) => void; picked: string | null }) {
  const apps = useStore((s) => s.apps);
  const showSystem = useStore((s) => s.settings?.apps.show_system ?? false);
  const [rank, setRank] = useState<Rank>("ram");
  const [system, setSystem] = useState(showSystem);
  const rows = useMemo(() => {
    const list = (apps ?? []).filter((a) => !a.excluded && (system || a.kind !== "system"));
    const by = (a: App) => (rank === "ram" ? a.ram : rank === "cpu" ? (a.cpu ?? 0) : (a.cpu_sustained ?? 0));
    return [...list].sort((a, b) => by(b) - by(a)).slice(0, 9);
  }, [apps, rank, system]);
  const max = rows.length ? Math.max(...rows.map((a) => (rank === "ram" ? a.ram : (rank === "cpu" ? a.cpu : a.cpu_sustained) ?? 0)), 1) : 1;
  return (
    <Panel
      title="Using the most"
      action={
        <>
          <label className="flex cursor-pointer items-center gap-1.5 t-small text-dim">
            <input type="checkbox" checked={system} onChange={(e) => setSystem(e.target.checked)} />
            Include Windows
          </label>
          <Tabs
            label="Rank by"
            value={rank}
            onChange={setRank}
            options={[
              ["ram", "Memory"],
              ["cpu", "CPU now"],
              ["sustained", "CPU, last minute"],
            ]}
          />
        </>
      }
    >
      {!apps ? (
        <p className="px-3.5 py-3 text-dim">Grouping processes into applications</p>
      ) : (
        <ul className="py-1">
          {rows.map((a) => {
            const v = rank === "ram" ? a.ram : rank === "cpu" ? a.cpu : a.cpu_sustained;
            return (
              <li key={a.key}>
                <button
                  onClick={() => onPick(a)}
                  aria-pressed={picked === a.key}
                  className={`grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_110px_84px] items-center gap-3 px-3.5 py-1.5 text-left ${picked === a.key ? "bg-raised" : "hover:bg-hover/50"}`}
                >
                  <span className="min-w-0">
                    <span className="flex items-center gap-2">
                      <span className="truncate">{a.name}</span>
                      {a.hung && <Badge tone="alarm">Not responding</Badge>}
                    </span>
                    <span className="t-small block truncate text-faint">
                      {plural(a.process_count, "process", "processes")}
                      {a.instances.length > 1 ? `, ${plural(a.instances.length, "instance")}` : ""}
                      {a.kind === "project" ? ", development project" : ""}
                    </span>
                  </span>
                  <Meter value={(v as number) ?? 0} max={max as number} color={rank === "ram" ? "var(--color-ram)" : "var(--color-cpu)"} />
                  <span className="text-right">{rank === "ram" ? bytes(a.ram) : v == null ? (rank === "sustained" ? "Measuring" : "–") : pct(v, 1)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

function Projects() {
  const projects = useStore((s) => s.projects);
  return (
    <Panel
      title="Development"
      action={
        <Button size="sm" variant="ghost" onClick={() => navigate("dev")}>
          All projects
        </Button>
      }
    >
      {!projects?.length ? (
        <Empty title="No projects running">Dev servers, scripts and databases started inside a project folder show up here.</Empty>
      ) : (
        <ul className="divide-y divide-line">
          {projects.slice(0, 5).map((p) => (
            <li key={p.key}>
              <button onClick={() => navigate("dev", p.key)} className="flex w-full cursor-pointer items-center gap-3 px-3.5 py-2 text-left hover:bg-hover/50">
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{p.name}</span>
                  <span className="t-small block truncate text-faint">{p.frameworks.slice(0, 4).join(", ") || "Runtime"}</span>
                </span>
                {p.endpoints.some((e) => e.previewable) && <Badge tone="accent">Preview</Badge>}
                <span className="w-16 text-right">{bytes(p.ram)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Drives() {
  const volumes = useStore((s) => s.volumes);
  return (
    <Panel title="Drives">
      <ul className="px-3.5 py-2">
        {volumes?.map((v) => {
          const used = v.total - v.free;
          const full = (used / v.total) * 100;
          return (
            <li key={v.root} className="py-1">
              <button className="w-full cursor-pointer text-left" onClick={() => navigate("storage", v.root)}>
                <span className="flex justify-between">
                  <span>{v.root.slice(0, 2)}</span>
                  <span className="text-dim">
                    {bytes(v.free)} free of {bytes(v.total)}
                  </span>
                </span>
                <span className="block pt-1">
                  <Meter value={used} max={v.total} color={full > 90 ? "var(--color-alarm)" : "var(--color-disk)"} label={`${full.toFixed(0)}% used`} />
                </span>
              </button>
            </li>
          )
        }) ?? <li className="text-dim">Reading drives</li>}
      </ul>
    </Panel>
  );
}

function OwnCost() {
  const self = useStore((s) => (s.frame?.self_key ? s.apps?.find((a) => a.key === s.frame?.self_key) : undefined));
  const budget = useStore((s) => s.settings?.performance.budget_mb ?? 400);
  if (!self) return null;
  const over = self.ram > budget * 1024 * 1024;
  return (
    <p className={`t-small ${over ? "text-warn" : "text-faint"}`}>
      Command Center itself: {bytes(self.ram)} memory, {pct(self.cpu, 1)} CPU
      {over && `, above your ${budget} MB budget`}
    </p>
  );
}

export default function Overview() {
  useEffect(() => watchApps(), []);
  const [tab, setTab] = useState<Tab>("summary");
  const [pickedKey, setPicked] = useState<string | null>(null);
  const insights = useStore((s) => s.insights);
  const picked = useStore((s) => (pickedKey ? (s.apps?.find((a) => a.key === pickedKey) ?? null) : null));

  return (
    <>
      <PageHeader page="overview" title="PC overview" summary={<Verdict />}>
        <Tabs
          label="View"
          value={tab}
          onChange={setTab}
          options={[
            ["summary", "Summary"],
            ["traces", "Live traces"],
            ["hardware", "Hardware"],
            ["connections", "Connections"],
          ]}
        />
      </PageHeader>
      {tab === "summary" && (
        <div className="flex min-h-0 flex-1">
          <div className="scroll-thin min-w-0 flex-1 space-y-4 overflow-y-auto p-5">
            <Health />
            <div className="grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(320px,1fr)]">
              <div className="space-y-4">
                <TopApps onPick={(a) => setPicked(a.key === pickedKey ? null : a.key)} picked={pickedKey} />
                <Projects />
              </div>
              <div className="space-y-4">
                <Panel title="Findings">
                  <FindingList insights={insights ?? []} limit={8} />
                </Panel>
                <Drives />
              </div>
            </div>
            <OwnCost />
          </div>
          {picked && (
            <aside className="scroll-thin drawer-enter w-[400px] shrink-0 overflow-y-auto border-l border-line bg-panel max-[1100px]:absolute max-[1100px]:inset-y-0 max-[1100px]:right-0 max-[1100px]:z-20 max-[1100px]:shadow-2xl">
              <div className="flex justify-end px-3 pt-2">
                <Button size="sm" variant="ghost" onClick={() => setPicked(null)}>
                  Close panel
                </Button>
              </div>
              <AppInspector app={picked} compact />
            </aside>
          )}
          {pickedKey && !picked && <span className="sr-only">That application has exited.</span>}
        </div>
      )}
      {tab === "traces" && <LiveTraces />}
      {tab === "hardware" && <Hardware />}
      {tab === "connections" && <Connections />}
    </>
  );
}
