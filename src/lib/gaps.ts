/**
 * Inserts an empty point wherever readings are further apart than `maxGap` seconds.
 * Without it a chart draws a straight line across time when nothing was measured.
 */
export function breakGaps<T extends (number | null)[]>(t: number[], ys: T[], maxGap: number): [number[], T[]] {
  const times: number[] = [];
  const out = ys.map(() => [] as (number | null)[]);
  for (let i = 0; i < t.length; i += 1) {
    if (i > 0 && t[i] - t[i - 1] > maxGap) {
      times.push(t[i - 1] + maxGap);
      out.forEach((column) => column.push(null));
    }
    times.push(t[i]);
    out.forEach((column, c) => column.push(ys[c][i]));
  }
  return [times, out as T[]];
}

/** Keeps the end of a long path, which is the part that tells folders apart. */
export function tailOfPath(path: string, segments = 2): string {
  const parts = path.split("\\").filter(Boolean);
  return parts.length <= segments ? path : `…\\${parts.slice(-segments).join("\\")}`;
}
