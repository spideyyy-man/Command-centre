import { describe, expect, it } from "vitest";
import { breakdownNotes, categoryTotals, crumbs, rowsOf, weightOf } from "./storage";
import type { FolderView, Item } from "./types";

const item = (name: string, is_dir: boolean, bytes: number | null = null, extra: Partial<Item> = {}): Item => ({ name, path: `D:\\p\\${name}`, is_dir, bytes, modified: 0, link: false, cloud_only: false, ...extra });

const view: FolderView = {
  listing: {
    path: "D:\\p",
    parent: "D:\\",
    denied: false,
    unreadable: 0,
    items: [item("node_modules", true), item("src", true), item("readme.md", false, 2_000), item("cache", true), item("link", true, null, { link: true })],
  },
  sizes: {
    "d:\\p\\node_modules": { bytes: 500_000_000, files: 1, folders: 1, newest: 0, scanned_at: 0 },
    "d:\\p\\src": { bytes: 3_000_000, files: 1, folders: 1, newest: 0, scanned_at: 0 },
  },
  stale_before: 0,
};

describe("rowsOf", () => {
  it("sorts by known size and puts unmeasured entries last", () => {
    expect(rowsOf(view).map((r) => r.item.name)).toEqual(["node_modules", "src", "readme.md", "cache", "link"]);
  });
});

describe("categoryTotals", () => {
  it("adds measured bytes per category and counts unmeasured folders, not links", () => {
    const t = categoryTotals(rowsOf(view));
    expect(t.parts).toEqual([
      ["dependencies", 500_000_000],
      ["folders", 3_000_000],
      ["files", 2_000],
    ]);
    expect(t.unmeasured).toBe(1);
  });
});

describe("weightOf", () => {
  it("is 0 up to 1 MB, 1 from 1 TB, and rises in between", () => {
    expect(weightOf(null)).toBe(0);
    expect(weightOf(1 << 20)).toBe(0);
    expect(weightOf(2 ** 40)).toBe(1);
    expect(weightOf(2 ** 50)).toBe(1);
    const gb = weightOf(2 ** 30);
    expect(gb).toBeGreaterThan(0.4);
    expect(gb).toBeLessThan(0.6);
  });
});

describe("paths", () => {
  it("splits into breadcrumbs", () => {
    expect(crumbs("C:\\Users\\me\\")).toEqual([
      { label: "C:", path: "C:\\" },
      { label: "Users", path: "C:\\Users" },
      { label: "me", path: "C:\\Users\\me" },
    ]);
  });
});

describe("breakdownNotes", () => {
  it("is empty for a complete measurement", () => {
    expect(breakdownNotes({ cancelled: false, denied: 0, links_skipped: 0 })).toEqual([]);
  });
  it("says when a total is partial, unreadable or skipped", () => {
    const notes = breakdownNotes({ cancelled: true, denied: 3, links_skipped: 1 });
    expect(notes).toHaveLength(3);
    expect(notes[0]).toMatch(/partial/);
    expect(notes[1]).toBe("3 items couldn't be read and aren't counted");
    expect(notes[2]).toBe("1 link not followed");
  });
});
