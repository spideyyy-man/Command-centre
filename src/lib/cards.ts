// Pure layout and input logic for Storage Explorer's card view. No DOM here, so it can be tested.

export const CARD_H = 158;
export const GAP = 16;
const CARD_MIN_W = 236;
const SRC_TOP = 60;
/** Height of the open folder's card at the top of a level, where the connectors start. */
export const SRC_H = 92;
const FOOTER_H = 52;

export interface Grid {
  cols: number;
  rows: number;
  /** Card width. */
  cw: number;
  /** Left and right margin. */
  side: number;
  srcTop: number;
  srcW: number;
  gridTop: number;
  width: number;
}

/** Columns and rows that fit a width × height area; at least 2 columns and 1 row. */
export function cardGrid(width: number, height: number): Grid {
  const side = width < 760 ? 16 : 40;
  const cols = Math.max(2, Math.min(5, Math.floor((width - side * 2 + GAP) / (CARD_MIN_W + GAP))));
  const gridTop = SRC_TOP + SRC_H + 64;
  const rows = Math.max(1, Math.floor((height - gridTop - FOOTER_H + GAP) / (CARD_H + GAP)));
  const cw = (width - side * 2 - GAP * (cols - 1)) / cols;
  return { cols, rows, cw, side, srcTop: SRC_TOP, srcW: Math.min(480, width - side * 2), gridTop, width };
}

/** Top-left corner of each of `count` cards. The last row is centred so a short level doesn't hug the left edge. */
export function placeCards(count: number, g: Grid): { left: number; top: number }[] {
  const rowsUsed = Math.ceil(count / g.cols);
  const lastRow = count - (rowsUsed - 1) * g.cols;
  return Array.from({ length: count }, (_, i) => {
    const r = Math.floor(i / g.cols);
    const col = i % g.cols;
    const inRow = r === rowsUsed - 1 ? lastRow : g.cols;
    const offset = ((g.cols - inRow) * (g.cw + GAP)) / 2;
    return { left: g.side + offset + col * (g.cw + GAP), top: g.gridTop + r * (CARD_H + GAP) };
  });
}

/** Keeps the first items that fit `cap` slots; when some don't fit, the last slot is kept for a "more" card. */
export function foldMore<T>(items: T[], cap: number): { shown: T[]; rest: T[] } {
  if (items.length <= cap) return { shown: items, rest: [] };
  const keep = Math.max(0, cap - 1);
  return { shown: items.slice(0, keep), rest: items.slice(keep) };
}

/** A share of a total as short text: 42%, 3.5%, <0.1%. */
export function shareText(x: number): string {
  if (x >= 0.1) return `${Math.round(x * 100)}%`;
  if (x >= 0.001) return `${(x * 100).toFixed(1)}%`;
  return "<0.1%";
}

/**
 * Turns a stream of wheel deltas into at most one step per gesture: 1 (in), -1 (out) or 0 (nothing).
 * A gesture ends after `quietMs` without wheel events. Without this, a trackpad's momentum or a few fast
 * notches keep firing after the first step and dive or climb several levels at once.
 * For `lockMs` after a step a pause can't end the gesture either: opening a level can stall the page long
 * enough that the rest of the same flick arrives after a gap and would otherwise count as a new one.
 */
export function wheelGate(quietMs = 200, threshold = 24, lockMs = 700) {
  let last = -Infinity;
  let stepAt = -Infinity;
  let sum = 0;
  let spent = false;
  return (deltaY: number, now: number): -1 | 0 | 1 => {
    if (now - last > quietMs && now - stepAt > lockMs) {
      sum = 0;
      spent = false;
    }
    last = now;
    if (spent) return 0;
    sum += deltaY;
    if (Math.abs(sum) < threshold) return 0;
    spent = true;
    stepAt = now;
    return sum > 0 ? 1 : -1;
  };
}
