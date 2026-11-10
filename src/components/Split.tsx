import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

function remembered(id: string, fallback: number) {
  try {
    return Number(localStorage.getItem(`split:${id}`)) || fallback;
  } catch {
    return fallback;
  }
}

function remember(id: string, value: number) {
  try {
    localStorage.setItem(`split:${id}`, String(value));
  } catch {
    // Only a convenience: the default width still works.
  }
}

/** Two panes with a draggable divider. The right pane keeps a fixed width while the left one fills the rest. */
export function Split({ id, left, right, initial = 340 }: { id: string; left: ReactNode; right: ReactNode; initial?: number }) {
  const [width, setWidth] = useState(() => remembered(id, initial));
  const box = useRef<HTMLDivElement>(null);
  const clamp = (w: number) => Math.min(Math.max(w, 240), (box.current?.clientWidth ?? 1200) - 360);

  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId) || !box.current) return;
    const next = clamp(box.current.getBoundingClientRect().right - e.clientX);
    setWidth(next);
    remember(id, next);
  };
  const key = (e: KeyboardEvent) => {
    const step = e.key === "ArrowLeft" ? 24 : e.key === "ArrowRight" ? -24 : 0;
    if (!step) return;
    const next = clamp(width + step);
    setWidth(next);
    remember(id, next);
  };

  return (
    <div ref={box} className="flex min-h-0 flex-1 max-[960px]:flex-col max-[960px]:overflow-y-auto">
      <div className="flex min-w-0 flex-1 flex-col max-[960px]:min-h-[420px]">{left}</div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panels"
        tabIndex={0}
        onKeyDown={key}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={move}
        className="w-1 shrink-0 cursor-col-resize border-l border-line hover:bg-line max-[960px]:hidden"
      />
      <aside style={{ width }} className="scroll-thin shrink-0 overflow-y-auto max-[960px]:!w-full">
        {right}
      </aside>
    </div>
  );
}
