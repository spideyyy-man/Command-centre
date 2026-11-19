import { describe, expect, it } from "vitest";
import { allWindows, desktopLabels, likelyRelated, stateOf } from "./resources";
import type { App, WindowInfo } from "./types";

const win = (title: string, extra: Partial<WindowInfo> = {}): WindowInfo => ({
  handle: Math.floor(Math.random() * 1e6),
  pid: 1,
  title,
  hung: false,
  focused: false,
  minimized: false,
  monitor: 1,
  desktop: null,
  current_desktop: null,
  ...extra,
});

const app = (key: string, kind: App["kind"], ram: number, windows: WindowInfo[], extra: Partial<App> = {}): App => ({
  key,
  name: key,
  kind,
  basis: "path",
  name_inferred: false,
  path: null,
  publisher: null,
  package: null,
  project: null,
  ram,
  cpu: 0,
  cpu_sustained: null,
  cpu_peak: null,
  process_count: 1,
  inferred_members: 0,
  hung: false,
  excluded: false,
  instances: [{ id: `${key}:1`, label: null, ram, cpu: 0, members: [], windows }],
  ...extra,
});

describe("likelyRelated", () => {
  const code = app("code", "app", 10, [win("App.tsx - site - Visual Studio Code"), win("notes.md - website-old - Visual Studio Code")]);
  const chrome = app("chrome", "app", 20, [win("Sites I like - Google Chrome")]);
  const proj = app("project:site", "project", 5, [win("site")]);

  it("matches a folder named as a whole word in a window title", () => {
    const r = likelyRelated("site", [code, chrome, proj]);
    expect(r.map((x) => x.app.key)).toEqual(["code"]);
    expect(r[0].titles).toEqual(["App.tsx - site - Visual Studio Code"]);
  });

  it("matches multi-word folder names in sequence, ignoring separators and case", () => {
    const c = app("code", "app", 1, [win("main.rs - System-Command-Center - VS Code")]);
    expect(likelyRelated("system command center", [c])).toHaveLength(1);
    expect(likelyRelated("command system", [c])).toHaveLength(0);
  });

  it("never treats a project's own bucket, or very short names, as related", () => {
    expect(likelyRelated("site", [proj])).toEqual([]);
    expect(likelyRelated("ui", [app("x", "app", 1, [win("ui - editor")])])).toEqual([]);
  });
});

describe("desktopLabels", () => {
  it("names the shown desktop and letters the others by id, whatever the window order", () => {
    const labels = desktopLabels([win("a", { desktop: "B", current_desktop: false }), win("b", { desktop: "A", current_desktop: true }), win("c", { desktop: "C", current_desktop: false }), win("d")]);
    expect([...labels.entries()]).toEqual([
      ["A", "This desktop"],
      ["B", "Other desktop A"],
      ["C", "Other desktop B"],
    ]);
    const swapped = desktopLabels([win("c", { desktop: "C", current_desktop: false }), win("a", { desktop: "B", current_desktop: false }), win("b", { desktop: "A", current_desktop: true })]);
    expect(swapped.get("B")).toBe("Other desktop A");
    expect(swapped.get("C")).toBe("Other desktop B");
  });
});

describe("windows and state", () => {
  it("lists the focused window first, then by app memory", () => {
    const small = app("small", "app", 1, [win("focused", { focused: true })]);
    const big = app("big", "app", 100, [win("big window")]);
    expect(allWindows([big, small]).map((w) => w.title)).toEqual(["focused", "big window"]);
  });

  it("reports not responding before focus, and background when there are no windows", () => {
    expect(stateOf(app("a", "app", 1, [win("x", { focused: true })], { hung: true }))).toBe("not_responding");
    expect(stateOf(app("a", "app", 1, [win("x", { focused: true })]))).toBe("focused");
    expect(stateOf(app("a", "app", 1, []))).toBe("background");
  });
});
