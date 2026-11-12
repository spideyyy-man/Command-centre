import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { attempt, call, navigate, toast, useStore } from "../lib/store";
import { ago, bytes, folderName, plural } from "../lib/format";
import { squarify } from "../lib/treemap";
import type { CachedFolder, FolderView, Item, Part, ScanEvent, StoredBreakdown } from "../lib/types";
import { Badge, Button, Empty, Fact, Meter, PageHeader, Panel, Tabs } from "../components/ui";
import ScanFolders from "../views/ScanFolders";

const partInfo: Record<Part, { label: string; color: string }> = {
  source: { label: "Source", color: "var(--color-disk)" },
  dependencies: { label: "Dependencies", color: "var(--color-net)" },
  build: { label: "Build output", color: "var(--color-cpu)" },
  cache: { label: "Caches", color: "var(--color-ram)" },
  logs: { label: "Logs", color: "var(--color-gpu)" },
  version_control: { label: "Version control", color: "var(--color-sec-settings)" },
};

/** Colour by what a folder usually holds, judged from its name only. */
function tint(item: Item): string {
  const n = item.name.toLowerCase();
  if (!item.is_dir) return "var(--color-faint)";
  if (["node_modules", ".venv", "venv", "vendor", "site-packages"].includes(n)) return "var(--color-net)";
  if (["dist", "build", ".next", "out", "target"].includes(n)) return "var(--color-cpu)";
  if ([".cache", "cache", "__pycache__", ".turbo", "temp", "tmp"].includes(n)) return "var(--color-ram)";
  if (n === ".git") return "var(--color-sec-settings)";
  return "var(--color-disk)";
}

const key = (p: string) => p.replace(/\\+$/, "").toLowerCase();

interface Row {
  item: Item;
  size: number | null;
  cached: CachedFolder | null;
}

function crumbs(path: string): { label: string; path: string }[] {
  const parts = path.replace(/\\+$/, "").split("\\");
  const out: { label: string; path: string }[] = [];
  let acc = "";
  parts.forEach((p, i) => {
    acc = i === 0 ? `${p}\\` : `${acc.replace(/\\+$/, "")}\\${p}`;
    out.push({ label: i === 0 ? p : p, path: acc });
  });
  return out;
}

function Treemap({ rows, onOpen }: { rows: Row[]; onOpen: (r: Row) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const boxes = useMemo(() => squarify(rows, (r) => r.size ?? 0, size.w, size.h), [rows, size]);
  return (
    <div ref={box} className="relative min-h-[320px] flex-1 overflow-hidden rounded-[var(--radius-panel)] border border-line bg-deep">
      {boxes.map((b) => (
        <button
          key={b.item.item.path}
          onClick={() => onOpen(b.item)}
          title={`${b.item.item.name}: ${bytes(b.item.size)}`}
          className="absolute cursor-pointer overflow-hidden border border-deep p-1.5 text-left hover:brightness-125"
          style={{ left: b.x, top: b.y, width: b.w, height: b.h, background: `color-mix(in srgb, ${tint(b.item.item)} 28%, var(--color-panel))` }}
        >
          {b.w > 60 && b.h > 28 && (
            <>
              <span className="block truncate t-small text-ink">{b.item.item.name}</span>
              <span className="block truncate t-small text-dim">{bytes(b.item.size)}</span>
            </>
          )}
        </button>
      ))}
      {!boxes.length && <p className="p-4 text-dim">Nothing here has a measured size yet. Measure this folder to see its layout.</p>}
    </div>
  );
}

function useMeasure(onDone: () => void) {
  const [progress, setProgress] = useState<{ files: number; bytes: number; current: string } | null>(null);
  const [running, setRunning] = useState(false);
  const start = async (path: string) => {
    setRunning(true);
    setProgress(null);
    const ch = new Channel<ScanEvent>();
    ch.onmessage = (m) => {
      if (m.event === "progress") setProgress(m.data);
      else {
        setRunning(false);
        const r = m.data;
        toast(r.cancelled ? "Measurement stopped. Sizes weren't saved." : `Measured ${bytes(r.bytes)} in ${plural(r.files, "file")}${r.denied ? `. ${plural(r.denied, "item")} couldn't be read without administrator rights` : ""}.`, r.cancelled ? "warn" : "ok");
        onDone();
      }
    };
    const r = await attempt("start_scan", { roots: [path], onEvent: ch });
    if (!r.ok) {
      setRunning(false);
      toast(r.error, "alarm");
    }
  };
  return { progress, running, start, stop: () => void call("cancel_scan") };
}

function Explorer({ initial }: { initial: string }) {
  const volumes = useStore((s) => s.volumes);
  const preview = useStore((s) => s.preview);
  const [path, setPath] = useState(initial);
  const [view, setView] = useState<FolderView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"list" | "map">("list");
  const [known, setKnown] = useState<[string, string][]>([]);

  const load = useCallback(async (p: string) => {
    const r = await attempt<FolderView>("list_folder", { path: p });
    if (r.ok) {
      setView(r.value ?? null);
      setError(null);
    } else setError(r.error);
  }, []);
  useEffect(() => {
    if (path) void load(path);
  }, [path, load]);
  useEffect(() => setPath(initial), [initial]);
  useEffect(() => {
    if (!preview) void call<[string, string][]>("known_folders").then((k) => setKnown(k ?? []));
  }, [preview]);
  const measure = useMeasure(() => void load(path));

  const rows: Row[] = useMemo(() => {
    if (!view) return [];
    return view.listing.items
      .map((item) => {
        const cached = item.is_dir ? (view.sizes[key(item.path)] ?? null) : null;
        return { item, cached, size: item.is_dir ? (cached?.bytes ?? null) : item.bytes };
      })
      .sort((a, b) => (b.size ?? -1) - (a.size ?? -1) || a.item.name.localeCompare(b.item.name));
  }, [view]);
  const self = view ? (view.sizes[key(view.listing.path)] ?? null) : null;
  const stale = self && view ? self.scanned_at < view.stale_before : false;
  const parentSize = self?.bytes ?? rows.reduce((t, r) => t + (r.size ?? 0), 0);
  const unmeasured = rows.filter((r) => r.item.is_dir && r.size == null && !r.item.link).length;
  const open = (r: Row) => r.item.is_dir && !r.item.link && setPath(r.item.path);

  const openInExplorer = async () => {
    const r = await attempt("open_folder", { path });
    if (!r.ok) toast(r.error, "alarm");
  };

  return (
    <div className="flex min-h-0 flex-1">
      <nav aria-label="Drives and places" className="scroll-thin w-56 shrink-0 space-y-4 overflow-y-auto border-r border-line p-3 max-[900px]:hidden">
        <div>
          <h2 className="t-small pb-1 text-faint">Drives</h2>
          {volumes?.map((v) => (
            <button key={v.root} onClick={() => setPath(v.root)} className={`block w-full cursor-pointer rounded-[var(--radius-ctl)] px-2 py-1.5 text-left ${key(path).startsWith(key(v.root)) ? "bg-raised" : "hover:bg-panel"}`}>
              <span className="flex justify-between">
                <span>{v.root.slice(0, 2)}</span>
                <span className="t-small text-dim">{bytes(v.free)} free</span>
              </span>
              <span className="block pt-1">
                <Meter value={v.total - v.free} max={v.total} color={(v.total - v.free) / v.total > 0.9 ? "var(--color-alarm)" : "var(--color-disk)"} />
              </span>
            </button>
          ))}
        </div>
        {known.length > 0 && (
          <div>
            <h2 className="t-small pb-1 text-faint">Places</h2>
            {known.map(([label, p]) => (
              <button key={p} onClick={() => setPath(p)} className="block w-full cursor-pointer truncate rounded-[var(--radius-ctl)] px-2 py-1 text-left text-dim hover:bg-panel hover:text-ink" title={p}>
                {label}
              </button>
            ))}
          </div>
        )}
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2">
          <ol className="flex min-w-0 flex-wrap items-center gap-0.5" aria-label="Folder path">
            {crumbs(path).map((c, i, all) => (
              <li key={c.path} className="flex items-center gap-0.5">
                <button onClick={() => setPath(c.path)} className={`cursor-pointer rounded-[2px] px-1 t-path ${i === all.length - 1 ? "text-ink" : "text-dim hover:text-ink"}`}>
                  {c.label}
                </button>
                {i < all.length - 1 && <span className="text-faint">\</span>}
              </li>
            ))}
          </ol>
          <div className="ml-auto flex items-center gap-2">
            <Tabs
              label="Layout"
              value={mode}
              onChange={setMode}
              options={[
                ["list", "List"],
                ["map", "Map"],
              ]}
            />
            {measure.running ? (
              <Button onClick={measure.stop}>Stop measuring</Button>
            ) : (
              <Button variant="primary" disabled={preview} onClick={() => void measure.start(path)}>
                {self ? "Measure again" : "Measure this folder"}
              </Button>
            )}
          </div>
        </div>
        {measure.running && (
          <p className="border-b border-line px-4 py-1.5 t-small text-dim" role="status">
            {measure.progress ? `${plural(measure.progress.files, "file")}, ${bytes(measure.progress.bytes)} so far. Reading ${measure.progress.current}` : "Starting"}
          </p>
        )}
        {error && <p className="px-4 py-3 text-alarm">{error}</p>}
        {view?.listing.denied && <Empty title="Windows didn't allow reading this folder">It may need administrator rights. Nothing was changed.</Empty>}
        {view && !view.listing.denied && (
          <div className="flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col p-4">
              {mode === "map" ? (
                <Treemap rows={rows} onOpen={open} />
              ) : (
                <div className="scroll-thin min-h-0 flex-1 overflow-y-auto rounded-[var(--radius-panel)] border border-line">
                  <div className="sticky top-0 grid grid-cols-[minmax(0,1fr)_84px_120px_96px] gap-3 border-b border-line bg-panel px-3 py-1 t-small text-dim">
                    <span>Name</span>
                    <span className="text-right">Size</span>
                    <span>Share of folder</span>
                    <span className="text-right">Modified</span>
                  </div>
                  {rows.length === 0 && <Empty title="This folder is empty" />}
                  {rows.map((r) => (
                    <button
                      key={r.item.path}
                      onClick={() => open(r)}
                      disabled={!r.item.is_dir || r.item.link}
                      className="grid w-full grid-cols-[minmax(0,1fr)_84px_120px_96px] items-center gap-3 border-b border-line/50 px-3 py-1.5 text-left enabled:cursor-pointer enabled:hover:bg-hover/40"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span aria-hidden className="h-2 w-2 shrink-0 rounded-[1px]" style={{ background: tint(r.item) }} />
                        <span className="truncate">{r.item.name}</span>
                        {r.item.link && <Badge title="A link to another location. Not followed, so nothing is counted twice.">Link</Badge>}
                        {r.item.cloud_only && <Badge title="Stored online only. Not downloaded and not counted.">Online only</Badge>}
                      </span>
                      <span className={`text-right ${r.size == null ? "text-faint" : ""}`}>{r.size == null ? (r.item.is_dir && !r.item.link ? "Not measured" : "–") : bytes(r.size)}</span>
                      <span>{r.size != null && parentSize > 0 ? <Meter value={r.size} max={parentSize} color={tint(r.item)} /> : null}</span>
                      <span className="text-right t-small text-dim">{r.item.modified ? new Date(r.item.modified * 1000).toLocaleDateString() : "–"}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <aside className="scroll-thin w-72 shrink-0 overflow-y-auto border-l border-line p-4 max-[1100px]:hidden">
              <h2 className="t-heading break-words">{folderName(view.listing.path)}</h2>
              <dl className="pt-2 t-small">
                <Fact label="Path" mono>
                  {view.listing.path}
                </Fact>
                <Fact label="Size">{self ? bytes(self.bytes) : "Not measured"}</Fact>
                {self && <Fact label="Contents">{`${plural(self.files, "file")} in ${plural(Math.max(0, self.folders - 1), "folder")}`}</Fact>}
                {self && <Fact label="Newest change">{self.newest ? new Date(self.newest * 1000).toLocaleString() : "–"}</Fact>}
                <Fact label="Measured">
                  {self ? (
                    <>
                      {ago(self.scanned_at)} {stale && <Badge tone="warn">Older than your setting</Badge>}
                    </>
                  ) : (
                    "Never"
                  )}
                </Fact>
                <Fact label="Here">{`${plural(rows.filter((r) => r.item.is_dir).length, "folder")}, ${plural(rows.filter((r) => !r.item.is_dir).length, "file")}`}</Fact>
                {unmeasured > 0 && self && <Fact label="Not measured">{plural(unmeasured, "subfolder")} below the cache size limit or added since</Fact>}
              </dl>
              <div className="flex flex-wrap gap-2 pt-3">
                <Button size="sm" onClick={() => void openInExplorer()}>
                  Open in File Explorer
                </Button>
              </div>
              <h3 className="t-heading pt-4 pb-1">Largest here</h3>
              <ul className="t-small">
                {rows
                  .filter((r) => r.size)
                  .slice(0, 8)
                  .map((r) => (
                    <li key={r.item.path} className="flex justify-between gap-2 py-0.5">
                      <span className="truncate">{r.item.name}</span>
                      <span className="text-dim">{bytes(r.size)}</span>
                    </li>
                  ))}
              </ul>
              <p className="pt-4 t-small text-faint">Read-only. Sizes come from file names and sizes; no file is opened, changed or deleted.</p>
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}

function ProjectStorage() {
  const projects = useStore((s) => s.projects);
  const [stored, setStored] = useState<StoredBreakdown[]>([]);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => setStored((await call<StoredBreakdown[]>("project_storage")) ?? []), []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(async () => {
      if (!(await call<boolean>("measuring"))) {
        setBusy(false);
        void load();
      }
    }, 1500);
    return () => clearInterval(t);
  }, [busy, load]);
  const measure = async (root: string) => {
    const r = await attempt<boolean>("measure_project", { root });
    if (!r.ok) toast(r.error, "alarm");
    else if (!r.value) toast("Another project is being measured. Try again when it finishes.", "warn");
    else setBusy(true);
  };
  const rows = useMemo(() => {
    const map = new Map<string, { root: string; name: string; b?: StoredBreakdown }>();
    for (const s of stored) map.set(s.key, { root: s.breakdown.root, name: folderName(s.breakdown.root), b: s });
    for (const p of projects ?? []) map.set(p.key, { root: p.root, name: p.name, b: map.get(p.key)?.b });
    return [...map.values()].sort((a, b) => (b.b?.breakdown.bytes ?? -1) - (a.b?.breakdown.bytes ?? -1));
  }, [stored, projects]);
  const max = Math.max(1, ...rows.map((r) => r.b?.breakdown.bytes ?? 0));
  return (
    <div className="scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
      <div className="flex flex-wrap gap-3 t-small text-dim">
        {(Object.keys(partInfo) as Part[]).map((p) => (
          <span key={p} className="flex items-center gap-1.5">
            <span aria-hidden className="h-2 w-2 rounded-[1px]" style={{ background: partInfo[p].color }} />
            {partInfo[p].label}
          </span>
        ))}
      </div>
      {rows.length === 0 && (
        <Panel>
          <Empty title="No projects yet">Running projects appear here, and are measured automatically if that's on in Settings.</Empty>
        </Panel>
      )}
      {rows.map((r) => {
        const b = r.b?.breakdown;
        return (
          <Panel
            key={r.root}
            title={r.name}
            action={
              <>
                {r.b && <span className="t-small text-faint">measured {ago(r.b.scanned_at)}</span>}
                <Button size="sm" onClick={() => void measure(r.root)} disabled={busy}>
                  {busy ? "Measuring" : r.b ? "Measure again" : "Measure"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => navigate("storage", r.root)}>
                  Browse
                </Button>
              </>
            }
          >
            <div className="space-y-2 px-3.5 py-3">
              <p className="t-path truncate text-faint">{r.root}</p>
              {b ? (
                <>
                  <div className="flex h-3 overflow-hidden rounded-[2px] bg-raised" style={{ width: `${Math.max(8, (b.bytes / max) * 100)}%` }} role="img" aria-label={`${bytes(b.bytes)} in total`}>
                    {b.parts.map(([p, v]) => (
                      <span key={p} title={`${partInfo[p].label}: ${bytes(v)}`} style={{ width: `${(v / b.bytes) * 100}%`, background: partInfo[p].color }} />
                    ))}
                  </div>
                  <p>
                    {bytes(b.bytes)} in {plural(b.files, "file")}.{" "}
                    <span className="text-dim">{b.parts.map(([p, v]) => `${partInfo[p].label} ${bytes(v)}`).join(", ")}</span>
                  </p>
                  {b.largest.length > 0 && (
                    <ul className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-x-6 t-small">
                      {b.largest.slice(0, 6).map((e) => (
                        <li key={e.path} className="flex justify-between gap-2">
                          <button className="cursor-pointer truncate t-path text-dim hover:text-ink" onClick={() => navigate("storage", e.path)} title={e.path}>
                            {e.path.slice(r.root.length + 1) || folderName(e.path)}
                          </button>
                          <span>{bytes(e.bytes)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              ) : (
                <p className="text-dim">Not measured yet.</p>
              )}
            </div>
          </Panel>
        );
      })}
      <p className="t-small text-faint">Project storage is what the folder takes on disk. It is separate from the memory and CPU its processes use.</p>
    </div>
  );
}

export default function StorageExplorer({ focus }: { focus?: string }) {
  const volumes = useStore((s) => s.volumes);
  const [tab, setTab] = useState<"explore" | "projects" | "scan">("explore");
  const initial = focus ?? volumes?.[0]?.root ?? "C:\\";
  useEffect(() => {
    if (focus) setTab("explore");
  }, [focus]);
  const used = volumes?.reduce((t, v) => t + v.total - v.free, 0) ?? 0;
  const total = volumes?.reduce((t, v) => t + v.total, 0) ?? 0;
  return (
    <>
      <PageHeader page="storage" title="Storage explorer" summary={volumes ? `${bytes(used)} used of ${bytes(total)} across ${plural(volumes.length, "drive")}.` : "Reading drives"}>
        <Tabs
          label="View"
          value={tab}
          onChange={setTab}
          options={[
            ["explore", "Folders"],
            ["projects", "Projects"],
            ["scan", "Scan report"],
          ]}
        />
      </PageHeader>
      {tab === "explore" && <Explorer initial={initial} />}
      {tab === "projects" && <ProjectStorage />}
      {tab === "scan" && <ScanFolders />}
    </>
  );
}
