import { useSyncExternalStore } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import type { DevSnapshot, Insight, Point, ProcessRow, SocketTable, Thermal, UiFrame, Volume } from "./types";

export const channelKeys = ["cpu", "ram", "gpu", "disk", "net"] as const;
export type ChannelKey = (typeof channelKeys)[number];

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
  windowSeconds: number;
  intervalMs: number;
  preview: boolean;
  error: string | null;
  warnings: string[];
}

function loadInterval(): number {
  try {
    return Number(localStorage.getItem("intervalMs")) || 1000;
  } catch {
    return 1000;
  }
}

let state: State = {
  frame: null,
  sockets: null,
  volumes: null,
  thermal: null,
  processes: null,
  dev: null,
  insights: null,
  windowSeconds: 300,
  intervalMs: loadInterval(),
  preview: false,
  error: null,
  warnings: [],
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

const paths = new Map<string, string>();

export function pathOf(pid: number, start: string): string | undefined {
  return paths.get(`${pid}:${start}`);
}

export function ingest(frame: UiFrame) {
  appendPoint(frame.point);
  for (const [pid, start, path] of frame.new_paths) paths.set(`${pid}:${start}`, path);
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
    warnings: s.warnings.length ? [...state.warnings, ...s.warnings].slice(-20) : state.warnings,
  };
  // A hidden window has nothing to paint; the series above keep it current for when it returns.
  if (document.hidden) return;
  notify();
  tickListeners.forEach((l) => l());
}

export function setWindowSeconds(windowSeconds: number) {
  setState({ windowSeconds });
  tickListeners.forEach((l) => l());
}

export function setIntervalMs(intervalMs: number) {
  try {
    localStorage.setItem("intervalMs", String(intervalMs));
  } catch {
    // Only a convenience: the app still works without remembering this.
  }
  setState({ intervalMs });
  if (!state.preview) void call("set_interval", { intervalMs });
}

let processViewers = 0;
let devViewers = 0;

function sendViews() {
  if (!state.preview) void call("set_views", { processes: processViewers > 0, dev: devViewers > 0 });
}

/** The full process list is only streamed while something on screen needs it. */
export function watchProcesses(): () => void {
  processViewers += 1;
  sendViews();
  return () => {
    processViewers -= 1;
    sendViews();
  };
}

export function watchDev(): () => void {
  devViewers += 1;
  sendViews();
  return () => {
    devViewers -= 1;
    sendViews();
  };
}

export async function call<T>(command: string, args?: Record<string, unknown>): Promise<T | undefined> {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    setState({ error: `${command} failed: ${String(e)}` });
    return undefined;
  }
}

export async function connect() {
  if (!("__TAURI_INTERNALS__" in window)) {
    if (import.meta.env.DEV) {
      const { startMock } = await import("../dev/mock");
      setState({ preview: true });
      startMock(ingest);
    } else {
      setState({ error: "Command Center must run as the desktop app to read system data." });
    }
    return;
  }
  const past = await call<Point[]>("history");
  past?.forEach(appendPoint);
  const channel = new Channel<UiFrame>();
  channel.onmessage = ingest;
  await call("start_stream", { onFrame: channel, intervalMs: state.intervalMs });
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    notify();
    tickListeners.forEach((l) => l());
  }
});
