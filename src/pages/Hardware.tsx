import type { ReactNode } from "react";
import { useStore } from "../lib/store";
import { bytes, pct, rate } from "../lib/format";
import { Value } from "../components/Value";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-0.5">
      <span className="text-dim">{label}</span>
      <span className="text-right">{children}</span>
    </div>
  );
}

function Panel({ title, color, children }: { title: string; color: string; children: ReactNode }) {
  return (
    <section className="bg-panel p-3" style={{ borderTop: `2px solid ${color}` }}>
      <h2 className="pb-2 text-[14px] font-medium">{title}</h2>
      {children}
    </section>
  );
}

function Cores() {
  const cores = useStore((s) => s.frame?.system.cpu.per_core_utility);
  return (
    <div className="mt-2 grid grid-cols-4 gap-2">
      {cores?.map(([name, v]) => (
        <div key={name}>
          <div className="relative h-14 bg-raised" role="img" aria-label={`Logical processor ${name}: ${v.toFixed(0)}%`}>
            <div className="absolute inset-x-0 bottom-0 bg-cpu" style={{ height: `${Math.min(v, 100)}%` }} />
          </div>
          <div className="pt-0.5 text-center text-dim">{v.toFixed(0)}</div>
        </div>
      ))}
    </div>
  );
}

function CpuPanel() {
  const util = useStore((s) => s.frame?.system.cpu.utility_pct);
  const time = useStore((s) => s.frame?.system.cpu.time_pct);
  const temp = useStore((s) => s.thermal?.cpu_c);
  return (
    <Panel title="Processor" color="var(--color-cpu)">
      <Row label="Utility, adjusted for clock speed"><Value metric={util} format={(v: number) => pct(v, 1)} /></Row>
      <Row label="Time busy"><Value metric={time} format={(v: number) => pct(v, 1)} /></Row>
      <Row label="Temperature"><Value metric={temp} format={(v: number) => `${v.toFixed(0)} °C`} /></Row>
      <Cores />
    </Panel>
  );
}

function MemoryPanel() {
  const memory = useStore((s) => s.frame?.system.memory);
  const commit = useStore((s) => s.frame?.system.commit_bytes);
  const processCount = useStore((s) => s.frame?.process_count);
  const m = memory?.value;
  return (
    <Panel title="Memory" color="var(--color-ram)">
      <Row label="Used">{bytes(m?.used)}{m && ` (${pct((m.used / m.total) * 100)})`}</Row>
      <Row label="Available">{bytes(m?.available)}</Row>
      <Row label="Installed and usable">{bytes(m?.total)}</Row>
      <Row label="Committed, including page file"><Value metric={commit} format={bytes} /></Row>
      <Row label="Processes">{processCount ?? "–"}</Row>
    </Panel>
  );
}

function GpuPanel() {
  const g = useStore((s) => s.frame?.system.gpu);
  return (
    <Panel title="Graphics" color="var(--color-gpu)">
      <Row label="Busiest engine load"><Value metric={g?.total_pct} format={(v: number) => pct(v, 1)} /></Row>
      <Row label="Busiest engine">{g?.busiest_engine ?? "–"}</Row>
      <Row label="Dedicated memory">
        {g?.dedicated_bytes.value === 0 ? "None (integrated graphics)" : <Value metric={g?.dedicated_bytes} format={bytes} />}
      </Row>
      <Row label="Shared memory"><Value metric={g?.shared_bytes} format={bytes} /></Row>
      <Row label="Temperature"><span className="text-dim" title="Windows reports no temperature for this graphics adapter">Not available</span></Row>
    </Panel>
  );
}

function DiskPanel() {
  const r = useStore((s) => s.frame?.system.disk_read_bps);
  const w = useStore((s) => s.frame?.system.disk_write_bps);
  const volumes = useStore((s) => s.volumes);
  return (
    <Panel title="Disk" color="var(--color-disk)">
      <Row label="Read"><Value metric={r} format={rate} /></Row>
      <Row label="Write"><Value metric={w} format={rate} /></Row>
      {volumes?.map((v) => (
        <Row key={v.root} label={`${v.root.slice(0, 2)} ${v.filesystem}`}>
          {bytes(v.total - v.free)} used, {bytes(v.free)} free
        </Row>
      ))}
    </Panel>
  );
}

function NetPanel() {
  const d = useStore((s) => s.frame?.system.net_recv_bps);
  const u = useStore((s) => s.frame?.system.net_sent_bps);
  return (
    <Panel title="Network" color="var(--color-net)">
      <Row label="Download"><Value metric={d} format={rate} /></Row>
      <Row label="Upload"><Value metric={u} format={rate} /></Row>
    </Panel>
  );
}

function ThermalPanel() {
  const t = useStore((s) => s.thermal);
  return (
    <Panel title="Firmware temperature zones" color="var(--color-line)">
      <p className="pb-2 text-dim">These come from laptop firmware. They are estimates, not per-core sensors.</p>
      {t?.zones.map(([name, c]) => (
        <Row key={name} label={name.replace("\\_TZ.", "")}><span className="is-estimate">{c.toFixed(0)} °C</span></Row>
      ))}
      {!!t?.rejected_zones.length && <p className="pt-2 text-dim">Ignored as invalid: {t.rejected_zones.map((n) => n.replace("\\_TZ.", "")).join(", ")}</p>}
    </Panel>
  );
}

export default function Hardware() {
  return (
    <>
      <header className="border-b border-line px-3 py-1.5">
        <h1 className="text-[15px] font-semibold">Hardware</h1>
      </header>
      <div className="scroll-thin grid flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-2 overflow-y-auto p-2">
        <CpuPanel />
        <MemoryPanel />
        <GpuPanel />
        <DiskPanel />
        <NetPanel />
        <ThermalPanel />
      </div>
    </>
  );
}
