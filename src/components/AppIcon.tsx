import { useEffect, useState } from "react";
import { call, useStore } from "../lib/store";

// Icons are read once per program file by the backend; this cache keeps them for the session.
const cache = new Map<string, string | null>();
const waiting = new Map<string, ((v: string | null) => void)[]>();
let queued: string[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

function flush() {
  timer = null;
  const batch = queued.slice(0, 64);
  queued = queued.slice(64);
  if (queued.length) timer = setTimeout(flush, 30);
  void call<(string | null)[]>("app_icons", { paths: batch }).then((r) => {
    batch.forEach((p, i) => {
      const v = r?.[i] ?? null;
      cache.set(p, v);
      waiting.get(p)?.forEach((f) => f(v));
      waiting.delete(p);
    });
  });
}

function request(path: string, done: (v: string | null) => void) {
  const list = waiting.get(path);
  if (list) {
    list.push(done);
    return;
  }
  waiting.set(path, [done]);
  queued.push(path);
  // Cards mount together; one short wait turns them into a single request.
  if (!timer) timer = setTimeout(flush, 30);
}

function useIcon(path: string | null): string | null {
  const preview = useStore((s) => s.preview);
  const [src, setSrc] = useState<string | null>(() => (path ? (cache.get(path) ?? null) : null));
  useEffect(() => {
    if (!path || preview) return;
    if (cache.has(path)) {
      setSrc(cache.get(path) ?? null);
      return;
    }
    let live = true;
    request(path, (v) => live && setSrc(v));
    return () => {
      live = false;
    };
  }, [path, preview]);
  return src;
}

/** The program's own icon, or its initial on a tinted tile when Windows has none for it. */
export function AppIcon({ path, name, size = 32, tint = "var(--color-line-strong)" }: { path: string | null; name: string; size?: number; tint?: string }) {
  const src = useIcon(path);
  if (src) return <img src={src} alt="" width={size} height={size} className="shrink-0" />;
  const letter = name.replace(/^Project:\s*/, "").trim().charAt(0).toUpperCase() || "?";
  return (
    <span
      aria-hidden
      className="grid shrink-0 place-items-center rounded-[var(--radius-ctl)] font-semibold text-ink"
      style={{ width: size, height: size, fontSize: size * 0.46, background: `color-mix(in srgb, ${tint} 30%, var(--color-raised))` }}
    >
      {letter}
    </span>
  );
}
