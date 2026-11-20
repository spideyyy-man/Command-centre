// Pure helpers for the Resource Manager: window lists, desktop labels and evidence for project associations.
import type { App, Instance, WindowInfo } from "./types";

export interface PlacedWindow extends WindowInfo {
  app: App;
  /** The running copy of the app that owns the window; its memory and CPU are what the window costs. */
  instance: Instance;
}

/** Every window of every app, focused first, then by app memory. */
export function allWindows(apps: App[]): PlacedWindow[] {
  return apps
    .flatMap((app) => app.instances.flatMap((instance) => instance.windows.map((w) => ({ ...w, app, instance }))))
    .sort((a, b) => Number(b.focused) - Number(a.focused) || b.app.ram - a.app.ram || a.title.localeCompare(b.title));
}

/**
 * Labels for virtual desktops. Windows shares only an id per desktop and whether it is the one shown, not
 * names or order, so other desktops get letters in the order their windows were found.
 */
export function desktopLabels(windows: WindowInfo[]): Map<string, string> {
  const out = new Map<string, string>();
  const current = windows.find((w) => w.current_desktop && w.desktop)?.desktop;
  if (current) out.set(current, "This desktop");
  // Lettered by id, not by window order, which changes whenever focus or memory ranking does.
  const others = [...new Set(windows.flatMap((w) => (w.desktop && !out.has(w.desktop) ? [w.desktop] : [])))].sort();
  others.forEach((id, n) => out.set(id, `Other desktop ${String.fromCharCode(65 + (n % 26))}`));
  return out;
}

export interface Related {
  app: App;
  /** Window titles that name the project folder: the evidence. */
  titles: string[];
}

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/i).filter(Boolean);

/**
 * Apps outside a project whose window titles name the project's folder as a whole word sequence, for example
 * "App.tsx - site - Visual Studio Code" for a folder named "site". This is only a likely association: titles
 * can mention a folder for other reasons. Folder names shorter than 3 characters are too ambiguous to match.
 */
export function likelyRelated(folder: string, apps: App[]): Related[] {
  const needle = words(folder);
  if (!needle.length || needle.join("").length < 3) return [];
  const out: Related[] = [];
  for (const app of apps) {
    if (app.kind === "project") continue;
    const titles: string[] = [];
    for (const i of app.instances)
      for (const w of i.windows) {
        const hay = words(w.title);
        const hit = hay.some((_, k) => needle.every((t, j) => hay[k + j] === t));
        if (hit) titles.push(w.title);
      }
    if (titles.length) out.push({ app, titles });
  }
  return out;
}

export function windowCount(app: App): number {
  return app.instances.reduce((t, i) => t + i.windows.length, 0);
}

export type AppState = "not_responding" | "focused" | "windows" | "background";

export function stateOf(app: App): AppState {
  if (app.hung) return "not_responding";
  if (app.instances.some((i) => i.windows.some((w) => w.focused))) return "focused";
  return windowCount(app) ? "windows" : "background";
}
