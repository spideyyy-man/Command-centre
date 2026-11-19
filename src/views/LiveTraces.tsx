import { memo, type ReactNode } from "react";
import { setWindowSeconds, useStore } from "../lib/store";
import { bytes, pct, rate } from "../lib/format";
import type { ProcessRow } from "../lib/types";
import { Split } from "../components/Split";
import { TraceStrip } from "../components/TraceStrip";

const windows = [
  { label: "1 min", seconds: 60 },
  { label: "5 min", seconds: 300 },
  { label: "30 min", seconds: 1800 },
  { label: "1 hour", seconds: 3600 },
];

const fmtPct = (v: number) => pct(v);

function WindowPicker() {
  const current = useStore((s) => s.windowSeconds);
  return (
    <div role="group" aria-label="Time window" className="flex gap-px">
      {windows.map((w) => (
        <button
          key={w.seconds}
          aria-pressed={current === w.seconds}
          onClick={() => setWindowSeconds(w.seconds)}
          className={`cursor-pointer px-2 py-1 ${current === w.seconds ? "bg-raised text-ink" : "text-dim hover:text-ink"}`}
        >
          {w.label}
        </button>
      ))}
    </div>
  );
}

function Big({ color, children, sub }: { color: string; children: ReactNode; sub?: ReactNode }) {
  return (
    <>
      <div className="text-[26px] leading-8 font-medium" style={{ color }}>
        {children}
      </div>
      {sub && <div className="text-dim">{sub}</div>}
    </>
  );
}

function CpuReadout() {
  const util = useStore((s) => s.frame?.system.cpu.utility_pct.value);
  const count = useStore((s) => s.frame?.process_count);
  return <Big color="var(--color-cpu)" sub={count != null ? `${count} processes` : undefined}>{pct(util)}</Big>;
}

function RamReadout() {
  const used = useStore((s) => s.frame?.system.memory.value?.used);
  const total = useStore((s) => s.frame?.system.memory.value?.total);
  return (
    <Big color="var(--color-ram)" sub={`of ${bytes(total)}`}>
      {bytes(used)}
    </Big>
  );
}

function GpuReadout() {
  const g = useStore((s) => s.frame?.system.gpu.total_pct.value);
  const engine = useStore((s) => s.frame?.system.gpu.busiest_engine);
  return <Big color="var(--color-gpu)" sub={engine ? `Busiest engine: ${engine}` : undefined}>{pct(g)}</Big>;
}

function DiskReadout() {
  const r = useStore((s) => s.frame?.system.disk_read_bps.value);
  const w = useStore((s) => s.frame?.system.disk_write_bps.value);
  return <Big color="var(--color-disk)" sub={`Read ${rate(r)}, write ${rate(w)}`}>{rate(r != null && w != null ? r + w : null)}</Big>;
}

function NetReadout() {
  const d = useStore((s) => s.frame?.system.net_recv_bps.value);
  const u = useStore((s) => s.frame?.system.net_sent_bps.value);
  return <Big color="var(--color-net)" sub={`Down ${rate(d)}, up ${rate(u)}`}>{rate(d != null && u != null ? d + u : null)}</Big>;
}

const Traces = memo(function Traces() {
  return (
    <>
      <TraceStrip channel="cpu" label="CPU" color="#f2b84b" percent format={fmtPct}>
        <CpuReadout />
      </TraceStrip>
      <TraceStrip channel="ram" label="Memory" color="#4fc3e8" percent format={fmtPct}>
        <RamReadout />
      </TraceStrip>
      <TraceStrip channel="gpu" label="GPU" color="#e66bb0" percent format={fmtPct}>
        <GpuReadout />
      </TraceStrip>
      <TraceStrip channel="disk" label="Disk" color="#a6d65a" floor={1024 ** 2} format={rate}>
        <DiskReadout />
      </TraceStrip>
      <TraceStrip channel="net" label="Network" color="#9a8cff" floor={64 * 1024} format={rate} showAxis>
        <NetReadout />
      </TraceStrip>
    </>
  );
});

function Consumers({ title, rows, value }: { title: string; rows: ProcessRow[] | undefined; value: (p: ProcessRow) => string }) {
  return (
    <section className="border-b border-line px-3 py-2">
      <h2 className="pb-1 font-medium">{title}</h2>
      {rows ? (
        <ul>
          {rows.map((p) => (
            <li key={p.pid} className="flex justify-between gap-3 py-px">
              <span className="truncate text-dim">{p.name}</span>
              <span>{value(p)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-dim">Waiting for the first reading</p>
      )}
    </section>
  );
}

function TopCpu() {
  const rows = useStore((s) => s.frame?.top_cpu);
  return <Consumers title="Using the most CPU" rows={rows} value={(p) => pct(p.cpu, 1)} />;
}

function TopRam() {
  const rows = useStore((s) => s.frame?.top_ram);
  return <Consumers title="Using the most memory" rows={rows} value={(p) => bytes(p.ram)} />;
}

function Drives() {
  const volumes = useStore((s) => s.volumes);
  return (
    <section className="px-3 py-2">
      <h2 className="pb-1 font-medium">Drives</h2>
      {volumes?.map((v) => {
        const used = v.total > 0 ? ((v.total - v.free) / v.total) * 100 : 0;
        return (
          <div key={v.root} className="py-1">
            <div className="flex justify-between">
              <span>{v.root.slice(0, 2)}</span>
              <span className="text-dim">{bytes(v.free)} free of {bytes(v.total)}</span>
            </div>
            <div className="mt-1 h-1 bg-raised">
              <div className="h-1" style={{ width: `${used}%`, background: used > 90 ? "var(--color-alarm)" : "var(--color-disk)" }} />
            </div>
          </div>
        );
      })}
    </section>
  );
}

function WorthKnowing() {
  const insights = useStore((s) => s.insights);
  if (!insights?.length) return null;
  return (
    <section className="border-b border-line px-3 py-2">
      <h2 className="pb-1 font-medium">Worth knowing</h2>
      <ul>
        {insights.slice(0, 8).map((i) => (
          <li key={i.id} className={`py-0.5 ${i.severity === "warning" ? "text-alarm" : "text-dim"}`}>
            <span className={i.basis === "estimate" ? "is-estimate" : ""} title={i.basis === "estimate" ? "Identified from the program's name and command line" : undefined}>{i.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function LiveTraces() {
  return (
    <>
      <div className="flex items-center justify-between border-b border-line px-4 py-1.5">
        <h2 className="t-heading">Shared timeline</h2>
        <WindowPicker />
      </div>
      <Split
        id="overview"
        left={<Traces />}
        right={
          <>
            <WorthKnowing />
            <TopRam />
            <TopCpu />
            <Drives />
          </>
        }
      />
    </>
  );
}
