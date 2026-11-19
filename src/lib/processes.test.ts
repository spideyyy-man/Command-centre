import { describe, expect, it } from "vitest";
import { buildRows, type BuildOptions } from "./processes";
import type { ProcessRow } from "./types";

const p = (pid: number, name: string, parent: number | null, cpu: number, ram: number): ProcessRow => ({
  pid,
  parent,
  name,
  start: String(pid * 10),
  threads: 1,
  suspended: false,
  cpu,
  ram,
  ws: ram * 2,
  commit: ram,
  read: 0,
  write: 0,
  gpu: 0,
});

const all = [p(1, "root.exe", null, 1, 100), p(2, "node.exe", 1, 5, 300), p(3, "node.exe", 2, 10, 400), p(4, "code.exe", 1, 2, 50)];

const opts = (over: Partial<BuildOptions> = {}): BuildOptions => ({
  mode: "list",
  sort: "cpu",
  descending: true,
  query: "",
  app: "",
  expanded: new Set(),
  connections: new Map(),
  pathOf: () => undefined,
  ...over,
});

describe("buildRows", () => {
  it("sorts a flat list by the chosen column", () => {
    expect(buildRows(all, opts()).map((r) => r.process.pid)).toEqual([3, 2, 4, 1]);
    expect(buildRows(all, opts({ sort: "ram", descending: false })).map((r) => r.process.pid)).toEqual([4, 1, 2, 3]);
  });

  it("hides the idle process", () => {
    expect(buildRows([p(0, "System Idle Process", null, 90, 0), ...all], opts()).some((r) => r.process.pid === 0)).toBe(false);
  });

  it("groups by application and totals private memory, not working set", () => {
    const rows = buildRows(all, opts({ mode: "apps", sort: "ram" }));
    expect(rows[0].process.name).toBe("node.exe");
    expect(rows[0].process.ram).toBe(700);
    expect(rows[0].count).toBe(2);
  });

  it("keeps unavailable readings unavailable in a group total instead of showing 0", () => {
    const blank = (pid: number): ProcessRow => ({ ...p(pid, "svc.exe", null, 0, 10), cpu: null, read: null, write: null, gpu: null });
    const none = buildRows([blank(7), blank(8)], opts({ mode: "apps" }))[0].process;
    expect([none.cpu, none.read, none.write, none.gpu]).toEqual([null, null, null, null]);
    const some = buildRows([blank(7), p(8, "svc.exe", null, 3, 10)], opts({ mode: "apps" }))[0].process;
    expect(some.cpu).toBe(3);
  });

  it("only shows group members when expanded", () => {
    expect(buildRows(all, opts({ mode: "apps" })).length).toBe(3);
    expect(buildRows(all, opts({ mode: "apps", expanded: new Set(["app:node.exe"]) })).length).toBe(5);
  });

  it("nests children under expanded parents", () => {
    const rows = buildRows(all, opts({ mode: "tree", expanded: new Set(["1:10", "2:20"]), sort: "pid", descending: false }));
    expect(rows.map((r) => [r.process.pid, r.depth])).toEqual([[1, 0], [2, 1], [3, 2], [4, 1]]);
  });

  it("keeps a search result's ancestors visible in the tree", () => {
    const rows = buildRows(all, opts({ mode: "tree", query: "3", sort: "pid", descending: false }));
    expect(rows.map((r) => r.process.pid)).toEqual([1, 2, 3]);
  });

  it("treats a missing parent as a root rather than dropping the process", () => {
    const rows = buildRows([p(9, "orphan.exe", null, 0, 1)], opts({ mode: "tree" }));
    expect(rows.length).toBe(1);
  });

  it("filters by application", () => {
    expect(buildRows(all, opts({ app: "code.exe" })).map((r) => r.process.pid)).toEqual([4]);
  });
});
