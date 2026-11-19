import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { attempt, call, navigate, toast, useStore, watchApps, watchDev } from "../lib/store";
import { ago, bytes, duration, folderName, pct, plural } from "../lib/format";
import type { ActionResult, LaunchInfo, Project, SeenProject, StoredBreakdown } from "../lib/types";
import { Button, ConfirmDialog, Empty, PageHeader, Panel, Tabs } from "../components/ui";
import { Expander, openPath, uptimeOf, useThumbnail, type ProjectAction, type Rect } from "../components/DevPreview";
import Ports from "../views/Ports";

const HOVER_DELAY_MS = 300;
const LEAVE_GRACE_MS = 140;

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

function PreviewCard({
  project,
  focused,
  onHover,
  onUnhover,
  onOpen,
}: {
  project: Project;
  focused: boolean;
  onHover: (el: HTMLElement) => void;
  onUnhover: () => void;
  onOpen: (el: HTMLElement) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const page = project.endpoints.find((e) => e.previewable) ?? null;
  const { shot, note, capture, state } = useThumbnail(page?.url ?? null, visible);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Pictures are taken only for cards on screen.
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setVisible(true));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "nearest" });
  }, [focused]);
  const backend = project.endpoints.length > 0 && !page;
  return (
    <li className="relative">
      <button
        ref={ref}
        onPointerEnter={(e) => e.pointerType === "mouse" && onHover(e.currentTarget)}
        onPointerLeave={onUnhover}
        onClick={(e) => onOpen(e.currentTarget)}
        className={`dev-card group flex w-full cursor-pointer flex-col overflow-hidden rounded-[var(--radius-panel)] border bg-panel text-left ${focused ? "border-accent" : "border-line"}`}
        aria-label={`${project.name}: ${page ? `preview of ${page.url}` : "service status"}. Open the workspace`}
      >
        <span className="relative block aspect-[16/10] w-full overflow-hidden border-b border-line bg-deep">
          {page && shot ? (
            <img src={shot.data} alt="" className="h-full w-full object-cover object-top" />
          ) : page ? (
            <span className="grid h-full place-items-center px-4 text-center t-small text-dim">{note}</span>
          ) : (
            <span className="flex h-full flex-col justify-center gap-1 px-4">
              <span className="t-small text-faint">{backend ? "Backend service, no page to show" : "Script or background process"}</span>
              {project.endpoints.map((e) => (
                <span key={e.port} className="t-path truncate">
                  {e.service} :{e.port}
                  {e.exposed && <span className="text-warn"> open to network</span>}
                </span>
              ))}
            </span>
          )}
          {page && shot && <span className="absolute right-1.5 bottom-1.5 rounded-[var(--radius-ctl)] bg-deep/85 px-1.5 t-small text-dim">{ago(shot.taken_at)}</span>}
        </span>
        <span className="block p-3">
          <span className="flex items-center gap-2">
            <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: project.status === "running" ? "var(--color-ok)" : "var(--color-warn)" }} />
            <span className="t-heading truncate">{project.name}</span>
            <span className="ml-auto t-small text-faint">{duration(uptimeOf(project))}</span>
          </span>
          <span className="t-small block truncate pt-0.5 text-dim">{project.frameworks.slice(0, 4).join(", ") || "Runtime"}</span>
          <span className="t-path block truncate pt-0.5 text-faint">{page?.url ?? (project.endpoints[0] ? `port ${project.endpoints.map((e) => e.port).join(", ")}` : "No ports")}</span>
          <span className="grid grid-cols-3 gap-2 pt-2 t-small">
            <span>
              <span className="block text-faint">CPU</span>
              <span style={{ color: "var(--color-cpu)" }}>{pct(project.cpu, 1)}</span>
            </span>
            <span>
              <span className="block text-faint">Memory</span>
              <span style={{ color: "var(--color-ram)" }}>{bytes(project.ram)}</span>
            </span>
            <span>
              <span className="block text-faint">Processes</span>
              {project.process_count}
            </span>
          </span>
        </span>
      </button>
      {page && shot && (
        <button
          className="absolute top-2 right-2 rounded-[var(--radius-ctl)] bg-deep/85 px-1.5 t-small text-dim opacity-0 group-hover:opacity-100 hover:text-ink focus:opacity-100"
          onClick={() => void capture(true)}
          disabled={state === "loading"}
          title="Take a new picture"
        >
          {state === "loading" ? "Updating" : "Update picture"}
        </button>
      )}
    </li>
  );
}

function Stopped({ running }: { running: Set<string> }) {
  const [seen, setSeen] = useState<SeenProject[]>([]);
  const [configured, setConfigured] = useState<[string, string][]>([]);
  // Re-read when a project starts or stops, so one that just stopped is listed here instead of vanishing.
  const runningKey = [...running].sort().join("|");
  useEffect(() => {
    void call<SeenProject[]>("projects_seen").then((s) => setSeen(s ?? []));
    void call<[string, string][]>("configured_projects").then((c) => setConfigured(c ?? []));
  }, [runningKey]);
  const rows = useMemo(() => {
    const out = new Map<string, { name: string; root: string; frameworks: string; last: number | null }>();
    for (const s of seen) if (!running.has(s.root.toLowerCase())) out.set(s.root.toLowerCase(), { name: s.name, root: s.root, frameworks: s.frameworks, last: s.last_seen });
    for (const [name, root] of configured) if (!running.has(root.toLowerCase()) && !out.has(root.toLowerCase())) out.set(root.toLowerCase(), { name, root, frameworks: "", last: null });
    return [...out.values()];
  }, [seen, configured, running]);
  if (!rows.length) return null;
  return (
    <Panel title="Not running">
      <ul className="divide-y divide-line">
        {rows.slice(0, 40).map((r) => (
          <li key={r.root} className="flex items-center gap-3 px-3.5 py-2">
            <span aria-hidden className="h-2 w-2 shrink-0 rounded-full border border-faint" />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{r.name}</span>
              <span className="t-small block truncate text-faint">
                {r.frameworks ? `${r.frameworks}, ` : ""}
                {r.last ? `last seen running ${ago(r.last)}` : "from your project folders"}
              </span>
            </span>
            <Button size="sm" variant="ghost" onClick={() => void openPath("open_folder", r.root)}>
              Folder
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void openPath("open_terminal", r.root)}>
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
  const rows = useMemo(() => (dev?.runtimes ?? []).filter((r) => !r.project && (r.kind === "database" || r.kind === "container" || r.ports.length > 0)).slice(0, 30), [dev]);
  if (!rows.length) return null;
  return (
    <Panel title="Services outside a project">
      <ul className="divide-y divide-line">
        {rows.map((r) => (
          <li key={`${r.pid}:${r.start}`} className="grid grid-cols-[1fr_auto_auto] items-center gap-3 px-3.5 py-1.5">
            <span className="truncate">
              {r.service} <span className="text-faint">{r.process}, PID {r.pid}</span>
              {r.ports.length > 0 && <span className="text-faint">, ports {r.ports.join(", ")}</span>}
            </span>
            <span className="text-dim">{pct(r.cpu, 1)}</span>
            <span className="w-16 text-right">{bytes(r.ram)}</span>
          </li>
        ))}
      </ul>
      <p className="border-t border-line px-3.5 py-2 t-small text-faint">Shared or unattributed: nothing here is tied to a project by its port alone.</p>
    </Panel>
  );
}

function ActionDialog({ pending, onDone }: { pending: ProjectAction; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<LaunchInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const timeout = useStore((s) => s.settings?.safety.graceful_timeout_seconds ?? 8);
  const typed = useStore((s) => s.settings?.safety.force_confirm === "type_name");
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
      <ConfirmDialog title={`Force stop ${p.name}?`} confirmLabel="Force stop" tone="danger" busy={busy} requireText={typed ? p.name : undefined} onConfirm={run} onCancel={onDone}>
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

interface Active {
  key: string;
  locked: boolean;
}

export default function DevEnvironments({ focus }: { focus?: string }) {
  useEffect(() => watchApps(), []);
  useEffect(() => watchDev(), []);
  const projects = useStore((s) => s.projects);
  const maxLive = useStore((s) => s.settings?.preview.max_live ?? 1);
  const [tab, setTab] = useState<"projects" | "ports">("projects");
  const [pending, setPending] = useState<ProjectAction | null>(null);
  const [active, setActive] = useState<Active | null>(null);
  const [mounted, setMounted] = useState<string[]>([]);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const body = useRef<HTMLDivElement>(null);
  const from = useRef(new Map<string, Rect>());
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // After closing, the shrinking preview uncovers its card under the pointer; that mustn't reopen it.
  const suppressed = useRef<string | null>(null);
  const { stored, measuring, measure } = useStorage();

  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [tab]);

  const rectOf = (el: HTMLElement): Rect => {
    const b = body.current!.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return { left: r.left - b.left, top: r.top - b.top, width: r.width, height: r.height };
  };

  const expand = (key: string, el: HTMLElement, locked: boolean) => {
    from.current.set(key, rectOf(el));
    setActive({ key, locked });
    // Each kept expander holds a live page in memory, so only the setting's number stay mounted.
    setMounted((m) => [key, ...m.filter((k) => k !== key)].slice(0, Math.max(1, maxLive)));
  };

  const clearTimers = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    if (leaveTimer.current) clearTimeout(leaveTimer.current);
    hoverTimer.current = leaveTimer.current = null;
  };

  // A pending hover must not fire after the page or tab has gone: it reads the body element.
  useEffect(() => () => clearTimers(), [tab]);

  const close = useCallback(() => {
    clearTimers();
    setActive((a) => {
      suppressed.current = a?.key ?? null;
      return null;
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && active && !document.fullscreenElement && !document.querySelector("dialog[open]")) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, close]);

  // Projects that stop while expanded close their expander; others simply leave the list.
  useEffect(() => {
    if (!projects) return;
    const keys = new Set(projects.map((p) => p.key));
    setMounted((m) => m.filter((k) => keys.has(k)));
    if (active && !keys.has(active.key)) setActive(null);
  }, [projects, active]);

  const running = useMemo(() => new Set((projects ?? []).map((p) => p.root.toLowerCase())), [projects]);
  const totalRam = (projects ?? []).reduce((t, p) => t + p.ram, 0);
  const byKey = useMemo(() => new Map((projects ?? []).map((p) => [p.key, p])), [projects]);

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
        <div ref={body} className="relative min-h-0 flex-1">
          <div className="scroll-thin absolute inset-0 space-y-5 overflow-y-auto p-5" inert={active?.locked || undefined}>
            {!projects && <p className="text-dim">Looking for dev servers</p>}
            {projects && !projects.length && (
              <Panel>
                <Empty title="No projects running">
                  Start a dev server, script or database from a project folder (one with package.json, pyproject.toml, Cargo.toml, .git and similar) and it shows up here within a few seconds.
                </Empty>
              </Panel>
            )}
            {!!projects?.length && (
              <>
                <p className="t-small text-faint">Hover a preview to look closer, click it to work with it. Pictures are taken of pages on this PC only.</p>
                <ul className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
                  {projects.map((p) => (
                    <PreviewCard
                      key={p.key}
                      project={p}
                      focused={focus === p.key}
                      onHover={(el) => {
                        clearTimers();
                        if (suppressed.current === p.key) return;
                        hoverTimer.current = setTimeout(() => expand(p.key, el, false), HOVER_DELAY_MS);
                      }}
                      onUnhover={() => {
                        if (hoverTimer.current) clearTimeout(hoverTimer.current);
                        if (suppressed.current === p.key) suppressed.current = null;
                      }}
                      onOpen={(el) => {
                        clearTimers();
                        expand(p.key, el, true);
                      }}
                    />
                  ))}
                </ul>
              </>
            )}
            <SharedServices />
            <Stopped running={running} />
            <p className="t-small text-faint">
              Projects are recognised from each process's program, command line, working folder and ports. A process is never assigned to a project because of its port number
              alone. Project folders found: {[...running].map(folderName).join(", ") || "none"}.
            </p>
          </div>
          {mounted.map((key) => {
            const p = byKey.get(key);
            const r = from.current.get(key);
            if (!p || !r || !size.width) return null;
            const isActive = active?.key === key;
            return (
              <Expander
                key={key}
                project={p}
                from={r}
                open={isActive}
                locked={isActive && !!active?.locked}
                container={size}
                storage={stored.get(key)}
                measuring={measuring}
                onMeasure={() => void measure(p.root)}
                onLock={() => {
                  clearTimers();
                  setActive({ key, locked: true });
                }}
                onLeave={() => {
                  if (leaveTimer.current) clearTimeout(leaveTimer.current);
                  leaveTimer.current = setTimeout(
                    () =>
                      setActive((a) => {
                        if (!a || a.locked) return a;
                        suppressed.current = a.key;
                        return null;
                      }),
                    LEAVE_GRACE_MS,
                  );
                }}
                onStay={() => {
                  if (leaveTimer.current) clearTimeout(leaveTimer.current);
                }}
                onClose={close}
                onAction={setPending}
              />
            );
          })}
        </div>
      )}
      {pending && <ActionDialog pending={pending} onDone={() => setPending(null)} />}
    </div>
  );
}
