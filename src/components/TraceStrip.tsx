import { useEffect, useRef, type ReactNode } from "react";
import uPlot from "uplot";
import { breakGaps } from "../lib/gaps";
import { getIntervalMs, getWindowSeconds, onTick, series, type ChannelKey } from "../lib/store";

interface Props {
  channel: ChannelKey;
  label: string;
  color: string;
  /** Fixed 0–100 for percentages, otherwise auto-scaled with a minimum so quiet traces stay flat. */
  percent?: boolean;
  floor?: number;
  format: (v: number) => string;
  showAxis?: boolean;
  children: ReactNode;
}

const GRID = "#232b30";
const clock = (seconds: number) =>
  new Date(seconds * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function windowed(channel: ChannelKey): uPlot.AlignedData {
  const cutoff = Date.now() / 1000 - getWindowSeconds();
  let i = 0;
  while (i < series.t.length && (series.t[i] as number) < cutoff) i += 1;
  const [t, [y]] = breakGaps(series.t.slice(i) as number[], [series[channel].slice(i)], Math.max(getIntervalMs() * 3, 3000) / 1000);
  return [t, y];
}

/** One channel of the shared timeline. Draws on canvas outside React, so live updates cost no re-render. */
export function TraceStrip({ channel, label, color, percent, floor = 1, format, showAxis, children }: Props) {
  const plotBox = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLDivElement>(null);
  const hover = useRef<HTMLDivElement>(null);
  const peak = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const box = plotBox.current!;
    const plot = new uPlot(
      {
        width: Math.max(box.clientWidth, 10),
        height: Math.max(box.clientHeight, 10),
        padding: [4, 0, 0, 0],
        legend: { show: false },
        cursor: {
          sync: { key: "traces" },
          y: false,
          drag: { x: false, y: false },
          points: { show: false },
        },
        scales: {
          x: {
            time: true,
            range: () => {
              const now = Date.now() / 1000;
              return [now - getWindowSeconds(), now];
            },
          },
          y: {
            range: percent ? [0, 100] : (_u, _min, max) => [0, Math.max(max * 1.15, floor)],
          },
        },
        axes: [
          showAxis
            ? { stroke: "#8b918c", grid: { stroke: GRID, width: 1 }, ticks: { show: false }, size: 22, space: 90, font: '11px "Schibsted Grotesk Variable", sans-serif', values: (_u, splits) => splits.map(clock) }
            : { size: 0, space: 90, values: (_u, splits) => splits.map(() => ""), grid: { stroke: GRID, width: 1 }, ticks: { show: false } },
          { show: false },
        ],
        series: [{}, { stroke: color, width: 1.25, fill: `${color}22`, points: { show: false } }],
        hooks: {
          setCursor: [
            (u) => {
              const idx = u.cursor.idx;
              const v = idx == null ? null : (u.data[1][idx] as number | null);
              const hovering = v != null;
              if (hover.current && live.current) {
                hover.current.textContent = hovering ? format(v) : "";
                hover.current.style.display = hovering ? "block" : "none";
                live.current.style.display = hovering ? "none" : "block";
              }
            },
          ],
        },
      },
      windowed(channel),
      box,
    );

    const redraw = () => {
      const data = windowed(channel);
      plot.setData(data);
      if (peak.current && !percent) {
        const known = (data[1] as (number | null)[]).filter((v): v is number => v != null);
        // No reading in the window is not a peak of zero.
        peak.current.textContent = known.length ? `peak ${format(Math.max(...known))}` : "no readings";
      }
    };
    redraw();
    const stop = onTick(redraw);
    const observer = new ResizeObserver(() => {
      plot.setSize({ width: Math.max(box.clientWidth, 10), height: Math.max(box.clientHeight, 10) });
    });
    observer.observe(box);
    return () => {
      stop();
      observer.disconnect();
      plot.destroy();
    };
  }, [channel, color, percent, floor, format, showAxis]);

  return (
    <section aria-label={label} className="flex min-h-0 flex-1 border-b border-line">
      <div className="w-44 shrink-0 border-r border-line px-3 py-2">
        <div className="flex items-center gap-1.5 text-dim">
          <span className="inline-block h-2 w-2" style={{ background: color }} aria-hidden />
          {label}
        </div>
        <div ref={hover} className="text-[26px] leading-8 font-medium" style={{ display: "none", color }} />
        <div ref={live}>{children}</div>
      </div>
      <div className="relative min-w-0 flex-1">
        <div ref={plotBox} className="absolute inset-0" />
        {!percent && <span ref={peak} className="pointer-events-none absolute top-1 right-2 text-[11px] text-dim" />}
      </div>
    </section>
  );
}
