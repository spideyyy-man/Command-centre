import { useEffect, useMemo, useState, type ReactNode } from "react";
import { appTrend, attempt, navigate, toast, useStore, watchApps, watchDev } from "../lib/store";
import { bytes, folderName, pct, plural } from "../lib/format";
import type { App, Project } from "../lib/types";
import { allWindows, desktopLabels, likelyRelated, stateOf, windowCount, type PlacedWindow } from "../lib/resources";
import { Badge, BasisBadge, Button, Empty, Glyph, PageHeader, Tabs } from "../components/ui";
import { AppInspector } from "../components/AppInspector";
import { AppIcon } from "../components/AppIcon";
import ProcessTable from "../views/ProcessTable";
import { tailOfPath } from "../lib/gaps";

type Mode = "projects" | "apps" | "windows" | "processes";
type Sort = "ram" | "cpu" | "sustained" | "name";

const sorters: Record<Exclude<Sort, "name">, (a: App) => number> = {
  ram: (a) => a.ram,
  cpu: (a) => a.cpu ?? -1,
  sustained: (a) => a.cpu_sustained ?? -1,
};
// Ties (many apps sit at 0.0% CPU) fall back to name then key, so cards don't swap places on every refresh.
const order = (sort: Sort) => (a: App, b: App) =>
  (sort === "name" ? 0 : sorters[sort](b) - sorters[sort](a)) || a.name.localeCompare(b.name) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

const stateText = {
  not_responding: { label: "Not responding", color: "var(--color-alarm)" },
  focused: { label: "In use now", color: "var(--color-ok)" },
  windows: { label: "Open", color: "var(--color-dim)" },
  background: { label: "Background", color: "var(--color-faint)" },
} as const;

async function focusWindow(w: { handle: number; pid: number }) {
  const r = await attempt("focus_window", { handle: w.handle, pid: w.pid });
  if (!r.ok) toast(r.error, "warn");
}

function MemorySummary() {
  const apps = useStore((s) => s.apps);
  const mem = useStore((s) => s.frame?.system.memory.value);
  if (!apps || !mem) return <>Grouping processes into applications</>;
  const attributed = apps.reduce((t, a) => t + a.ram, 0);
  const rest = Math.max(0, mem.used - attributed);
  return (
    <span title="Private memory: the part each process uses alone. The rest of memory in use is shared memory, the kernel, drivers and cache, which no single process owns.">
      {bytes(attributed)} private memory in processes, {bytes(rest)} shared or used by Windows itself.
    </span>
  );
}

function Tile({ label, value, detail, active, onClick }: { label: string; value: ReactNode; detail?: ReactNode; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`lift min-w-0 cursor-pointer rounded-[var(--radius-panel)] border px-4 py-2.5 text-left ${active ? "pulled" : "border-line bg-panel"}`}
    >
      <span className="t-small block text-dim">{label}</span>
      <span className="t-readout block">{value}</span>
      {detail && <span className="t-small block truncate text-faint">{detail}</span>}
    </button>
  );
}

function SummaryStrip({ mode, setMode }: { mode: Mode; setMode: (m: Mode) => void }) {
  const apps = useStore((s) => s.apps);
  const count = useStore((s) => s.frame?.process_count);
  const list = apps ?? [];
  const user = list.filter((a) => a.kind === "app").length;
  const system = list.filter((a) => a.kind === "system").length;
  const projects = list.filter((a) => a.kind === "project").length;
  const windows = list.reduce((t, a) => t + windowCount(a), 0);
  const v = (n: number) => (apps ? n : "–");
  return (
    <div className="grid grid-cols-2 gap-2 px-5 pt-4 lg:grid-cols-4">
      <Tile label="Projects with running processes" value={v(projects)} detail="Attributed by working folder" active={mode === "projects"} onClick={() => setMode("projects")} />
      <Tile label="Applications" value={v(user)} detail={apps ? `and ${plural(system, "Windows or background program")}` : undefined} active={mode === "apps"} onClick={() => setMode("apps")} />
      <Tile label="Open windows" value={v(windows)} detail="Visible in the taskbar sense" active={mode === "windows"} onClick={() => setMode("windows")} />
      <Tile label="Processes" value={count ?? "–"} detail="Every running process" active={mode === "processes"} onClick={() => setMode("processes")} />
    </div>
  );
}

/** A small line of the last minute's CPU readings. */
function Trend({ app }: { app: App }) {
  const values = appTrend(app.key);
  if (values.length < 3) return <span className="t-small text-faint">Collecting the last minute</span>;
  const max = Math.max(5, ...values);
  const w = 120;
  const h = 26;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - (v / max) * (h - 2) - 1).toFixed(1)}`).join(" ");
  return (
    <svg width={w} height={h} role="img" aria-label={`CPU over the last minute, highest ${pct(Math.max(...values), 1)}`}>
      <polyline points={pts} fill="none" stroke="var(--color-cpu)" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

function placeText(app: App, labels: Map<string, string>): string | null {
  const ws = app.instances.flatMap((i) => i.windows);
  if (!ws.length) return null;
  const desks = [...new Set(ws.map((w) => (w.desktop ? labels.get(w.desktop) : null)).filter(Boolean))];
  const mons = [...new Set(ws.map((w) => w.monitor).filter((m) => m != null))];
  const parts = [];
  if (desks.length) parts.push(desks.length === 1 ? `on ${desks[0]!.toLowerCase()}` : `across ${plural(desks.length, "desktop")}`);
  if (mons.length > 1) parts.push(`${plural(mons.length, "monitor")}`);
  else if (mons.length === 1) parts.push(`monitor ${mons[0]}`);
  return parts.join(", ");
}

function AppCard({ app, selected, labels, onOpen }: { app: App; selected: boolean; labels: Map<string, string>; onOpen: () => void }) {
  const [open, setOpen] = useState(false);
  const state = stateText[stateOf(app)];
  const windows = app.instances.flatMap((i) => i.windows);
  const where = placeText(app, labels);
  return (
    <li className="relative h-[132px]">
      <div data-open={open} className={`app-card absolute inset-x-0 top-0 rounded-[var(--radius-panel)] border bg-panel ${selected ? "border-accent" : "border-line"}`}>
        <button onClick={onOpen} className="block w-full cursor-pointer p-3 text-left" aria-label={`${app.name}, ${bytes(app.ram)} memory, ${pct(app.cpu, 1)} CPU. Open details`}>
          <span className="flex items-start gap-2.5">
            <AppIcon path={app.path} name={app.name} tint={app.kind === "project" ? "var(--color-sec-dev)" : undefined} />
            <span className="min-w-0 flex-1">
              <span className="block truncate t-heading">{app.name.replace(/^Project:\s*/, "")}</span>
              <span className="flex items-center gap-1.5 t-small text-dim">
                <span aria-hidden className="h-1.5 w-1.5 rounded-[1px]" style={{ background: state.color }} />
                {state.label}
                {app.kind === "project" && <span className="text-faint">· project</span>}
                {app.kind === "system" && <span className="text-faint">· Windows</span>}
              </span>
            </span>
          </span>
          <span className="grid grid-cols-2 gap-2 pt-2.5">
            <span>
              <span className="t-small block text-faint">CPU now</span>
              <span className="block t-heading" style={{ color: "var(--color-cpu)" }}>
                {pct(app.cpu, 1)}
              </span>
            </span>
            <span>
              <span className="t-small block text-faint" title="Private memory of its processes; shared memory isn't counted">
                Memory
              </span>
              <span className="block t-heading" style={{ color: "var(--color-ram)" }}>
                {bytes(app.ram)}
              </span>
            </span>
          </span>
          <span className="block truncate pt-1.5 t-small text-faint">
            {plural(windows.length, "window")} · {plural(app.process_count, "process", "processes")}
            {app.project && ` · ${folderName(app.project)}`}
          </span>
        </button>
        <button
          className="absolute top-2 right-2 grid h-6 w-6 cursor-pointer place-items-center rounded-[var(--radius-ctl)] text-faint hover:bg-raised hover:text-ink"
          aria-expanded={open}
          aria-label={open ? "Show less" : "Show more"}
          onClick={() => setOpen(!open)}
        >
          <Glyph name={open ? "minus" : "plus"} size={12} />
        </button>
        <div className="app-card-more">
          <div>
            <div className="space-y-2 border-t border-line px-3 pt-2 pb-3 t-small">
              {(app.package ?? app.path) && (
                <p className="truncate t-path text-faint" title={app.package ?? app.path ?? undefined}>
                  {app.package ?? tailOfPath(app.path!, 2)}
                </p>
              )}
              {windows.length > 0 ? (
                <div>
                  <p className="text-faint">Windows{where ? `, ${where}` : ""}</p>
                  <ul>
                    {windows.slice(0, 3).map((w) => (
                      <li key={w.handle} className="flex items-center gap-1.5">
                        <span className="min-w-0 flex-1 truncate">{w.title}</span>
                        {w.focused && <span className="text-ok">focused</span>}
                        {w.minimized && <span className="text-faint">minimised</span>}
                      </li>
                    ))}
                    {windows.length > 3 && <li className="text-faint">and {windows.length - 3} more</li>}
                  </ul>
                </div>
              ) : (
                <p className="text-faint">No windows: it runs in the background.</p>
              )}
              <div className="flex items-center justify-between gap-2">
                <Trend app={app} />
                <span className="text-right text-dim">
                  {app.cpu_sustained == null ? "Measuring" : `avg ${pct(app.cpu_sustained, 1)}`}
                  <br />
                  peak {pct(app.cpu_peak, 1)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <BasisBadge basis={app.basis} />
                {app.inferred_members > 0 && <span className="text-faint">{plural(app.inferred_members, "helper")} it started</span>}
              </div>
              <div className="flex gap-1.5">
                <Button size="sm" onClick={onOpen}>
                  Details
                </Button>
                {windows[0] && (
                  <Button size="sm" variant="ghost" onClick={() => void focusWindow(windows[0])}>
                    Switch to it
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </li>
  );
}

function AppsGrid({ apps, selected, onOpen }: { apps: App[]; selected: string | null; onOpen: (key: string) => void }) {
  const labels = useMemo(() => desktopLabels(apps.flatMap((a) => a.instances.flatMap((i) => i.windows))), [apps]);
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(232px,1fr))] gap-3 pb-48">
      {apps.map((a) => (
        <AppCard key={a.key} app={a} labels={labels} selected={selected === a.key} onOpen={() => onOpen(a.key)} />
      ))}
    </ul>
  );
}

function ProjectCard({ app, project, related, selected, onOpen }: { app: App; project?: Project; related: ReturnType<typeof likelyRelated>; selected: boolean; onOpen: (key: string) => void }) {
  const root = app.project ?? project?.root ?? "";
  return (
    <article className={`flex flex-col gap-3 rounded-[var(--radius-panel)] border bg-panel p-4 ${selected ? "border-accent" : "border-line"}`} style={{ boxShadow: "inset 0 2px 0 var(--color-sec-dev)" }}>
      <header className="flex items-start gap-3">
        <AppIcon path={null} name={app.name} size={36} tint="var(--color-sec-dev)" />
        <div className="min-w-0 flex-1">
          <h3 className="t-title truncate">{project?.name ?? folderName(root)}</h3>
          <p className="t-small truncate text-dim">{project?.frameworks.join(", ") || "Runtime"}</p>
        </div>
        {project?.status === "partial" ? <Badge tone="warn">Partly identified</Badge> : <Badge tone="ok">Running</Badge>}
      </header>
      <dl className="grid grid-cols-3 gap-2">
        <div>
          <dt className="t-small text-faint">CPU</dt>
          <dd className="t-heading" style={{ color: "var(--color-cpu)" }}>
            {pct(app.cpu, 1)}
          </dd>
        </div>
        <div>
          <dt className="t-small text-faint">Memory</dt>
          <dd className="t-heading" style={{ color: "var(--color-ram)" }}>
            {bytes(app.ram)}
          </dd>
        </div>
        <div>
          <dt className="t-small text-faint">Processes</dt>
          <dd className="t-heading">{app.process_count}</dd>
        </div>
      </dl>
      <p className="t-path truncate text-faint" title={root}>
        {root}
      </p>
      <div className="space-y-1.5 border-t border-line pt-2.5 t-small">
        <p className="flex items-center gap-2">
          <Badge tone="ok">Confirmed</Badge>
          <span className="text-dim">
            {plural(app.process_count, "process", "processes")} run from this folder. CPU and memory above count only these.
          </span>
        </p>
        {related.length > 0 ? (
          <div>
            <p className="flex items-center gap-2">
              <Badge>Likely related</Badge>
              <span className="text-dim">A window title names this folder. Not counted in the totals.</span>
            </p>
            <ul className="pt-1.5">
              {related.slice(0, 4).map((r) => (
                <li key={r.app.key} className="flex items-center gap-2 py-0.5">
                  <AppIcon path={r.app.path} name={r.app.name} size={18} />
                  <button className="cursor-pointer truncate hover:underline" onClick={() => onOpen(r.app.key)}>
                    {r.app.name}
                  </button>
                  <span className="min-w-0 flex-1 truncate text-faint" title={r.titles.join("\n")}>
                    {r.titles[0]}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-faint">No other application's window names this folder.</p>
        )}
      </div>
      <div className="mt-auto flex flex-wrap gap-1.5">
        <Button size="sm" onClick={() => onOpen(app.key)}>
          Processes
        </Button>
        <Button size="sm" variant="ghost" onClick={() => navigate("dev", app.key)}>
          Open in Dev environments
        </Button>
      </div>
    </article>
  );
}

function ProjectsView({ apps, selected, onOpen }: { apps: App[]; selected: string | null; onOpen: (key: string) => void }) {
  useEffect(() => watchDev(), []);
  const projects = useStore((s) => s.projects);
  const dev = useStore((s) => s.dev);
  const all = useStore((s) => s.apps) ?? [];
  const byKey = useMemo(() => new Map((projects ?? []).map((p) => [p.key, p])), [projects]);
  const unassigned = useMemo(() => (dev?.runtimes ?? []).filter((r) => !r.project), [dev]);
  return (
    <div className="space-y-4 pb-8">
      {apps.length === 0 ? (
        <div className="panel rounded-[var(--radius-panel)] border border-line">
          <Empty title="No project has running processes">A dev server, script or database started inside a project folder appears here, with the applications whose windows name that folder.</Empty>
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(340px,1fr))] gap-4">
          {apps.map((a) => (
            <ProjectCard key={a.key} app={a} project={byKey.get(a.key)} related={likelyRelated(byKey.get(a.key)?.name ?? folderName(a.project ?? ""), all)} selected={selected === a.key} onOpen={onOpen} />
          ))}
        </div>
      )}
      <section className="panel rounded-[var(--radius-panel)] border border-line">
        <h2 className="t-heading border-b border-line px-4 py-2">Development processes outside any project</h2>
        {!dev ? (
          <p className="px-4 py-3 text-dim">Looking for runtimes</p>
        ) : unassigned.length === 0 ? (
          <p className="px-4 py-3 text-dim">Every recognised runtime belongs to a project.</p>
        ) : (
          <ul className="divide-y divide-line/60">
            {unassigned.slice(0, 12).map((r) => (
              <li key={`${r.pid}:${r.start}`} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 px-4 py-1.5">
                <span className="truncate">
                  {r.service} <span className="text-faint">{r.process}, PID {r.pid}</span>
                  {r.ports.length > 0 && <span className="text-faint">, ports {r.ports.join(", ")}</span>}
                </span>
                <span className="text-dim">{pct(r.cpu, 1)}</span>
                <span className="w-16 text-right">{bytes(r.ram)}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="border-t border-line/60 px-4 py-2 t-small text-faint">Not tied to a project folder: started elsewhere, shared, or run by another program. Nothing is assigned by port number alone.</p>
      </section>
    </div>
  );
}

function WindowCard({ w, label, selected, onOpen }: { w: PlacedWindow; label: string | null; selected: boolean; onOpen: () => void }) {
  // A window has no memory of its own: these are the processes of the app copy that owns it.
  const shared = w.instance.windows.length > 1 ? `shared by its ${w.instance.windows.length} windows` : "this window's process group";
  const whole = w.app.instances.length > 1 ? `; the whole app uses ${bytes(w.app.ram)} and ${pct(w.app.cpu, 1)} CPU` : "";
  return (
    <li className={`lift flex flex-col overflow-hidden rounded-[var(--radius-panel)] border bg-panel ${selected ? "border-accent" : "border-line"}`}>
      <button onClick={onOpen} className="group flex cursor-pointer flex-col text-left" aria-label={`${w.title}, ${w.app.name}. Open app details`}>
        <span className="relative grid aspect-[16/7] place-items-center border-b border-line" style={{ background: "var(--color-deep)" }}>
          <span className="transition-transform duration-300 ease-out group-hover:scale-110">
            <AppIcon path={w.app.path} name={w.app.name} size={40} />
          </span>
          <span className="absolute top-2 left-2 flex flex-wrap gap-1">
            {w.focused && <Badge tone="ok">Focused</Badge>}
            {w.minimized && <Badge>Minimised</Badge>}
            {w.hung && <Badge tone="alarm">Not responding</Badge>}
          </span>
        </span>
        <span className="block px-3 pt-2">
          <span className="line-clamp-2 min-h-[2.9em] break-words">{w.title}</span>
          <span className="t-small block truncate text-dim">{w.app.name}</span>
        </span>
      </button>
      <span className="t-small block px-3 pt-2 text-faint">Processes behind it{w.instance.windows.length > 1 ? `, shared by ${w.instance.windows.length} windows` : ""}</span>
      <span className="grid grid-cols-2 gap-2 px-3 pt-1" title={`Memory and CPU of ${shared}${whole}. Windows doesn't report usage per window.`}>
        <span className="rounded-[var(--radius-ctl)] bg-raised/70 px-2 py-1.5">
          <span className="t-small block text-faint">Memory</span>
          <span className="t-heading" style={{ color: "var(--color-ram)" }}>
            {bytes(w.instance.ram)}
          </span>
        </span>
        <span className="rounded-[var(--radius-ctl)] bg-raised/70 px-2 py-1.5">
          <span className="t-small block text-faint">CPU</span>
          <span className="t-heading" style={{ color: "var(--color-cpu)" }}>
            {pct(w.instance.cpu, 1)}
          </span>
        </span>
      </span>
      <span className="mt-auto flex items-center gap-2 px-3 pt-1.5 pb-2.5 t-small text-faint">
        <span className="min-w-0 flex-1 truncate">
          {[label, w.monitor != null ? `monitor ${w.monitor}` : null].filter(Boolean).join(", ") || "Place unknown"}
        </span>
        <Button size="sm" variant="ghost" onClick={() => void focusWindow(w)}>
          Switch to
        </Button>
      </span>
    </li>
  );
}

function WindowsView({ apps, selected, onOpen }: { apps: App[]; selected: string | null; onOpen: (key: string) => void }) {
  const windows = useMemo(() => allWindows(apps), [apps]);
  const labels = useMemo(() => desktopLabels(windows), [windows]);
  const monitors = useMemo(() => [...new Set(windows.map((w) => w.monitor).filter((m): m is number => m != null))].sort(), [windows]);
  const [deskPick, setDesk] = useState<string>("all");
  const [monPick, setMon] = useState<string>("all");
  // A desktop or monitor that has gone away falls back to "all", so the filter never hides every window with no tab to undo it.
  const desk = labels.has(deskPick) ? deskPick : "all";
  const mon = monitors.some((m) => String(m) === monPick) ? monPick : "all";
  const shown = windows.filter((w) => (desk === "all" || w.desktop === desk) && (mon === "all" || String(w.monitor) === mon));
  return (
    <div className="space-y-3 pb-8">
      <div className="flex flex-wrap items-center gap-3">
        {labels.size > 0 && (
          <Tabs
            label="Virtual desktop"
            value={desk}
            onChange={setDesk}
            options={[["all", "All desktops"], ...[...labels.entries()].map(([id, l]) => [id, l] as [string, string])]}
          />
        )}
        {monitors.length > 1 && <Tabs label="Monitor" value={mon} onChange={setMon} options={[["all", "All monitors"], ...monitors.map((m) => [String(m), `Monitor ${m}`] as [string, string])]} />}
        <p className="t-small text-faint">
          Pictures of windows aren't captured; each shows its app's icon. {labels.size === 0 ? "Windows didn't report virtual desktops." : "Windows doesn't share desktop names, so other desktops are lettered."}
        </p>
      </div>
      {shown.length === 0 ? (
        <div className="panel rounded-[var(--radius-panel)] border border-line">
          <Empty title="No windows here">{windows.length ? "Try another desktop or monitor." : "No application has a visible window right now."}</Empty>
        </div>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
          {shown.map((w) => (
            <WindowCard key={w.handle} w={w} label={w.desktop ? (labels.get(w.desktop) ?? null) : null} selected={selected === w.app.key} onOpen={() => onOpen(w.app.key)} />
          ))}
        </ul>
      )}
    </div>
  );
}

export default function Resources({ focus }: { focus?: string }) {
  useEffect(() => watchApps(), []);
  const apps = useStore((s) => s.apps);
  const defaultSystem = useStore((s) => s.settings?.apps.show_system ?? false);
  const [mode, setMode] = useState<Mode>(focus?.startsWith("project:") ? "projects" : "apps");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("ram");
  const [system, setSystem] = useState(defaultSystem);
  const [selected, setSelected] = useState<string | null>(focus ?? null);

  useEffect(() => {
    if (!focus) return;
    setSelected(focus);
    setMode(focus.startsWith("project:") ? "projects" : "apps");
  }, [focus]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    // A PID names one process exactly, so it is found whatever kind of program it belongs to.
    const byPid = /^\d+$/.test(q);
    return (apps ?? [])
      .filter((a) => byPid || system || a.kind !== "system")
      .filter(
        (a) =>
          !q ||
          a.name.toLowerCase().includes(q) ||
          (a.path ?? "").toLowerCase().includes(q) ||
          a.instances.some((i) => i.members.some((m) => String(m.pid) === q) || i.windows.some((w) => w.title.toLowerCase().includes(q))),
      )
      .sort(order(sort));
  }, [apps, query, system, sort]);

  const picked = apps?.find((a) => a.key === selected) ?? null;

  return (
    <>
      <PageHeader page="resources" title="Resource manager" summary={<MemorySummary />}>
        <Tabs
          label="View"
          value={mode}
          onChange={setMode}
          options={[
            ["projects", "Projects"],
            ["apps", "Applications"],
            ["windows", "Windows"],
            ["processes", "Processes"],
          ]}
        />
      </PageHeader>
      {mode === "processes" ? (
        <ProcessTable />
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            <SummaryStrip mode={mode} setMode={setMode} />
            <div className="flex flex-wrap items-center gap-2 px-5 pt-3 pb-3">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={mode === "windows" ? "Search window titles or apps" : "Search name, path, window or PID"}
                aria-label="Search applications"
                className="h-7 w-64 rounded-[var(--radius-ctl)] bg-raised px-2 placeholder:text-faint"
              />
              {mode === "apps" && (
                <Tabs
                  label="Sort by"
                  value={sort}
                  onChange={setSort}
                  options={[
                    ["ram", "Memory"],
                    ["cpu", "CPU now"],
                    ["sustained", "CPU, last minute"],
                    ["name", "Name"],
                  ]}
                />
              )}
              {mode !== "projects" && (
                <label className="flex cursor-pointer items-center gap-1.5 t-small text-dim">
                  <input type="checkbox" checked={system} onChange={(e) => setSystem(e.target.checked)} />
                  Include Windows programs
                </label>
              )}
            </div>
            <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5">
              {!apps && <p className="text-dim">Grouping processes into applications</p>}
              {apps && mode === "apps" && (filtered.length ? <AppsGrid apps={filtered} selected={selected} onOpen={setSelected} /> : <Empty title="Nothing matches">Try another search, or include Windows programs.</Empty>)}
              {apps && mode === "projects" && <ProjectsView apps={filtered.filter((a) => a.kind === "project")} selected={selected} onOpen={setSelected} />}
              {apps && mode === "windows" && <WindowsView apps={filtered} selected={selected} onOpen={setSelected} />}
            </div>
          </div>
          {selected && (
            <aside
              aria-label="Application details"
              className="scroll-thin drawer-enter w-[420px] shrink-0 overflow-y-auto border-l border-line bg-panel max-[1100px]:absolute max-[1100px]:inset-y-0 max-[1100px]:right-0 max-[1100px]:z-20 max-[1100px]:w-[min(420px,100%)] max-[1100px]:shadow-2xl"
            >
              <div className="flex justify-end px-3 pt-2">
                <Button size="sm" variant="ghost" onClick={() => setSelected(null)}>
                  Close panel
                </Button>
              </div>
              {picked ? <AppInspector app={picked} /> : <Empty title="That application has exited">Choose another.</Empty>}
            </aside>
          )}
        </div>
      )}
    </>
  );
}
