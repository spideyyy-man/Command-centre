import { useEffect, useRef, useState } from "react";
import uPlot from "uplot";
import { call, useStore } from "../lib/store";
import { pct, rate } from "../lib/format";
import { breakGaps } from "../lib/gaps";
import type { HistorySeries } from "../lib/types";

export const dateLabel = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export interface ChartProps {
  label: string;
  color: string;
  percent: boolean;
  format: (v: number) => string;
  t: number[];
  values: (number | null)[];
  peaks?: (number | null)[];
  /** Seconds between points. Gaps wider than a few points mean the app wasn't running. */
  resolution: number;
  last: boolean;
  syncKey: string;
  /** Smallest top of the scale for non-percent charts, so a quiet trace stays flat. Defaults to 1 KB for byte rates. */
  floor?: number;
}

/** One stacked trace with a shared, synchronised cursor. A gap in the data is drawn as a gap. */
export function Chart({ label, color, percent, format, t, values, peaks, resolution, last, syncKey, floor = 1024 }: ChartProps) {
  const box = useRef<HTMLDivElement>(null);
  const value = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = box.current!;
    const columns = peaks ? [values, peaks] : [values];
    const [times, plotted] = breakGaps(t, columns, resolution >= 60 ? resolution * 3 : 30);
    const plot = new uPlot(
      {
        width: Math.max(el.clientWidth, 10),
        height: Math.max(el.clientHeight, 10),
        padding: [4, 8, 0, 0],
        legend: { show: false },
        cursor: { sync: { key: syncKey }, y: false, drag: { x: false, y: false }, points: { show: false } },
        scales: { y: { range: percent ? [0, 100] : (_u, _min, max) => [0, Math.max(max * 1.15, floor)] } },
        axes: [
          last
            ? { stroke: "#8b918c", grid: { stroke: "#232b30", width: 1 }, ticks: { show: false }, size: 22, space: 110, font: '11px "Schibsted Grotesk Variable", sans-serif', values: (_u, s) => s.map(dateLabel) }
            : { size: 0, space: 110, values: (_u, s) => s.map(() => ""), grid: { stroke: "#232b30", width: 1 }, ticks: { show: false } },
          { show: false },
        ],
        series: [{}, { stroke: color, width: 1.25, fill: `${color}22`, points: { show: false } }, ...(peaks ? [{ stroke: `${color}55`, width: 1, points: { show: false } }] : [])],
        hooks: {
          setCursor: [
            (u) => {
              const i = u.cursor.idx;
              const v = i == null ? null : (u.data[1][i] as number | null);
              if (value.current) value.current.textContent = v == null ? "" : format(v);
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
  }, [label, color, percent, format, t, values, peaks, resolution, last, syncKey, floor]);
  return (
    <section aria-label={label} className="flex min-h-[84px] flex-1 border-b border-line">
      <div className="w-28 shrink-0 border-r border-line px-3 py-2">
        <div className="t-small text-dim">{label}</div>
        <span ref={value} className="t-heading" style={{ color }} />
      </div>
      <div className="relative min-w-0 flex-1">
        <div ref={box} className="absolute inset-0" />
      </div>
    </section>
  );
}

const traces = [
  { key: "cpu", label: "CPU", color: "#e3aa4c", percent: true, format: (v: number) => pct(v), peak: "cpu_max" },
  { key: "ram", label: "Memory", color: "#5db8cc", percent: true, format: (v: number) => pct(v), peak: "ram_max" },
  { key: "gpu", label: "GPU", color: "#df7f98", percent: true, format: (v: number) => pct(v) },
  { key: "disk", label: "Disk", color: "#9cc77f", percent: false, format: rate },
  { key: "net", label: "Network", color: "#a195e0", percent: false, format: rate },
] as const;

/** The five system traces for a period, from the recorded history. */
export default function HistoryCharts({ seconds }: { seconds: number }) {
  const preview = useStore((s) => s.preview);
  const [data, setData] = useState<HistorySeries | null>(null);
  useEffect(() => {
    let current = true;
    void call<HistorySeries>("history_range", { seconds }).then((d) => current && setData(d ?? null));
    return () => {
      current = false;
    };
  }, [seconds]);
  if (!data || data.t.length < 2) {
    return <p className="p-4 text-dim">{preview ? "History is recorded by the desktop app." : "History builds up while Command Center is open. Nothing is recorded for this period yet."}</p>;
  }
  return (
    <div className="flex min-h-[440px] flex-1 flex-col">
      {traces.map((tr, i) => (
        <Chart
          key={tr.key}
          label={tr.label}
          color={tr.color}
          percent={tr.percent}
          format={tr.format}
          t={data.t}
          values={data[tr.key]}
          peaks={"peak" in tr ? data[tr.peak] : undefined}
          resolution={data.resolution_seconds}
          last={i === traces.length - 1}
          syncKey="history"
        />
      ))}
    </div>
  );
}
