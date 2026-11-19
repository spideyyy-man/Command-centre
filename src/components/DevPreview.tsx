// A project's preview that grows out of its gallery card on hover and locks into a workspace on click.
// The preview slot (and the sandboxed iframe in it) is one DOM node for the expander's whole life, so growing,
// locking, unlocking and hiding never reload the page. Only `max_live` expanders stay mounted.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { attempt, call, navigate, toast, useStore } from "../lib/store";
import { ago, bytes, duration, pct, plural, startedMs } from "../lib/format";
import type { LaunchInfo, ProbeResult, Project, Role, StoredBreakdown, Thumbnail } from "../lib/types";
import { breakdownNotes } from "../lib/storage";
import { Badge, Button, Tabs } from "./ui";

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type ProjectAction = { kind: "stop" | "force" | "restart"; project: Project; launcher?: [number, string] };

export const roleLabel: Record<Role, string> = {
  frontend: "Frontend",
  backend: "Backend",
  database: "Database",
  tooling: "Script",
  runtime: "Runtime",
};

// Thumbnails are shared between a card and its expander, and kept for the session.
const shots = new Map<string, Thumbnail>();
const shotListeners = new Set<() => void>();

export function useThumbnail(url: string | null, wanted: boolean) {
  const enabled = useStore((s) => s.settings?.preview.thumbnails ?? true);
  const preview = useStore((s) => s.preview);
  const [shot, setShot] = useState<Thumbnail | null>(() => (url ? (shots.get(url) ?? null) : null));
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const [error, setError] = useState("");
  useEffect(() => {
    const f = () => setShot(url ? (shots.get(url) ?? null) : null);
    shotListeners.add(f);
    f();
    return () => {
      shotListeners.delete(f);
    };
  }, [url]);
  const capture = useCallback(
    async (force: boolean) => {
      if (!url) return;
      setState("loading");
      const r = await attempt<Thumbnail>("thumbnail", { url, force });
      if (r.ok && r.value) {
        shots.set(url, r.value);
        shotListeners.forEach((l) => l());
        setState("idle");
      } else {
        setError(r.ok ? "No picture" : r.error);
        setState("error");
      }
    },
    [url],
  );
  useEffect(() => {
    if (wanted && enabled && !preview && url && !shots.has(url)) void capture(false);
  }, [wanted, enabled, preview, url, capture]);
  const note = !enabled ? "Thumbnails are off in Settings" : state === "loading" ? "Taking a picture of the page" : state === "error" ? error : preview ? "Pictures are taken by the desktop app" : "Waiting to be shown";
  return { shot, state, note, capture };
}

/** When the oldest of the project's processes started: how long it has been running. */
export function uptimeOf(project: Project): number | null {
  const starts = project.components.map((c) => startedMs(c.start)).filter((v): v is number => v != null);
  return starts.length ? Date.now() - Math.min(...starts) : null;
}

export async function openPath(cmd: "open_folder" | "open_terminal", path: string) {
  const r = await attempt(cmd, { path });
  if (!r.ok) toast(r.error, "alarm");
}

export async function openExternal(url: string) {
  const r = await attempt("open_url", { url });
  if (!r.ok) toast(r.error, "alarm");
}

/** Ports of a backend or database, with a manual reachability check and its time. */
export function ServiceStatus({ project, large }: { project: Project; large?: boolean }) {
  const [probes, setProbes] = useState<Map<number, ProbeResult>>(new Map());
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [checking, setChecking] = useState(false);
  const check = async () => {
    setChecking(true);
    const r = await call<ProbeResult[]>("check_servers", { targets: project.endpoints.map((e) => ({ port: e.port, http: true })) });
    setChecking(false);
    if (r) {
      setProbes(new Map(r.map((p) => [p.port, p])));
      setCheckedAt(Date.now() / 1000);
    }
  };
  const text = (p?: ProbeResult) =>
    !p ? "Listening" : p.state === "responding" ? `Answers HTTP (${p.ms} ms)` : p.state === "accepting" ? "Accepts connections" : p.state === "no_connection" ? "Not reachable" : "No HTTP reply";
  return (
    <div className={`flex h-full flex-col gap-3 ${large ? "p-6" : "p-3"}`}>
      <p className={large ? "t-title" : "t-heading"}>{large ? "Service status" : "Ports and health"}</p>
      <ul className="space-y-1.5">
        {project.endpoints.length === 0 && <li className="text-dim">No listening ports. Running as a script or background process.</li>}
        {project.endpoints.map((e) => {
          const p = probes.get(e.port);
          const bad = p && (p.state === "no_connection" || p.state === "no_http_response");
          return (
            <li key={e.port} className="flex items-center justify-between gap-2">
              <span className="truncate">
                {e.service} <span className="text-faint">port {e.port}</span>
                {e.exposed && <span className="text-warn"> open to the network</span>}
              </span>
              <span className={`t-small ${bad ? "text-alarm" : "text-dim"}`}>{text(p)}</span>
            </li>
          );
        })}
      </ul>
      {project.endpoints.length > 0 && (
        <div className="mt-auto flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => void check()} disabled={checking} title="Connects to each port on this PC once and sends one HTTP request">
            {checking ? "Checking" : "Check responses"}
          </Button>
          <span className="t-small text-faint">{checkedAt ? `Checked ${ago(checkedAt)}` : "Checked only when you ask"}</span>
        </div>
      )}
    </div>
  );
}

function Readout({ label, value, color, hint }: { label: string; value: ReactNode; color?: string; hint?: string }) {
  return (
    <div title={hint}>
      <div className="t-small text-faint">{label}</div>
      <div className="t-readout" style={{ color }}>
        {value}
      </div>
    </div>
  );
}

function ProcessList({ project }: { project: Project }) {
  return (
    <ul className="divide-y divide-line/60">
      {project.components.map((c) => (
        <li key={`${c.pid}:${c.start}`} className="py-1.5">
          <div className="flex items-center gap-2">
            <span className="w-16 shrink-0 t-small text-faint">{roleLabel[c.role]}</span>
            <span className="min-w-0 flex-1 truncate">{c.service}</span>
            <span className="t-small text-dim">{pct(c.cpu, 1)}</span>
            <span className="w-14 text-right">{bytes(c.ram)}</span>
          </div>
          <div className="pl-[72px] t-small text-faint">
            PID {c.pid}
            {c.ports.length > 0 && `, port ${c.ports.join(", ")}`}, up {duration(Date.now() - (startedMs(c.start) ?? Date.now()))}
            {!c.confident && ", identified by name only"}
            {c.orphan && ", its launcher has exited"}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Resources attributed to the project: its own processes, never per source file. */
function ResourcePanel({ project }: { project: Project }) {
  const up = uptimeOf(project);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <Readout label="CPU" value={pct(project.cpu, 1)} color="var(--color-cpu)" hint="Share of all cores used by this project's processes" />
        <Readout label="Memory" value={bytes(project.ram)} color="var(--color-ram)" hint="Private memory of this project's processes" />
        <Readout label="Processes" value={project.process_count} />
        <Readout label="Running for" value={duration(up)} />
      </div>
      <section>
        <h3 className="t-heading pb-1">Processes</h3>
        <ProcessList project={project} />
      </section>
      <section>
        <h3 className="t-heading pb-1">Ports</h3>
        {project.endpoints.length ? (
          <ul className="space-y-0.5">
            {project.endpoints.map((e) => (
              <li key={e.port} className="flex justify-between gap-2">
                <span className="t-path">{e.url}</span>
                <span className={`t-small ${e.exposed ? "text-warn" : "text-faint"}`}>{e.exposed ? "Open to the network" : "This PC only"}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-dim">Not listening on any port.</p>
        )}
      </section>
      <section>
        <h3 className="t-heading pb-1">Runtime</h3>
        <p className="text-dim">{project.frameworks.join(", ") || "Not recognised beyond its runtime"}</p>
      </section>
      <p className="t-small text-faint">Figures are for the project's processes, identified by working folder and command line. Server output isn't captured, so there is no activity log.</p>
    </div>
  );
}

function LaunchCommand({ project }: { project: Project }) {
  const [info, setInfo] = useState<LaunchInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const launcher = project.launchers[0];
  if (!launcher) return <p className="text-dim">No launching process was found, so the command can't be read.</p>;
  if (info)
    return (
      <div className="space-y-1">
        <p className="t-path break-all text-ink">{info.command}</p>
        <p className="t-small text-dim">
          In <span className="t-path">{info.folder}</span>. Read just now from the running process; values that look like secrets are hidden, and it isn't stored.
        </p>
      </div>
    );
  return (
    <div className="space-y-1">
      <Button
        size="sm"
        onClick={() =>
          void attempt<LaunchInfo>("project_command", { key: project.key, pid: launcher[0], start: launcher[1] }).then((r) => (r.ok ? setInfo(r.value) : setError(r.error)))
        }
      >
        Show launch command
      </Button>
      {error && <p className="text-alarm">{error}</p>}
    </div>
  );
}

type InspectorTab = "overview" | "runtime" | "processes" | "network" | "logs";

function Inspector({ project, storage, measuring, onMeasure, onAction }: { project: Project; storage?: StoredBreakdown; measuring: boolean; onMeasure: () => void; onAction: (a: ProjectAction) => void }) {
  const [tab, setTab] = useState<InspectorTab>("overview");
  const serverControl = useStore((s) => s.settings?.dev.allow_server_control ?? true);
  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-line px-3 py-2">
        <Tabs
          label="Inspect"
          value={tab}
          onChange={setTab}
          options={[
            ["overview", "Overview"],
            ["runtime", "Runtime"],
            ["processes", "Processes"],
            ["network", "Network"],
            ["logs", "Logs"],
          ]}
        />
      </div>
      <div className="scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {tab === "overview" && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Readout label="CPU" value={pct(project.cpu, 1)} color="var(--color-cpu)" />
              <Readout label="Memory" value={bytes(project.ram)} color="var(--color-ram)" />
              <Readout label="Running for" value={duration(uptimeOf(project))} />
              <Readout
                label="On disk"
                value={
                  storage ? (
                    <>
                      {bytes(storage.breakdown.bytes)}
                      <span className="t-small block font-normal text-faint">
                        measured {ago(storage.scanned_at)}
                        {storage.breakdown.cancelled || storage.breakdown.denied > 0 ? ", incomplete" : ""}
                      </span>
                      <button className="t-small cursor-pointer text-accent hover:underline disabled:cursor-default disabled:text-faint disabled:no-underline" disabled={measuring} onClick={onMeasure}>
                        {measuring ? "Measuring" : "Measure again"}
                      </button>
                    </>
                  ) : measuring ? (
                    <span className="t-heading text-dim">Measuring</span>
                  ) : (
                    <button className="t-heading cursor-pointer text-accent hover:underline" onClick={onMeasure}>
                      Measure
                    </button>
                  )
                }
                hint={storage ? breakdownNotes(storage.breakdown).join(". ") || `Measured ${ago(storage.scanned_at)}` : "Not measured yet"}
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" onClick={() => void openPath("open_folder", project.root)}>
                Folder
              </Button>
              <Button size="sm" onClick={() => void openPath("open_terminal", project.root)}>
                Terminal
              </Button>
              <Button size="sm" disabled={!serverControl} title={serverControl ? "Send Ctrl+C to its terminal" : "Turned off in Settings"} onClick={() => onAction({ kind: "stop", project })}>
                Stop
              </Button>
              <Button size="sm" disabled={!serverControl || !project.launchers.length} onClick={() => onAction({ kind: "restart", project, launcher: project.launchers[0] })}>
                Restart
              </Button>
              <Button size="sm" variant="danger" disabled={!serverControl} onClick={() => onAction({ kind: "force", project })}>
                Force stop
              </Button>
            </div>
            {project.duplicate_services.length > 0 && <p className="t-small text-warn">{project.duplicate_services.join(", ")} is running more than once for this project.</p>}
            {project.components.some((c) => c.orphan) && <p className="t-small text-warn">Part of it is still running after the process that started it exited.</p>}
            <ServiceStatus project={project} />
            <p className="t-path break-all text-faint">{project.root}</p>
          </>
        )}
        {tab === "runtime" && (
          <>
            <section>
              <h3 className="t-heading pb-1">Recognised</h3>
              <p>{project.frameworks.join(", ") || "Only the runtime itself"}</p>
              <p className="t-small text-dim">From the processes' programs and command lines and the project's manifest files.</p>
            </section>
            <section>
              <h3 className="t-heading pb-1">Launch command</h3>
              <LaunchCommand project={project} />
            </section>
          </>
        )}
        {tab === "processes" && (
          <>
            <ProcessList project={project} />
            <Button size="sm" variant="ghost" onClick={() => navigate("resources", project.key)}>
              Open in resource manager
            </Button>
          </>
        )}
        {tab === "network" && (
          <>
            <ServiceStatus project={project} />
            <p className="t-small text-dim">"This PC only" means it listens on a loopback address. "Open to the network" means other devices on your network may reach it.</p>
          </>
        )}
        {tab === "logs" && (
          <div className="space-y-2 text-dim">
            <p className="t-heading text-ink">Server output isn't captured</p>
            <p>Command Center reads processes, ports and files' names, not what a server prints. Its output stays in the terminal that runs it.</p>
            <Button size="sm" onClick={() => void openPath("open_terminal", project.root)}>
              Open a terminal in the project
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

const LOAD_TIMEOUT_MS = 12_000;

/** One embedded page: sandboxed, loopback-only (the window's CSP allows nothing else), and given no app commands. */
function Frame({ url, reloadKey }: { url: string; reloadKey: number }) {
  const fallback = useStore((s) => s.settings?.preview.external_fallback ?? true);
  const [state, setState] = useState<"loading" | "loaded" | "slow">("loading");
  useEffect(() => {
    setState("loading");
    const t = setTimeout(() => setState((s) => (s === "loading" ? "slow" : s)), LOAD_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [url, reloadKey]);
  return (
    <>
      <iframe
        key={reloadKey}
        src={url}
        title={`Preview of ${url}`}
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
        referrerPolicy="no-referrer"
        onLoad={() => setState("loaded")}
        className={`absolute inset-0 h-full w-full border-0 bg-white transition-opacity duration-300 ${state === "loaded" ? "opacity-100" : "opacity-0"}`}
      />
      {state === "loading" && <span className="absolute right-3 bottom-3 rounded-[var(--radius-ctl)] bg-deep/85 px-2 py-1 t-small text-dim">Loading the live page</span>}
      {state === "slow" && (
        <div className="absolute inset-x-0 bottom-0 flex flex-wrap items-center justify-between gap-3 bg-deep/92 px-4 py-3">
          <span className="text-dim">The page hasn't loaded. The server may be busy or stopped, or it refuses to be shown inside other apps.</span>
          {fallback && (
            <Button size="sm" variant="primary" onClick={() => void openExternal(url)}>
              Open in browser
            </Button>
          )}
        </div>
      )}
    </>
  );
}

const VIEWPORTS = { desktop: null, tablet: 820, phone: 390 } as const;
type Viewport = keyof typeof VIEWPORTS;

export function Expander({
  project,
  from,
  open,
  locked,
  container,
  storage,
  measuring,
  onMeasure,
  onLock,
  onLeave,
  onStay,
  onClose,
  onAction,
}: {
  project: Project;
  from: Rect;
  open: boolean;
  locked: boolean;
  container: { width: number; height: number };
  storage?: StoredBreakdown;
  measuring: boolean;
  onMeasure: () => void;
  onLock: () => void;
  onLeave: () => void;
  onStay: () => void;
  onClose: () => void;
  onAction: (a: ProjectAction) => void;
}) {
  const reduced = useStore((s) => s.reducedMotion);
  const embedded = useStore((s) => s.settings?.preview.embedded ?? true);
  const page = project.endpoints.find((e) => e.previewable) ?? null;
  const { shot } = useThumbnail(page?.url ?? null, false);
  const box = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<Rect>(from);
  const [animate, setAnimate] = useState(false);
  const [hidden, setHidden] = useState(!open);
  const [live, setLive] = useState(false);
  const [reload, setReload] = useState(0);
  const [viewport, setViewport] = useState<Viewport>("desktop");
  const [zoom, setZoom] = useState(1);

  const target: Rect = locked ? { left: 0, top: 0, width: container.width, height: container.height } : { left: 12, top: 12, width: container.width - 24, height: container.height - 24 };

  // Grow from the card: place on the card without a transition, then move to the target with one.
  useLayoutEffect(() => {
    if (open) {
      setHidden(false);
      if (reduced) {
        setAnimate(false);
        setRect(target);
        return;
      }
      setAnimate(false);
      setRect(from);
      const id = requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          setAnimate(true);
          setRect(target);
        }),
      );
      return () => cancelAnimationFrame(id);
    }
    if (reduced) {
      setHidden(true);
      return;
    }
    setAnimate(true);
    setRect(from);
  }, [open]);

  // Lock, unlock and window resizes move to the new target smoothly.
  useEffect(() => {
    if (open) setRect(target);
  }, [locked, container.width, container.height]);

  const settled = () => {
    if (open) setLive(true);
    else setHidden(true);
  };
  useEffect(() => {
    if (open && reduced) setLive(true);
  }, [open, reduced]);

  // A click inside the embedded page moves focus into the iframe: treat that as choosing to keep it open.
  useEffect(() => {
    if (!open || locked) return;
    const onBlur = () => {
      const el = document.activeElement;
      if (el instanceof HTMLIFrameElement && box.current?.contains(el)) onLock();
    };
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [open, locked, onLock]);

  const toggleFull = async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await box.current?.requestFullscreen?.().catch(() => undefined);
  };

  const width = VIEWPORTS[viewport];
  const status = project.status === "running" ? { text: "Running", tone: "ok" as const } : { text: "Partly identified", tone: "warn" as const };

  return (
    <div
      ref={box}
      role="dialog"
      aria-label={`${project.name} preview`}
      aria-modal={locked}
      onPointerEnter={onStay}
      onPointerLeave={(e) => {
        if (locked || !open) return;
        // Moving into the embedded page doesn't count as leaving.
        const r = box.current?.getBoundingClientRect();
        if (r && e.clientX > r.left && e.clientX < r.right && e.clientY > r.top && e.clientY < r.bottom) return;
        onLeave();
      }}
      onTransitionEnd={(e) => e.target === box.current && e.propertyName === "width" && settled()}
      className="expander absolute z-30 flex flex-col overflow-hidden rounded-[var(--radius-panel)] border border-line-strong bg-deep"
      style={{
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        display: hidden ? "none" : undefined,
        transition: animate ? "left var(--dur-slow) var(--ease-out), top var(--dur-slow) var(--ease-out), width var(--dur-slow) var(--ease-out), height var(--dur-slow) var(--ease-out), border-radius var(--dur-slow) var(--ease-out)" : "none",
        borderRadius: locked ? 0 : undefined,
        boxShadow: "0 30px 80px -20px rgb(0 0 0 / 0.8)",
      }}
    >
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-panel px-3 py-2" onClick={() => !locked && onLock()}>
        {locked && (
          <Button size="sm" variant="ghost" onClick={onClose} title="Back to the gallery (Esc)">
            ← Gallery
          </Button>
        )}
        <span className="t-heading truncate">{project.name}</span>
        <Badge tone={status.tone}>{status.text}</Badge>
        {page && <span className="t-path truncate text-dim">{page.url}</span>}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {locked ? (
            <>
              {page && (
                <>
                  <Tabs
                    label="Viewport"
                    value={viewport}
                    onChange={setViewport}
                    options={[
                      ["desktop", "Desktop"],
                      ["tablet", "Tablet"],
                      ["phone", "Phone"],
                    ]}
                  />
                  <select value={zoom} onChange={(e) => setZoom(Number(e.target.value))} aria-label="Zoom" className="h-6 rounded-[var(--radius-ctl)] bg-raised px-1.5 t-small">
                    {[0.5, 0.75, 1].map((z) => (
                      <option key={z} value={z}>
                        {z * 100}%
                      </option>
                    ))}
                  </select>
                  <Button size="sm" onClick={() => setReload((r) => r + 1)} disabled={!live}>
                    Refresh
                  </Button>
                  <Button size="sm" onClick={() => void toggleFull()}>
                    Full screen
                  </Button>
                  <Button size="sm" onClick={() => void openExternal(page.url)}>
                    Open in browser
                  </Button>
                </>
              )}
            </>
          ) : (
            <span className="t-small text-faint">Click to keep it open</span>
          )}
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1 overflow-hidden bg-ground">
          {page ? (
            <div className="absolute inset-0 flex justify-center overflow-auto">
              <div
                className="relative shrink-0 origin-top"
                style={{
                  width: width ? width : `${100 / zoom}%`,
                  height: `${100 / zoom}%`,
                  transform: zoom !== 1 ? `scale(${zoom})` : undefined,
                  boxShadow: width ? "0 0 0 1px var(--color-line-strong)" : undefined,
                }}
              >
                {shot && <img src={shot.data} alt="" className="absolute inset-0 h-full w-full object-cover object-top" />}
                {!shot && !live && <div className="absolute inset-0 grid place-items-center text-dim">Loading the preview</div>}
                {live && embedded && <Frame url={page.url} reloadKey={reload} />}
                {live && !embedded && (
                  <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-3 bg-deep/90 px-4 py-3">
                    <span className="text-dim">Embedded previews are off in Settings{shot ? `; this picture was taken ${ago(shot.taken_at)}` : ""}.</span>
                    <Button size="sm" variant="primary" onClick={() => void openExternal(page.url)}>
                      Open in browser
                    </Button>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <ServiceStatus project={project} large />
          )}
        </div>
        <aside className={`scroll-thin shrink-0 overflow-y-auto border-l border-line bg-panel ${locked ? "w-[360px] max-[1000px]:w-[300px]" : "w-[320px] p-4 max-[900px]:hidden"}`}>
          {locked ? <Inspector project={project} storage={storage} measuring={measuring} onMeasure={onMeasure} onAction={onAction} /> : <ResourcePanel project={project} />}
        </aside>
      </div>
      {locked && <span className="sr-only">{plural(project.process_count, "process", "processes")}. Press Escape to return to the gallery.</span>}
    </div>
  );
}
