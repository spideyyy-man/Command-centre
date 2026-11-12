import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { attempt, call, navigate, toast, useStore, watchApps, watchDev } from "../lib/store";
import { ago, bytes, folderName, pct, plural } from "../lib/format";
import type { ActionResult, LaunchInfo, ProbeResult, Project, Role, SeenProject, StoredBreakdown, Thumbnail } from "../lib/types";
import { Badge, Button, ConfirmDialog, Empty, PageHeader, Panel, Tabs } from "../components/ui";
import { PreviewViewer, type Target } from "../components/PreviewViewer";
import Ports from "../views/Ports";

const roleLabel: Record<Role, string> = {
  frontend: "Frontend",
  backend: "Backend",
  database: "Database",
  tooling: "Script",
  runtime: "Runtime",
};

function useStorage() {
  const [stored, setStored] = useState<Map<string, StoredBreakdown>>(new Map());
  const [measuring, setMeasuring] = useState(false);
  const load = useCallback(async () => {
    const list = await call<StoredBreakdown[]>("project_storage");
    if (list) setStored(new Map(list.map((s) => [s.key, s])));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!measuring) return;
    const t = setInterval(async () => {
      const busy = await call<boolean>("measuring");
      if (!busy) {
        setMeasuring(false);
        void load();
      }
    }, 1500);
    return () => clearInterval(t);
  }, [measuring, load]);
  const measure = async (root: string) => {
    const r = await attempt<boolean>("measure_project", { root });
    if (!r.ok) toast(r.error, "alarm");
    else if (!r.value) toast("Another project is being measured. Try again when it finishes.", "warn");
    else setMeasuring(true);
  };
  return { stored, measuring, measure };
}

function ThumbnailView({ url, onOpen }: { url: string; onOpen: () => void }) {
  const enabled = useStore((s) => s.settings?.preview.thumbnails ?? true);
  const preview = useStore((s) => s.preview);
  const ref = useRef<HTMLButtonElement>(null);
  const [shot, setShot] = useState<Thumbnail | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Captured only when the card is on screen.
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setVisible(true));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const capture = useCallback(
    async (force: boolean) => {
      setState("loading");
      const r = await attempt<Thumbnail>("thumbnail", { url, force });
      if (r.ok && r.value) {
        setShot(r.value);
        setState("idle");
      } else {
        setError(r.ok ? "No picture" : r.error);
        setState("error");
      }
    },
    [url],
  );

  useEffect(() => {
    if (visible && enabled && !preview) void capture(false);
  }, [visible, enabled, preview, capture]);

  return (
    <div className="relative">
      <button ref={ref} onClick={onOpen} className="group block aspect-[16/10] w-full cursor-pointer overflow-hidden rounded-[var(--radius-ctl)] border border-line bg-deep" title="Open the live preview">
        {shot ? (
          <img src={shot.data} alt={`Picture of ${url}`} className="h-full w-full object-cover object-top opacity-90 group-hover:opacity-100" />
        ) : (
          <span className="grid h-full place-items-center px-4 text-center t-small text-dim">
            {!enabled ? "Thumbnails are off in Settings" : state === "loading" ? "Taking a picture of the page" : state === "error" ? error : preview ? "Pictures are taken by the desktop app" : "Waiting"}
          </span>
        )}
      </button>
      {shot && (
        <span className="absolute right-1.5 bottom-1.5 flex items-center gap-1.5 rounded-[var(--radius-ctl)] bg-deep/85 px-1.5 t-small text-dim">
          {ago(shot.taken_at)}
          <button className="cursor-pointer hover:text-ink" onClick={() => void capture(true)} disabled={state === "loading"}>
            {state === "loading" ? "Updating" : "Update"}
          </button>
        </span>
      )}
    </div>
  );
}

function ServiceStatus({ project }: { project: Project }) {
  const [probes, setProbes] = useState<Map<number, ProbeResult>>(new Map());
  const [checking, setChecking] = useState(false);
  const check = async () => {
    setChecking(true);
    const targets = project.endpoints.map((e) => ({ port: e.port, http: true }));
    const r = await call<ProbeResult[]>("check_servers", { targets });
    setChecking(false);
    if (r) setProbes(new Map(r.map((p) => [p.port, p])));
  };
  const text = (p?: ProbeResult) =>
    !p ? "Listening" : p.state === "responding" ? `Answers HTTP (${p.ms} ms)` : p.state === "accepting" ? "Accepts connections" : p.state === "no_connection" ? "Not reachable" : "No HTTP reply";
  return (
    <div className="flex aspect-[16/10] flex-col justify-between rounded-[var(--radius-ctl)] border border-line bg-deep p-3">
      <ul className="space-y-1">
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
        <Button size="sm" variant="outline" onClick={check} disabled={checking} className="self-start" title="Connects to each port on this PC once and sends one HTTP request">
          {checking ? "Checking" : "Check responses"}
        </Button>
      )}
    </div>
  );
}

type Pending = { kind: "stop" | "force" | "restart"; project: Project; launcher?: [number, string]; info?: LaunchInfo } | null;

function ProjectCard({ project, storage, measuring, onMeasure, onPreview, onAction, focused }: {
  project: Project;
  storage?: StoredBreakdown;
  measuring: boolean;
  onMeasure: () => void;
  onPreview: (url: string) => void;
  onAction: (p: Pending) => void;
  focused: boolean;
}) {
  const [details, setDetails] = useState(false);
  const page = project.endpoints.find((e) => e.previewable);
  const serverControl = useStore((s) => s.settings?.dev.allow_server_control ?? true);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "nearest" });
  }, [focused]);
  const open = async (cmd: "open_folder" | "open_terminal") => {
    const r = await attempt(cmd, { path: project.root });
    if (!r.ok) toast(r.error, "alarm");
  };
  return (
    <article ref={ref} className={`flex flex-col gap-3 rounded-[var(--radius-panel)] border bg-panel p-3.5 ${focused ? "border-accent" : "border-line"}`}>
      {page ? <ThumbnailView url={page.url} onOpen={() => onPreview(page.url)} /> : <ServiceStatus project={project} />}
      <div>
        <div className="flex items-center gap-2">
          <h3 className="t-heading truncate">{project.name}</h3>
          {project.status === "running" ? <Badge tone="ok">Running</Badge> : <Badge tone="warn" title="Some of its processes could only be identified by name">Partly identified</Badge>}
        </div>
        <p className="t-small truncate pt-0.5 text-dim">{project.frameworks.join(", ") || "Runtime"}</p>
      </div>
      <dl className="grid grid-cols-4 gap-2 t-small">
        <div>
          <dt className="text-faint">Memory</dt>
          <dd>{bytes(project.ram)}</dd>
        </div>
        <div>
          <dt className="text-faint">CPU</dt>
          <dd>{pct(project.cpu, 1)}</dd>
        </div>
        <div>
          <dt className="text-faint">Processes</dt>
          <dd>{project.process_count}</dd>
        </div>
        <div>
          <dt className="text-faint">On disk</dt>
          <dd title={storage ? `Measured ${ago(storage.scanned_at)}` : "Not measured yet"}>
            {storage ? bytes(storage.breakdown.bytes) : measuring ? "Measuring" : (
              <button className="cursor-pointer text-accent hover:underline" onClick={onMeasure}>
                Measure
              </button>
            )}
          </dd>
        </div>
      </dl>
      {project.duplicate_services.length > 0 && <p className="t-small text-warn">{project.duplicate_services.join(", ")} is running more than once for this project.</p>}
      {project.components.some((c) => c.orphan) && <p className="t-small text-warn">Part of it is still running after the process that started it exited.</p>}
      <p className="t-path truncate text-faint" title={project.root}>
        {project.root}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {page && (
          <Button size="sm" variant="primary" onClick={() => onPreview(page.url)}>
            Preview
          </Button>
        )}
        <Button size="sm" onClick={() => void open("open_folder")}>
          Folder
        </Button>
        <Button size="sm" onClick={() => void open("open_terminal")}>
          Terminal
        </Button>
        <Button size="sm" disabled={!serverControl} onClick={() => onAction({ kind: "stop", project })} title={serverControl ? "Send Ctrl+C to its terminal" : "Turned off in Settings"}>
          Stop
        </Button>
        <Button size="sm" disabled={!serverControl || !project.launchers.length} onClick={() => onAction({ kind: "restart", project, launcher: project.launchers[0] })}>
          Restart
        </Button>
        <Button size="sm" variant="ghost" aria-expanded={details} onClick={() => setDetails(!details)}>
          {details ? "Hide details" : "Details"}
        </Button>
      </div>
      {details && (
        <div className="space-y-2 border-t border-line pt-2 t-small">
          <ul className="space-y-1">
            {project.components.map((c) => (
              <li key={c.pid} className="grid grid-cols-[72px_1fr_auto] gap-2">
                <span className="text-faint">{roleLabel[c.role]}</span>
                <span className="truncate">
                  {c.service} <span className="text-faint">PID {c.pid}</span>
                  {c.ports.length > 0 && <span className="text-faint">, ports {c.ports.join(", ")}</span>}
                </span>
                <span className="text-dim">{bytes(c.ram)}</span>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => navigate("resources", project.key)}>
              Processes
            </Button>
            <Button size="sm" variant="ghost" onClick={() => navigate("storage", project.root)}>
              Storage
            </Button>
            <Button size="sm" variant="ghost" className="text-alarm" disabled={!serverControl} onClick={() => onAction({ kind: "force", project })}>
              Force stop
            </Button>
          </div>
        </div>
      )}
    </article>
  );
}

function Stopped({ running }: { running: Set<string> }) {
  const [seen, setSeen] = useState<SeenProject[]>([]);
  const [configured, setConfigured] = useState<[string, string][]>([]);
  useEffect(() => {
    void call<SeenProject[]>("projects_seen").then((s) => setSeen(s ?? []));
    void call<[string, string][]>("configured_projects").then((c) => setConfigured(c ?? []));
  }, []);
  const rows = useMemo(() => {
    const out = new Map<string, { name: string; root: string; frameworks: string; last: number | null }>();
    for (const s of seen) if (!running.has(s.root.toLowerCase())) out.set(s.root.toLowerCase(), { name: s.name, root: s.root, frameworks: s.frameworks, last: s.last_seen });
    for (const [name, root] of configured) if (!running.has(root.toLowerCase()) && !out.has(root.toLowerCase())) out.set(root.toLowerCase(), { name, root, frameworks: "", last: null });
    return [...out.values()];
  }, [seen, configured, running]);
  if (!rows.length) return null;
  const open = async (cmd: string, path: string) => {
    const r = await attempt(cmd, { path });
    if (!r.ok) toast(r.error, "alarm");
  };
  return (
    <Panel title="Not running">
      <ul className="divide-y divide-line">
        {rows.slice(0, 40).map((r) => (
          <li key={r.root} className="flex items-center gap-3 px-3.5 py-2">
            <span className="min-w-0 flex-1">
              <span className="block truncate">{r.name}</span>
              <span className="t-small block truncate text-faint">
                {r.frameworks ? `${r.frameworks}, ` : ""}
                {r.last ? `last seen running ${ago(r.last)}` : "from your project folders"}
              </span>
            </span>
            <Button size="sm" variant="ghost" onClick={() => void open("open_folder", r.root)}>
              Folder
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void open("open_terminal", r.root)}>
              Terminal
            </Button>
            <Button size="sm" variant="ghost" onClick={() => navigate("storage", r.root)}>
              Storage
            </Button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function SharedServices() {
  const dev = useStore((s) => s.dev);
  const rows = useMemo(
    () => (dev?.runtimes ?? []).filter((r) => !r.project && (r.kind === "database" || r.kind === "container" || r.ports.length > 0)).slice(0, 30),
    [dev],
  );
  if (!rows.length) return null;
  return (
    <Panel title="Services outside a project">
      <ul className="divide-y divide-line">
        {rows.map((r) => (
          <li key={r.pid} className="grid grid-cols-[1fr_auto_auto] items-center gap-3 px-3.5 py-1.5">
            <span className="truncate">
              {r.service} <span className="text-faint">{r.process}, PID {r.pid}</span>
              {r.ports.length > 0 && <span className="text-faint">, ports {r.ports.join(", ")}</span>}
            </span>
            <span className="text-dim">{pct(r.cpu, 1)}</span>
            <span className="w-16 text-right">{bytes(r.ram)}</span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function ActionDialog({ pending, onDone }: { pending: NonNullable<Pending>; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<LaunchInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const timeout = useStore((s) => s.settings?.safety.graceful_timeout_seconds ?? 8);
  const p = pending.project;

  useEffect(() => {
    if (pending.kind !== "restart" || !pending.launcher) return;
    void attempt<LaunchInfo>("project_command", { key: p.key, pid: pending.launcher[0], start: pending.launcher[1] }).then((r) => (r.ok ? setInfo(r.value) : setInfoError(r.error)));
  }, [pending, p.key]);

  const run = async () => {
    setBusy(true);
    const r =
      pending.kind === "stop"
        ? await attempt<ActionResult>("stop_project", { key: p.key, instance: null })
        : pending.kind === "force"
          ? await attempt<ActionResult>("force_stop_project", { key: p.key })
          : await attempt<ActionResult>("restart_project", { key: p.key, pid: pending.launcher![0], start: pending.launcher![1] });
    setBusy(false);
    onDone();
    if (r.ok) toast(r.value.message, r.value.ok ? "ok" : "warn");
    else toast(r.error, "alarm");
  };

  if (pending.kind === "stop")
    return (
      <ConfirmDialog title={`Stop ${p.name}?`} confirmLabel="Stop" busy={busy} onConfirm={run} onCancel={onDone}>
        <p>Command Center sends Ctrl+C to the terminal that runs it, as if you pressed it there, then waits up to {timeout} s.</p>
        <p>If that terminal is shared with another program, such as an agent or editor, nothing is sent and you'll be told why.</p>
        <p>
          Affects {plural(p.process_count, "process", "processes")}: {p.components.map((c) => c.service).join(", ")}.
        </p>
      </ConfirmDialog>
    );
  if (pending.kind === "force")
    return (
      <ConfirmDialog title={`Force stop ${p.name}?`} confirmLabel="Force stop" tone="danger" busy={busy} onConfirm={run} onCancel={onDone}>
        <p>This ends {plural(p.process_count, "process", "processes")} of the project immediately. Unsaved state in them is lost.</p>
        <p>Only processes identified as part of this project are ended, each re-checked first. Nothing is ended just because it uses a port.</p>
      </ConfirmDialog>
    );
  return (
    <ConfirmDialog title={`Restart ${p.name}?`} confirmLabel="Restart" busy={busy || (!info && !infoError)} onConfirm={run} onCancel={onDone}>
      <p>It is stopped with Ctrl+C, then the same command starts again in a new terminal window.</p>
      {info ? (
        <>
          <p className="t-path break-all text-ink">{info.command}</p>
          <p>
            In <span className="t-path text-ink">{info.folder}</span>
          </p>
        </>
      ) : infoError ? (
        <p className="text-alarm">{infoError}</p>
      ) : (
        <p>Reading the command</p>
      )}
      <p>If it doesn't stop within {timeout} s, nothing is restarted.</p>
    </ConfirmDialog>
  );
}

export default function DevEnvironments({ focus }: { focus?: string }) {
  useEffect(() => watchApps(), []);
  useEffect(() => watchDev(), []);
  const projects = useStore((s) => s.projects);
  const embedded = useStore((s) => s.settings?.preview.embedded ?? true);
  const [tab, setTab] = useState<"projects" | "ports">("projects");
  const [preview, setPreview] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const { stored, measuring, measure } = useStorage();

  const targets: Target[] = useMemo(
    () => (projects ?? []).flatMap((p) => p.endpoints.filter((e) => e.previewable).map((endpoint) => ({ project: p, endpoint }))),
    [projects],
  );
  const running = useMemo(() => new Set((projects ?? []).map((p) => p.root.toLowerCase())), [projects]);
  const totalRam = (projects ?? []).reduce((t, p) => t + p.ram, 0);

  const openPreview = async (url: string) => {
    if (!embedded) {
      const r = await attempt("open_url", { url });
      if (!r.ok) toast(r.error, "alarm");
      return;
    }
    setPreview(url);
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <PageHeader
        page="dev"
        title="Dev environments"
        summary={projects ? (projects.length ? `${plural(projects.length, "project")} running, using ${bytes(totalRam)} of memory.` : "No projects running right now.") : "Looking for dev servers"}
      >
        <Tabs
          label="View"
          value={tab}
          onChange={setTab}
          options={[
            ["projects", "Projects"],
            ["ports", "Ports"],
          ]}
        />
      </PageHeader>
      {tab === "ports" ? (
        <Ports />
      ) : (
        <div className="scroll-thin min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
          {!projects && <p className="text-dim">Looking for dev servers</p>}
          {projects && !projects.length && (
            <Panel>
              <Empty title="No projects running">
                Start a dev server, script or database from a project folder (one with package.json, pyproject.toml, Cargo.toml, .git and similar) and it shows up here within a few seconds.
              </Empty>
            </Panel>
          )}
          {!!projects?.length && (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] gap-4">
              {projects.map((p) => (
                <ProjectCard
                  key={p.key}
                  project={p}
                  focused={focus === p.key}
                  storage={stored.get(p.key)}
                  measuring={measuring}
                  onMeasure={() => void measure(p.root)}
                  onPreview={(url) => void openPreview(url)}
                  onAction={setPending}
                />
              ))}
            </div>
          )}
          <SharedServices />
          <Stopped running={running} />
          <p className="t-small text-faint">
            Projects are recognised from each process's program, command line, working folder and ports. A process is never assigned to a project because of its port number
            alone. Project folders found: {[...running].map(folderName).join(", ") || "none"}.
          </p>
        </div>
      )}
      {preview && targets.length > 0 && <PreviewViewer targets={targets} initial={preview} onClose={() => setPreview(null)} />}
      {pending && <ActionDialog pending={pending} onDone={() => setPending(null)} />}
    </div>
  );
}
