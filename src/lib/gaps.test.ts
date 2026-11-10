import { describe, expect, it } from "vitest";
import { breakGaps, tailOfPath } from "./gaps";
import { buildRows } from "./processes";
import type { ProcessRow } from "./types";

describe("breakGaps", () => {
  it("leaves continuous readings alone", () => {
    const [t, [y]] = breakGaps([1, 2, 3], [[5, 6, 7]], 3);
    expect(t).toEqual([1, 2, 3]);
    expect(y).toEqual([5, 6, 7]);
  });

  it("adds an empty point in every series across a gap", () => {
    const [t, [a, b]] = breakGaps([1, 2, 100], [[1, 2, 3], [4, 5, 6]], 3);
    expect(t).toEqual([1, 2, 5, 100]);
    expect(a).toEqual([1, 2, null, 3]);
    expect(b).toEqual([4, 5, null, 6]);
  });

  it("handles empty input", () => {
    expect(breakGaps([], [[]], 3)).toEqual([[], [[]]]);
  });
});

describe("tailOfPath", () => {
  it("keeps the last folders of a long path", () => {
    expect(tailOfPath("D:\\work\\clients\\acme\\site")).toBe("…\\acme\\site");
  });
  it("leaves short paths alone", () => {
    expect(tailOfPath("C:\\site")).toBe("C:\\site");
  });
});

describe("large process lists", () => {
  it("builds 5,000 rows in every view quickly", () => {
    const all: ProcessRow[] = Array.from({ length: 5000 }, (_, i) => ({
      pid: i + 1,
      parent: i ? Math.floor(i / 3) + 1 : null,
      name: `app${i % 40}.exe`,
      start: String(i),
      threads: 3,
      suspended: false,
      cpu: i % 7,
      ram: i * 4096,
      ws: i * 8192,
      commit: i * 4096,
      read: 1,
      write: 1,
      gpu: 0,
    }));
    const expanded = new Set(all.map((p) => `${p.pid}:${p.start}`));
    for (const mode of ["list", "apps", "tree"] as const) {
      const started = performance.now();
      buildRows(all, { mode, sort: "cpu", descending: true, query: "", app: "", expanded, connections: new Map(), pathOf: () => undefined });
      expect(performance.now() - started, mode).toBeLessThan(100);
    }
  });
});
