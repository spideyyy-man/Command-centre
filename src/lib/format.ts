// Windows Task Manager counts in powers of 1024 and labels them GB, so this matches what people compare against.
const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;
const TB = GB * 1024;

export function bytes(v: number | null | undefined): string {
  if (v == null) return "–";
  if (v >= TB) return `${(v / TB).toFixed(2)} TB`;
  if (v >= GB) return `${(v / GB).toFixed(v >= 100 * GB ? 0 : 1)} GB`;
  if (v >= MB) return `${(v / MB).toFixed(v >= 100 * MB ? 0 : 1)} MB`;
  if (v >= KB) return `${(v / KB).toFixed(0)} KB`;
  return `${Math.round(v)} B`;
}

export function rate(v: number | null | undefined): string {
  return v == null ? "–" : `${bytes(v)}/s`;
}

export function pct(v: number | null | undefined, digits = 0): string {
  return v == null ? "–" : `${v.toFixed(digits)}%`;
}

/** Converts a Windows FILETIME (100 ns ticks since 1601) to a local date and time. */
export function fileTime(ticks: string): string {
  const value = Number(ticks);
  if (!value) return "–";
  return new Date(value / 10_000 - 11_644_473_600_000).toLocaleString();
}
