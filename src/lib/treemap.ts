export interface Box<T> {
  item: T;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Squarified treemap (Bruls, Huizing and van Wijk): lays items out in a w by h rectangle with areas
 * proportional to `size`, keeping cells close to square so sizes stay comparable by eye.
 * Items with no size are left out; the caller lists them separately.
 */
export function squarify<T>(items: T[], size: (t: T) => number, w: number, h: number): Box<T>[] {
  const list = items.map((item) => ({ item, v: size(item) })).filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
  const total = list.reduce((t, x) => t + x.v, 0);
  if (!list.length || w <= 0 || h <= 0 || total <= 0) return [];
  const scale = (w * h) / total;
  const areas = list.map((x) => ({ item: x.item, a: x.v * scale }));
  const out: Box<T>[] = [];
  let rect = { x: 0, y: 0, w, h };
  let row: typeof areas = [];

  const worst = (r: typeof areas, side: number) => {
    const s = r.reduce((t, x) => t + x.a, 0);
    const max = Math.max(...r.map((x) => x.a));
    const min = Math.min(...r.map((x) => x.a));
    return Math.max((side * side * max) / (s * s), (s * s) / (side * side * min));
  };
  const layout = (r: typeof areas) => {
    const s = r.reduce((t, x) => t + x.a, 0);
    if (rect.w >= rect.h) {
      const colW = s / rect.h;
      let y = rect.y;
      for (const x of r) {
        const hh = x.a / colW;
        out.push({ item: x.item, x: rect.x, y, w: colW, h: hh });
        y += hh;
      }
      rect = { x: rect.x + colW, y: rect.y, w: rect.w - colW, h: rect.h };
    } else {
      const rowH = s / rect.w;
      let x0 = rect.x;
      for (const x of r) {
        const ww = x.a / rowH;
        out.push({ item: x.item, x: x0, y: rect.y, w: ww, h: rowH });
        x0 += ww;
      }
      rect = { x: rect.x, y: rect.y + rowH, w: rect.w, h: rect.h - rowH };
    }
  };

  for (const next of areas) {
    const side = Math.min(rect.w, rect.h);
    if (!row.length || worst([...row, next], side) <= worst(row, side)) {
      row.push(next);
    } else {
      layout(row);
      row = [next];
    }
  }
  if (row.length) layout(row);
  return out;
}
