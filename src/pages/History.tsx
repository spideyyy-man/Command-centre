import { useEffect, useRef, useState } from "react";
import uPlot from "uplot";
import { call, useStore } from "../lib/store";
import { bytes, pct, rate } from "../lib/format";
import { breakGaps } from "../lib/gaps";
import type { AppUse, HistoryEvent, HistorySeries } from "../lib/types";

const ranges = [
  { label: "1 hour", seconds: 3600 },
  { label: "6 hours", seconds: 6 * 3600 },
  { label: "24 hours", seconds: 86_400 },
  { label: "7 days", seconds: 7 * 86_400 },
];

const dateLabel = (seconds: number) => new Date(seconds * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

interface Trace {
  key: "cpu" | "ram" | "gpu" | "disk" | "net";
  label: string;
  color: string;
  percent: boolean;
  format: (v: number) => string;
  peak?: "cpu_max" | "ram_max";
}

const traces: Trace[] = [
  { key: "cpu", label: "CPU", color: "#f2b84b", percent: true, format: (v) => pct(v), peak: "cpu_max" },
  { key: "ram", label: "Memory", color: "#4fc3e8", percent: true, format: (v) => pct(v), peak: "ram_max" },
  { key: "gpu", label: "GPU", color: "#e66bb0", percent: true, format: (v) => pct(v) },
  { key: "disk", label: "Disk", color: "#a6d65a", percent: false, format: rate },
  { key: "net", label: "Network", color: "#9a8cff", percent: false, format: rate },
];

function Chart({ trace, data, last }: { trace: Trace; data: HistorySeries; last: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const value = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = box.current!;
    const peakSeries = trace.peak ? [{ stroke: `${trace.color}55`, width: 1, points: { show: false } }] : [];
    const columns = trace.peak ? [data[trace.key], data[trace.peak]] : [data[trace.key]];
    // A gap means the app wasn't running, so the chart must show nothing there.
    const [times, plotted] = breakGaps(data.t, columns, data.resolution_seconds >= 60 ? 180 : 30);
    const plot = new uPlot(
      {
        width: Math.max(el.clientWidth, 10),
        height: Math.max(el.clientHeight, 10),
        padding: [4, 8, 0, 0],
        legend: { show: false },
        cursor: { sync: { key: "history" }, y: false, drag: { x: false, y: false }, points: { show: false } },
        scales: { y: { range: trace.percent ? [0, 100] : (_u, _min, max) => [0, Math.max(max * 1.15, 1024)] } },
        axes: [
          last
            ? { stroke: "#98a2b3", grid: { stroke: "#262d3a", width: 1 }, ticks: { show: false }, size: 22, space: 110, font: '11px "Archivo Variable", sans-serif', values: (_u, s) => s.map(dateLabel) }
            : { size: 0, space: 110, values: (_u, s) => s.map(() => ""), grid: { stroke: "#262d3a", width: 1 }, ticks: { show: false } },
          { show: false },
        ],
        series: [{}, { stroke: trace.color, width: 1.25, fill: `${trace.color}22`, points: { show: false } }, ...peakSeries],
        hooks: {
          setCursor: [
            (u) => {
              const i = u.cursor.idx;
              const v = i == null ? null : (u.data[1][i] as number | null);
              if (value.current) value.current.textContent = v == null ? "" : trace.format(v);
            },
          ],
        },
      },
      [times, ...plotted] as uPlot.AlignedData,
      el,
    );
    const observer = new ResizeObserver(() => plot.setSize({ width: Math.max(el.clientWidth, 10), height: Math.max(el.clientHeight, 10) }));
    observer.observe(el);
    return () => {
      observer.disconnect();
      plot.destroy();
    };
  }, [trace, data, last]);
  return (
    <section aria-label={trace.label} className="flex min-h-[90px] flex-1 border-b border-line">
      <div className="w-28 shrink-0 border-r border-line px-3 py-2">
        <div className="text-dim">{trace.label}</div>
        <span ref={value} className="text-[15px] font-medium" style={{ color: trace.color }} />
      </div>
      <div className="relative min-w-0 flex-1">
        <div ref={box} className="absolute inset-0" />
      </div>
    </section>
  );
}

export default function History() {
  const preview = useStore((s) => s.preview);
  const [seconds, setSeconds] = useState(3600);
  const [data, setData] = useState<HistorySeries | null>(null);
  const [apps, setApps] = useState<AppUse[]>([]);
  const [events, setEvents] = useState<HistoryEvent[]>([]);

  useEffect(() => {
    if (preview) return;
    let current = true;
    const load = async () => {
      const [series, a, e] = await Promise.all([
        call<HistorySeries>("history_range", { seconds }),
        call<AppUse[]>("history_apps", { seconds }),
        call<HistoryEvent[]>("history_events", { seconds }),
      ]);
      if (!current) return;
      setData(series ?? null);
      setApps(a ?? []);
      setEvents(e ?? []);
    };
    void load();
    return () => {
      current = false;
    };
  }, [seconds, preview]);

  return (
    <>
      <header className="flex items-center justify-between border-b border-line px-3 py-1.5">
        <h1 className="text-[15px] font-semibold">History</h1>
        <div role="group" aria-label="Time range" className="flex gap-px">
          {ranges.map((r) => (
            <button key={r.seconds} aria-pressed={seconds === r.seconds} onClick={() => setSeconds(r.seconds)} className={`cursor-pointer px-2 py-1 ${seconds === r.seconds ? "bg-raised text-ink" : "text-dim hover:text-ink"}`}>
              {r.label}
            </button>
          ))}
        </div>
      </header>
      <div className="flex min-h-0 flex-1 max-[960px]:flex-col max-[960px]:overflow-y-auto">
        <div className="flex min-w-0 flex-1 flex-col max-[960px]:min-h-[480px]">
          {data && data.t.length > 1 ? (
            traces.map((t, i) => <Chart key={t.key} trace={t} data={data} last={i === traces.length - 1} />)
          ) : (
            <p className="p-4 text-dim">{preview ? "History is recorded by the desktop app." : "History builds up while Command Center is open. Check back in a minute."}</p>
          )}
        </div>
        <aside className="scroll-thin w-80 shrink-0 overflow-y-auto border-l border-line max-[960px]:w-full max-[960px]:border-l-0">
          <section className="border-b border-line px-3 py-2">
            <h2 className="pb-1 font-medium">Biggest memory users in this period</h2>
            {apps.length === 0 && <p className="text-dim">Nothing recorded yet.</p>}
            {apps.map((a) => (
              <div key={a.name} className="flex justify-between gap-3 py-0.5">
                <span className="truncate text-dim">{a.name}</span>
                <span className="shrink-0">{bytes(a.average)} <span className="text-dim">peak {bytes(a.peak)}</span></span>
              </div>
            ))}
          </section>
          <section className="px-3 py-2">
            <h2 className="pb-1 font-medium">Events</h2>
            {events.length === 0 && <p className="text-dim">No events in this period.</p>}
            {events.map((e, i) => (
              <div key={`${e.t}-${i}`} className="py-1">
                <div className="text-[11px] text-dim">{dateLabel(e.t)}</div>
                <div className={e.severity === "warning" ? "text-alarm" : ""}>{e.text}</div>
              </div>
            ))}
          </section>
        </aside>
      </div>
    </>
  );
}
