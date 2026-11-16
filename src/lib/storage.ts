// Pure helpers shared by Storage Explorer's spatial, list and treemap views.
import type { CachedFolder, FolderView, Item } from "./types";

export const pathKey = (p: string) => p.replace(/\\+$/, "").toLowerCase();

export type Category = "dependencies" | "build" | "cache" | "version_control" | "folders" | "files";

export const categoryInfo: Record<Category, { label: string; color: string }> = {
  dependencies: { label: "Dependencies", color: "var(--color-net)" },
  build: { label: "Build output", color: "var(--color-cpu)" },
  cache: { label: "Caches and temp", color: "var(--color-ram)" },
  version_control: { label: "Version control", color: "var(--color-sec-settings)" },
  folders: { label: "Other folders", color: "var(--color-disk)" },
  files: { label: "Files", color: "var(--color-faint)" },
};

/** What a folder usually holds, judged from its name only. A hint for colour, never a measurement. */
export function categoryOf(item: Pick<Item, "name" | "is_dir">): Category {
  if (!item.is_dir) return "files";
  const n = item.name.toLowerCase();
  if (["node_modules", ".venv", "venv", "vendor", "site-packages"].includes(n)) return "dependencies";
  if (["dist", "build", ".next", "out", "target"].includes(n)) return "build";
  if ([".cache", "cache", "__pycache__", ".turbo", "temp", "tmp"].includes(n)) return "cache";
  if (n === ".git") return "version_control";
  return "folders";
}

export const tint = (item: Pick<Item, "name" | "is_dir">) => categoryInfo[categoryOf(item)].color;

/** 0 at 1 MB or less, 1 at 1 TB or more, on a log scale. Drives object thickness only. */
export function weightOf(bytes: number | null): number {
  if (!bytes || bytes <= 1 << 20) return 0;
  return Math.min(1, Math.log10(bytes / (1 << 20)) / 6);
}

export interface Row {
  item: Item;
  size: number | null;
  cached: CachedFolder | null;
}

/** A folder's entries with their best-known sizes, largest first, unmeasured last, then by name. */
export function rowsOf(view: FolderView | null): Row[] {
  if (!view) return [];
  return view.listing.items
    .map((item) => {
      const cached = item.is_dir ? (view.sizes[pathKey(item.path)] ?? null) : null;
      return { item, cached, size: item.is_dir ? (cached?.bytes ?? null) : item.bytes };
    })
    .sort((a, b) => (b.size ?? -1) - (a.size ?? -1) || a.item.name.localeCompare(b.item.name));
}

/** Measured bytes per category among a folder's direct entries. Unmeasured entries are counted separately. */
export function categoryTotals(rows: Row[]): { parts: [Category, number][]; unmeasured: number } {
  const totals = new Map<Category, number>();
  let unmeasured = 0;
  for (const r of rows) {
    if (r.size == null) {
      if (r.item.is_dir && !r.item.link) unmeasured += 1;
      continue;
    }
    const c = categoryOf(r.item);
    totals.set(c, (totals.get(c) ?? 0) + r.size);
  }
  return { parts: [...totals.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]), unmeasured };
}

export function crumbs(path: string): { label: string; path: string }[] {
  const parts = path.replace(/\\+$/, "").split("\\");
  const out: { label: string; path: string }[] = [];
  let acc = "";
  parts.forEach((p, i) => {
    acc = i === 0 ? `${p}\\` : `${acc.replace(/\\+$/, "")}\\${p}`;
    out.push({ label: p, path: acc });
  });
  return out;
}

