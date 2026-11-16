import { useSyncExternalStore } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import type { App, DevSnapshot, Insight, Point, ProcessRow, Project, Settings, SocketTable, Thermal, UiFrame, Volume } from "./types";

export const channelKeys = ["cpu", "ram", "gpu", "disk", "net"] as const;
export type ChannelKey = (typeof channelKeys)[number];

export const pages = ["home", "overview", "resources", "dev", "storage", "insights", "settings"] as const;
export type Page = (typeof pages)[number];

/** Where to go, and optionally what to select there: an app key, project key or folder path. */
export interface Route {
  page: Page;
  focus?: string;
}

export interface Toast {
  id: number;
  tone: "ok" | "warn" | "alarm";
  text: string;
}

const CAPACITY = 3600;

export interface State {
  frame: UiFrame | null;
  // Slow collectors report occasionally, so the latest value is held between reports.
  sockets: SocketTable | null;
  volumes: Volume[] | null;
  thermal: Thermal | null;
  processes: ProcessRow[] | null;
  dev: DevSnapshot | null;
  insights: Insight[] | null;
  apps: App[] | null;
  projects: Project[] | null;
  settings: Settings | null;
  route: Route;
  windowSeconds: number;
  intervalMs: number;
  preview: boolean;
  reducedMotion: boolean;
  error: string | null;
  warnings: string[];
  toasts: Toast[];
}

const systemReduced = () => {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
};

let state: State = {
  frame: null,
  sockets: null,
  volumes: null,
  thermal: null,
  processes: null,
  dev: null,
  insights: null,
  apps: null,
  projects: null,
  settings: null,
  route: { page: "home" },
  windowSeconds: 300,
  intervalMs: 1000,
  preview: false,
  reducedMotion: systemReduced(),
  error: null,
  warnings: [],
  toasts: [],
};

/** Series live outside React state: charts read them directly on each tick. */
export const series: Record<"t" | ChannelKey, (number | null)[]> = {
  t: [],
  cpu: [],
  ram: [],
  gpu: [],
  disk: [],
  net: [],
};

const stateListeners = new Set<() => void>();
const tickListeners = new Set<() => void>();

function notify() {
  stateListeners.forEach((l) => l());
}

function setState(patch: Partial<State>) {
  state = { ...state, ...patch };
  notify();
}

export function getState(): State {
  return state;
}

function subscribe(listener: () => void) {
  stateListeners.add(listener);
  return () => stateListeners.delete(listener);
}

/** Subscribes a component to one slice. The selector must return a stable value when nothing changed. */
export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state));
}

export function onTick(listener: () => void) {
  tickListeners.add(listener);
  return () => {
    tickListeners.delete(listener);
  };
}

export function getWindowSeconds() {
  return state.windowSeconds;
}

export function getIntervalMs() {
  return state.intervalMs;
}

function appendPoint(p: Point) {
  series.t.push(p.t / 1000);
  for (const k of channelKeys) series[k].push(p[k]);
  if (series.t.length > CAPACITY) {
    series.t.shift();
    for (const k of channelKeys) series[k].shift();
  }
}

const TREND = 60;
const trends = new Map<string, number[]>();

/** The last minute of an application's CPU readings, oldest first. Kept outside React state. */
export function appTrend(key: string): number[] {
  return trends.get(key) ?? [];
}

function recordTrends(apps: App[]) {
  for (const a of apps) {
    if (a.cpu == null) continue;
    const t = trends.get(a.key) ?? [];
    t.push(a.cpu);
    if (t.length > TREND) t.shift();
    trends.set(a.key, t);
  }
  if (trends.size > apps.length * 2) {
    const live = new Set(apps.map((a) => a.key));
    for (const k of trends.keys()) if (!live.has(k)) trends.delete(k);
  }
}

const paths = new Map<string, string>();

export function pathOf(pid: number, start: string): string | undefined {
  return paths.get(`${pid}:${start}`);
}

export function ingest(frame: UiFrame) {
  appendPoint(frame.point);
  for (const [pid, start, path] of frame.new_paths) paths.set(`${pid}:${start}`, path);
  if (frame.apps) recordTrends(frame.apps);
  // Processes come and go for as long as the app is open, so exited ones must be forgotten.
  if (frame.processes && paths.size > frame.processes.length * 2) {
    const live = new Set(frame.processes.map((p) => `${p.pid}:${p.start}`));
    for (const key of paths.keys()) if (!live.has(key)) paths.delete(key);
  }
  const s = frame.system;
  state = {
    ...state,
    frame,
    sockets: s.sockets ?? state.sockets,
    volumes: s.volumes ?? state.volumes,
    thermal: s.thermal ?? state.thermal,
    processes: frame.processes ?? state.processes,
    dev: frame.dev ?? state.dev,
    insights: frame.insights ?? state.insights,
    apps: frame.apps ?? state.apps,
    projects: frame.projects ?? state.projects,
    warnings: s.warnings.length ? [...state.warnings, ...s.warnings].slice(-20) : state.warnings,
  };
  // A hidden window has nothing to paint; the series above keep it current for when it returns.
  if (document.hidden) return;
  notify();
  tickListeners.forEach((l) => l());
}

export function navigate(page: Page, focus?: string) {
  setState({ route: { page, focus } });
}

export function setWindowSeconds(windowSeconds: number) {
  setState({ windowSeconds });
  tickListeners.forEach((l) => l());
}

let toastId = 0;

/** A short message about the result of something the user did. */
export function toast(text: string, tone: Toast["tone"] = "ok") {
  toastId += 1;
  const id = toastId;
  setState({ toasts: [...state.toasts, { id, tone, text }].slice(-4) });
  setTimeout(() => setState({ toasts: state.toasts.filter((t) => t.id !== id) }), tone === "ok" ? 5000 : 9000);
}

export function dismissToast(id: number) {
  setState({ toasts: state.toasts.filter((t) => t.id !== id) });
}

let processViewers = 0;
let devViewers = 0;
let appViewers = 0;

function sendViews() {
  if (!state.preview) {
    void call("set_views", { processes: processViewers > 0, dev: devViewers > 0, apps: appViewers > 0, hidden: document.hidden });
  }
}

function viewer(kind: "processes" | "dev" | "apps"): () => void {
  const bump = (d: number) => {
    if (kind === "processes") processViewers += d;
    else if (kind === "dev") devViewers += d;
    else appViewers += d;
  };
  bump(1);
  sendViews();
  return () => {
    bump(-1);
    sendViews();
  };
}

/** The full process list is only streamed while something on screen needs it. */
export const watchProcesses = () => viewer("processes");
export const watchDev = () => viewer("dev");
export const watchApps = () => viewer("apps");

type Mock = (command: string, args?: Record<string, unknown>) => unknown;
let mockCall: Mock | null = null;

export async function call<T>(command: string, args?: Record<string, unknown>): Promise<T | undefined> {
  if (mockCall) return mockCall(command, args) as T | undefined;
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    setState({ error: `${command} failed: ${String(e)}` });
    return undefined;
  }
}

/** Like `call`, but returns the backend's refusal as text instead of showing a page-wide error. */
export async function attempt<T>(command: string, args?: Record<string, unknown>): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  if (mockCall) return { ok: true, value: mockCall(command, args) as T };
  try {
    return { ok: true, value: await invoke<T>(command, args) };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export function clearError() {
  setState({ error: null });
}

function resolveMotion(s: Settings | null): boolean {
  const m = s?.appearance.motion ?? "system";
  return m === "system" ? systemReduced() : m !== "full";
}

/** Applies appearance settings to the document. */
function applySettings(s: Settings) {
  const root = document.documentElement;
  root.dataset.theme = s.appearance.theme;
  root.dataset.accent = s.appearance.accent;
  const reduced = resolveMotion(s);
  root.dataset.motion = reduced ? "reduced" : "full";
  setState({ settings: s, intervalMs: s.interval_ms, reducedMotion: reduced });
}

/** Saves settings through the backend, which validates them, and applies what it saved. */
export async function saveSettings(next: Settings): Promise<Settings | undefined> {
  const saved = await call<Settings>("set_settings", { settings: next });
  if (saved) applySettings(saved);
  return saved;
}

export function setPreviewSettings(next: Settings) {
  applySettings(next);
}

export async function connect() {
  if (!("__TAURI_INTERNALS__" in window)) {
    if (import.meta.env.DEV) {
      const mock = await import("../dev/mock");
      mockCall = mock.mockCall;
      setState({ preview: true });
      applySettings(mock.mockSettings());
      mock.startMock(ingest);
    } else {
      setState({ error: "Command Center must run as the desktop app to read system data." });
    }
    return;
  }
  const settings = await call<Settings>("get_settings");
  if (settings) {
    applySettings(settings);
    if (settings.general.start_page !== "home" && state.route.page === "home") navigate(settings.general.start_page);
  }
  const past = await call<Point[]>("history");
  past?.forEach(appendPoint);
  const channel = new Channel<UiFrame>();
  channel.onmessage = ingest;
  await call("start_stream", { onFrame: channel });
}

document.addEventListener("visibilitychange", () => {
  sendViews();
  if (!document.hidden) {
    notify();
    tickListeners.forEach((l) => l());
  }
});

try {
  window.matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", () => {
    if (state.settings) applySettings(state.settings);
  });
} catch {
  // Older engines without media query events keep the value read at start.
}
