import { useEffect, useMemo, useState } from "react";
import { useStore, watchApps } from "../lib/store";
import { bytes, pct, plural } from "../lib/format";
import type { App } from "../lib/types";
import { Badge, BasisBadge, Empty, Meter, PageHeader, Tabs } from "../components/ui";
import { AppInspector } from "../components/AppInspector";
import { Split } from "../components/Split";
import ProcessTable from "../views/ProcessTable";

type Kind = "all" | "app" | "project" | "system";
type Sort = "ram" | "cpu" | "sustained" | "name";

const sorters: Record<Exclude<Sort, "name">, (a: App) => number> = {
  ram: (a) => a.ram,
  cpu: (a) => a.cpu ?? -1,
  sustained: (a) => a.cpu_sustained ?? -1,
};

const order = (sort: Sort) => (a: App, b: App) => (sort === "name" ? a.name.localeCompare(b.name) : sorters[sort](b) - sorters[sort](a));

function Summary() {
  const apps = useStore((s) => s.apps);
  const mem = useStore((s) => s.frame?.system.memory.value);
  if (!apps || !mem) return <>Grouping processes into applications</>;
  const attributed = apps.reduce((t, a) => t + a.ram, 0);
  const rest = Math.max(0, mem.used - attributed);
  return (
    <>
      {plural(apps.filter((a) => a.kind !== "system").length, "application")} and {plural(apps.filter((a) => a.kind === "system").length, "Windows or background program")}.{" "}
      <span title="Private memory: the part each process uses alone. The rest of memory in use is shared memory, the kernel, drivers and cache, which no single process owns.">
        {bytes(attributed)} private memory in processes, {bytes(rest)} shared or used by Windows itself.
      </span>
    </>
  );
}

function AppRow({ app, selected, max, onSelect }: { app: App; selected: boolean; max: number; onSelect: () => void }) {
  return (
    <button
      onClick={onSelect}
      aria-pressed={selected}
      className={`grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_92px_64px_70px_76px] items-center gap-3 border-b border-line/60 px-4 py-2 text-left ${selected ? "bg-raised" : "hover:bg-hover/40"}`}
    >
      <span className="min-w-0">
        <span className="flex items-center gap-2">
          <span className="truncate">{app.name}</span>
          {app.hung && <Badge tone="alarm">Not responding</Badge>}
          {app.excluded && <Badge>Excluded</Badge>}
          {app.basis === "name" && <BasisBadge basis="name" />}
        </span>
        <span className="t-small block truncate text-faint">
          {plural(app.process_count, "process", "processes")}
          {app.instances.length > 1 && `, ${plural(app.instances.length, "instance")}`}
          {app.kind === "project" ? ", development project" : app.kind === "system" ? ", Windows or background" : ""}
        </span>
      </span>
      <Meter value={app.ram} max={max} color="var(--color-ram)" />
      <span className="text-right">{bytes(app.ram)}</span>
      <span className="text-right">{pct(app.cpu, 1)}</span>
      <span className="text-right text-dim">{app.cpu_sustained == null ? "–" : pct(app.cpu_sustained, 1)}</span>
    </button>
  );
}

function Applications({ focus }: { focus?: string }) {
  const apps = useStore((s) => s.apps);
  const defaultSystem = useStore((s) => s.settings?.apps.show_system ?? false);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Kind>(defaultSystem ? "all" : "app");
  const [sort, setSort] = useState<Sort>("ram");
  const [showExcluded, setShowExcluded] = useState(true);
  const [selected, setSelected] = useState<string | null>(focus ?? null);

  useEffect(() => {
    if (focus) {
      setSelected(focus);
      if (focus.startsWith("project:")) setKind("all");
    }
  }, [focus]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    // A PID names one process exactly, so it is found whatever kind of program it belongs to.
    const byPid = /^\d+$/.test(q);
    return (apps ?? [])
      .filter((a) => byPid || (kind === "all" ? true : kind === "app" ? a.kind !== "system" : a.kind === kind))
      .filter((a) => showExcluded || !a.excluded)
      .filter((a) => !q || a.name.toLowerCase().includes(q) || (a.path ?? "").toLowerCase().includes(q) || a.instances.some((i) => i.members.some((m) => String(m.pid) === q)))
      .sort(order(sort));
  }, [apps, query, kind, sort, showExcluded]);
  const max = rows.reduce((m, a) => Math.max(m, a.ram), 1);
  const picked = apps?.find((a) => a.key === selected) ?? null;

  const list = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search name, path or PID"
          aria-label="Search applications"
          className="h-7 w-56 rounded-[var(--radius-ctl)] bg-raised px-2 placeholder:text-faint"
        />
        <Tabs
          label="Show"
          value={kind}
          onChange={setKind}
          options={[
            ["app", "Apps and projects"],
            ["project", "Projects"],
            ["system", "Windows"],
            ["all", "Everything"],
          ]}
        />
        <label className="flex cursor-pointer items-center gap-1.5 t-small text-dim">
          <input type="checkbox" checked={showExcluded} onChange={(e) => setShowExcluded(e.target.checked)} />
          Show excluded
        </label>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_92px_64px_70px_76px] gap-3 border-b border-line px-4 py-1 t-small text-dim">
        {(
          [
            ["Application", "name"],
            ["", null],
            ["Memory", "ram"],
            ["CPU now", "cpu"],
            ["Last minute", "sustained"],
          ] as [string, Sort | null][]
        ).map(([label, key], i) =>
          key ? (
            <button key={i} onClick={() => setSort(key)} className={`cursor-pointer ${i > 1 ? "text-right" : "text-left"} ${sort === key ? "text-ink" : "hover:text-ink"}`} aria-pressed={sort === key}>
              {label}
              {sort === key ? (key === "name" ? " ↑" : " ↓") : ""}
            </button>
          ) : (
            <span key={i} />
          ),
        )}
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        {!apps && <p className="p-4 text-dim">Grouping processes into applications</p>}
        {apps && !rows.length && <Empty title="Nothing matches">Try another search, or show everything.</Empty>}
        {rows.map((a) => (
          <AppRow key={a.key} app={a} max={max} selected={selected === a.key} onSelect={() => setSelected(a.key)} />
        ))}
      </div>
    </div>
  );

  const inspector = picked ? (
    <AppInspector app={picked} />
  ) : selected ? (
    <Empty title="That application has exited">Choose another from the list.</Empty>
  ) : (
    <Empty title="Choose an application">Its processes, windows, how it was identified, and safe ways to close it appear here.</Empty>
  );

  return <Split id="resources" left={list} initial={440} right={inspector} />;
}

export default function Resources({ focus }: { focus?: string }) {
  useEffect(() => watchApps(), []);
  const [tab, setTab] = useState<"apps" | "processes">("apps");
  return (
    <>
      <PageHeader page="resources" title="Resource manager" summary={<Summary />}>
        <Tabs
          label="View"
          value={tab}
          onChange={setTab}
          options={[
            ["apps", "Applications"],
            ["processes", "Every process"],
          ]}
        />
      </PageHeader>
      {tab === "apps" ? <Applications focus={focus} /> : <ProcessTable />}
    </>
  );
}
