import { useEffect, useRef } from "react";
import { getIntervalMs, onTick, series, type ChannelKey } from "../lib/store";

/** A small canvas trace of the last `seconds` of one channel. Redraws on each reading, outside React. */
export function Sparkline({ channel, color, seconds = 120, percent, label }: { channel: ChannelKey; color: string; seconds?: number; percent?: boolean; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const resolved = getComputedStyle(document.documentElement).getPropertyValue(color.slice(4, -1)).trim() || color;
    const draw = () => {
      const dpr = Math.min(window.devicePixelRatio, 2);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (canvas.width !== Math.round(w * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const now = Date.now() / 1000;
      const from = now - seconds;
      const ts = series.t as number[];
      const ys = series[channel];
      let start = ts.length;
      while (start > 0 && ts[start - 1] >= from) start -= 1;
      // Same rule as the traces: a gap is a few missed readings, whatever the sampling interval is.
      const maxGap = Math.max(getIntervalMs() * 3, 3000) / 1000;
      let max = percent ? 100 : 1;
      if (!percent) for (let i = start; i < ts.length; i += 1) max = Math.max(max, (ys[i] ?? 0) * 1.15);
      ctx.beginPath();
      let drawing = false;
      for (let i = start; i < ts.length; i += 1) {
        const v = ys[i];
        // A missing reading breaks the line rather than drawing a zero.
        if (v == null || (i > start && ts[i] - ts[i - 1] > maxGap)) {
          drawing = false;
          if (v == null) continue;
        }
        const x = ((ts[i] - from) / seconds) * w;
        const y = h - 1 - (v / max) * (h - 2);
        if (drawing) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        drawing = true;
      }
      ctx.strokeStyle = resolved;
      ctx.lineWidth = 1.25;
      ctx.stroke();
    };
    draw();
    return onTick(draw);
  }, [channel, color, seconds, percent]);
  return <canvas ref={ref} role="img" aria-label={label} className="block h-9 w-full" />;
}
