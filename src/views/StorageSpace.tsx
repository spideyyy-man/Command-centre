import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { attempt, call, toast, useStore } from "../lib/store";
import { ago, bytes, folderName, plural } from "../lib/format";
import type { FolderView, ScanEvent, Volume } from "../lib/types";
import { categoryInfo, categoryTotals, crumbs, pathKey, rowsOf, tint, weightOf, type Row } from "../lib/storage";
import { Badge, Button, Empty, Fact, Meter } from "../components/ui";
import { cssColor, webglAvailable } from "../three/kit";
import { createSpace, type NodeSpec, type Space } from "../three/storageSpace";

const MAX_OBJECTS = 30;
const ROOT = "@root";
const DRIVES = "@drives";

/** Measures a folder tree in the background with progress; never reads file contents. */
export function useMeasure(onDone: () => void) {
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

// One directory read per folder, kept briefly: hovering shows a folder's contents without measuring anything.
const listings = new Map<string, { at: number; view: FolderView | null; error: string | null }>();
async function listFolder(path: string, fresh = false): Promise<{ view: FolderView | null; error: string | null }> {
  const hit = listings.get(pathKey(path));
  if (hit && !fresh && Date.now() - hit.at < 30_000) return hit;
  const r = await attempt<FolderView>("list_folder", { path });
  const v = { at: Date.now(), view: r.ok ? (r.value ?? null) : null, error: r.ok ? null : r.error };
  listings.set(pathKey(path), v);
  if (listings.size > 200) listings.delete(listings.keys().next().value!);
  return v;
}

function useListing(path: string | null) {
  const [state, setState] = useState<{ path: string; view: FolderView | null; error: string | null } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    const t = setTimeout(() => void listFolder(path).then((v) => live && setState({ path, ...v })), 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [path, tick]);
  return { data: state && state.path === path ? state : null, refresh: () => setTick((t) => t + 1) };
}

const driveName = (v: Volume) => `${v.root.slice(0, 2)} drive`;

function volumeNodes(volumes: Volume[]): NodeSpec[] {
  return volumes.map((v) => ({
    id: v.root,
    kind: "drive",
    label: driveName(v),
    sub: `${bytes(v.free)} free of ${bytes(v.total)}`,
    color: cssColor("--color-disk"),
    weight: weightOf(v.total - v.free),
    enterable: true,
    usage: (v.total - v.free) / v.total,
  }));
}

function folderNodes(view: FolderView | null, error: string | null): NodeSpec[] {
  if (error) return [{ id: "note:error", kind: "note", label: "Couldn't open", sub: error.slice(0, 60), color: cssColor("--color-alarm"), weight: 0, enterable: false }];
  if (!view) return [];
  if (view.listing.denied) return [{ id: "note:denied", kind: "note", label: "Access denied", sub: "Windows didn't allow reading this folder", color: cssColor("--color-warn"), weight: 0, enterable: false }];
  const rows = rowsOf(view);
  if (!rows.length) return [{ id: "note:empty", kind: "note", label: "Empty folder", sub: "Nothing inside", color: cssColor("--color-faint"), weight: 0, enterable: false }];
  const shown = rows.slice(0, MAX_OBJECTS);
  const nodes: NodeSpec[] = shown.map((r) => ({
    id: r.item.path,
    kind: r.item.is_dir ? "folder" : "file",
    label: r.item.name,
    sub: r.item.link ? "Link, not followed" : r.item.cloud_only ? "Online only" : r.size == null ? (r.item.is_dir ? "Not measured" : "–") : bytes(r.size),
    color: cssColor(tint(r.item).slice(4, -1)),
    weight: weightOf(r.size),
    enterable: r.item.is_dir && !r.item.link,
  }));
  if (rows.length > MAX_OBJECTS) {
    const rest = rows.slice(MAX_OBJECTS);
    const known = rest.reduce((t, r) => t + (r.size ?? 0), 0);
    nodes.push({ id: `more:${view.listing.path}`, kind: "more", label: `${rest.length} more`, sub: known ? `${bytes(known)} measured` : "Smaller or unmeasured", color: cssColor("--color-faint"), weight: 0, enterable: false });
  }
  return nodes;
}

function UsageRow({ v }: { v: Volume }) {
  const used = v.total - v.free;
  return (
    <li className="py-1.5">
      <div className="flex justify-between gap-3">
        <span>
          {driveName(v)} <span className="text-faint">{v.filesystem}</span>
        </span>
        <span className="text-dim">
          {bytes(used)} used, {bytes(v.free)} free of {bytes(v.total)}
        </span>
      </div>
      <div className="pt-1">
        <Meter value={used} max={v.total} color={used / v.total > 0.9 ? "var(--color-alarm)" : "var(--color-disk)"} label={`${Math.round((used / v.total) * 100)}% used`} />
      </div>
    </li>
  );
}

function PcDetails({ volumes }: { volumes: Volume[] }) {
  const total = volumes.reduce((t, v) => t + v.total, 0);
  const free = volumes.reduce((t, v) => t + v.free, 0);
  return (
    <>
      <p className="t-small text-faint">This PC</p>
      <h2 className="t-title">{plural(volumes.length, "drive")}</h2>
      <div className="grid grid-cols-3 gap-3 pt-3">
        <Stat label="Capacity" value={bytes(total)} />
        <Stat label="Used" value={bytes(total - free)} color="var(--color-disk)" />
        <Stat label="Free" value={bytes(free)} />
      </div>
      <ul className="pt-3">
        {volumes.map((v) => (
          <UsageRow key={v.root} v={v} />
        ))}
      </ul>
      <p className="pt-3 t-small text-faint">Capacity and free space come from Windows for each drive. Drive health isn't read: that needs the drive's own tools or administrator rights.</p>
    </>
  );
}

function Stat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div>
      <div className="t-small text-faint">{label}</div>
      <div className="t-readout" style={{ color }}>
        {value}
      </div>
    </div>
  );
}

function FolderDetails({ path, volume, measuring, onMeasure }: { path: string; volume?: Volume; measuring: boolean; onMeasure: (p: string) => void }) {
  const { data } = useListing(path);
  const view = data?.view ?? null;
  const rows = useMemo(() => rowsOf(view), [view]);
  const self = view ? (view.sizes[pathKey(view.listing.path)] ?? null) : null;
  const stale = self && view ? self.scanned_at < view.stale_before : false;
  const cats = useMemo(() => categoryTotals(rows), [rows]);
  const catTotal = cats.parts.reduce((t, [, v]) => t + v, 0);
  const folders = rows.filter((r) => r.item.is_dir);
  const files = rows.filter((r) => !r.item.is_dir);
  return (
    <>
      <p className="t-small text-faint">{volume ? "Drive" : "Folder"}</p>
      <h2 className="t-title break-words">{volume ? driveName(volume) : folderName(path)}</h2>
      <p className="t-path break-all text-faint">{path}</p>
      {volume && (
        <ul className="pt-2">
          <UsageRow v={volume} />
        </ul>
      )}
      <div className="grid grid-cols-3 gap-3 pt-3">
        <Stat label={volume ? "Measured contents" : "Size"} value={self ? bytes(self.bytes) : "Not measured"} color="var(--color-disk)" />
        <Stat label="Folders here" value={view ? String(folders.length) : "–"} />
        <Stat label="Files here" value={view ? String(files.length) : "–"} />
      </div>
      <dl className="pt-2 t-small">
        <Fact label="Measured">
          {self ? (
            <>
              {ago(self.scanned_at)}, {plural(self.files, "file")} in total {stale && <Badge tone="warn">Older than your setting</Badge>}
            </>
          ) : (
            "Never, or below the cache size limit"
          )}
        </Fact>
        {view?.listing.denied && <Fact label="Access">Windows didn't allow reading it. Nothing was changed.</Fact>}
        {!!view?.listing.unreadable && <Fact label="Unreadable">{plural(view.listing.unreadable, "entry", "entries")} couldn't be read</Fact>}
      </dl>
      <div className="flex flex-wrap gap-2 pt-2">
        <Button size="sm" variant="primary" disabled={measuring} onClick={() => onMeasure(path)}>
          {measuring ? "Measuring" : self ? "Measure again" : "Measure"}
        </Button>
        <Button size="sm" onClick={() => void attempt("open_folder", { path }).then((r) => !r.ok && toast(r.error, "alarm"))}>
          Open in File Explorer
        </Button>
      </div>
      {catTotal > 0 && (
        <section className="pt-4">
          <h3 className="t-heading pb-1">By kind, from names</h3>
          <div className="flex h-2.5 overflow-hidden rounded-[2px] bg-raised" role="img" aria-label="Measured contents by kind">
            {cats.parts.map(([c, v]) => (
              <span key={c} title={`${categoryInfo[c].label}: ${bytes(v)}`} style={{ width: `${(v / catTotal) * 100}%`, background: categoryInfo[c].color }} />
            ))}
          </div>
          <ul className="flex flex-wrap gap-x-4 gap-y-0.5 pt-1.5 t-small text-dim">
            {cats.parts.map(([c, v]) => (
              <li key={c} className="flex items-center gap-1.5">
                <span aria-hidden className="h-2 w-2 rounded-[1px]" style={{ background: categoryInfo[c].color }} />
                {categoryInfo[c].label} {bytes(v)}
              </li>
            ))}
          </ul>
          {cats.unmeasured > 0 && <p className="t-small text-faint">{plural(cats.unmeasured, "folder")} here not measured yet.</p>}
        </section>
      )}
      <div className="grid gap-4 pt-4 sm:grid-cols-2">
        <Largest title="Largest folders" rows={folders} />
        <Largest title="Largest files" rows={files} />
      </div>
    </>
  );
}

function Largest({ title, rows }: { title: string; rows: Row[] }) {
  const sized = rows.filter((r) => r.size);
  return (
    <section>
      <h3 className="t-heading pb-1">{title}</h3>
      {sized.length ? (
        <ul className="t-small">
          {sized.slice(0, 6).map((r) => (
            <li key={r.item.path} className="flex justify-between gap-2 py-0.5">
              <span className="truncate">{r.item.name}</span>
              <span className="text-dim">{bytes(r.size)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="t-small text-faint">None measured here.</p>
      )}
    </section>
  );
}

function FileDetails({ row }: { row: Row }) {
  const ext = row.item.name.includes(".") ? row.item.name.split(".").pop()!.toUpperCase() : "None";
  return (
    <>
      <p className="t-small text-faint">File</p>
      <h2 className="t-title break-words">{row.item.name}</h2>
      <div className="grid grid-cols-2 gap-3 pt-3">
        <Stat label="Size" value={row.item.cloud_only ? "Online only" : bytes(row.item.bytes)} />
        <Stat label="Type" value={ext} />
      </div>
      <dl className="pt-3 t-small">
        <Fact label="Path" mono>
          {row.item.path}
        </Fact>
        <Fact label="Modified">{row.item.modified ? new Date(row.item.modified * 1000).toLocaleString() : "–"}</Fact>
        {row.item.link && <Fact label="Link">Points elsewhere. Not followed, so nothing is counted twice.</Fact>}
        {row.item.cloud_only && <Fact label="Cloud">Stored online only. Not downloaded and not counted.</Fact>}
      </dl>
      <p className="pt-3 t-small text-faint">Only the file's name, size and date are read, never its contents.</p>
    </>
  );
}

export default function StorageSpace({ initial, onAnalyze }: { initial: string | null; onAnalyze: (path: string) => void }) {
  const volumes = useStore((s) => s.volumes);
  const settings = useStore((s) => s.settings);
  const reduced = useStore((s) => s.reducedMotion);
  const host = useRef<HTMLDivElement>(null);
  const space = useRef<Space | null>(null);
  const quality = settings?.appearance.quality_3d ?? "high";
  const fpsCap = settings?.performance.fps_cap ?? 60;
  const [failed, setFailed] = useState(false);
  const use3d = useMemo(() => quality !== "off" && !failed && webglAvailable(), [quality, failed]);

  // The trail of levels: This PC, its drives, then folder paths.
  const [trail, setTrail] = useState<string[]>(() => {
    if (!initial) return [ROOT];
    return [ROOT, DRIVES, ...crumbs(initial).map((c) => c.path)];
  });
  const level = trail[trail.length - 1];
  const folder = level === ROOT || level === DRIVES ? null : level;
  const listing = useListing(folder);
  const [focus, setFocus] = useState<string | null>(null);
  const [panel, setPanel] = useState(false);
  const [sceneVersion, setSceneVersion] = useState(0);
  const pending = useRef<{ dir: "in" | "out" | "none"; anchor: string | null; focus: string | null }>({ dir: "none", anchor: null, focus: null });
  const measure = useMeasure(() => {
    listings.clear();
    listing.refresh();
  });

  const nodes: NodeSpec[] | null = useMemo(() => {
    if (level === ROOT) {
      if (!volumes) return null;
      const total = volumes.reduce((t, v) => t + v.total, 0);
      const free = volumes.reduce((t, v) => t + v.free, 0);
      return [{ id: ROOT, kind: "pc", label: "This PC", sub: `${bytes(total - free)} used of ${bytes(total)}`, color: cssColor("--color-sec-storage"), weight: 1, enterable: true, usage: (total - free) / total }];
    }
    if (level === DRIVES) return volumes ? volumeNodes(volumes) : null;
    return listing.data ? folderNodes(listing.data.view, listing.data.error) : null;
  }, [level, volumes, listing.data]);

  const rows = useMemo(() => rowsOf(listing.data?.view ?? null), [listing.data]);

  useEffect(() => {
    if (!use3d || !host.current) return;
    let s: Space;
    try {
      s = createSpace(host.current, {
        quality: quality === "low" ? "low" : "high",
        fpsCap,
        reducedMotion: reduced,
        background: cssColor("--color-deep"),
        line: cssColor("--color-line-strong"),
        ink: cssColor("--color-ink"),
        dim: cssColor("--color-dim"),
        faint: cssColor("--color-faint"),
        onHover: (id) => {
          setFocus(id);
          setPanel(true);
        },
        onPick: (id) => enterRef.current(id),
      });
    } catch {
      setFailed(true);
      return;
    }
    space.current = s;
    pending.current = { dir: "none", anchor: null, focus: pending.current.focus };
    shownKey.current = "";
    setSceneVersion((v) => v + 1);
    return () => {
      s.dispose();
      space.current = null;
    };
  }, [use3d, quality, fpsCap, reduced]);

  // Each new level is handed to the scene once its directory read is done, with the motion that led to it.
  const shownKey = useRef("");
  useEffect(() => {
    if (!nodes || !space.current) return;
    const k = `${level}|${nodes.map((n) => n.id + n.sub).join(",")}`;
    if (k === shownKey.current) return;
    const sameLevel = shownKey.current.startsWith(`${level}|`);
    shownKey.current = k;
    const p = pending.current;
    space.current.show(nodes, sameLevel ? "none" : p.dir, p.anchor);
    pending.current = { dir: "none", anchor: null, focus: null };
    if (!sameLevel) setFocus(p.focus);
  }, [nodes, level, sceneVersion]);

  useEffect(() => space.current?.setFocus(focus), [focus, sceneVersion]);
  useEffect(() => space.current?.setPanel(panel), [panel, sceneVersion]);

  const enter = useCallback(
    (id: string) => {
      const n = nodes?.find((x) => x.id === id);
      if (!n) return;
      if (n.kind === "more") {
        onAnalyze(folder ?? "");
        return;
      }
      if (!n.enterable) {
        setFocus(id);
        setPanel(true);
        return;
      }
      pending.current = { dir: "in", anchor: id, focus: null };
      setTrail((t) => [...t, id === ROOT ? DRIVES : id]);
      setFocus(null);
    },
    [nodes, folder, onAnalyze],
  );
  const enterRef = useRef(enter);
  enterRef.current = enter;

  const goTo = useCallback(
    (index: number) => {
      if (index >= trail.length - 1 || index < 0) return;
      pending.current = { dir: "out", anchor: null, focus: trail[index + 1] === DRIVES ? ROOT : trail[index + 1] };
      setTrail(trail.slice(0, index + 1));
    },
    [trail],
  );
  const up = useCallback(() => goTo(trail.length - 2), [goTo, trail.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))) return;
      if (document.querySelector("dialog[open]")) return;
      const list = nodes ?? [];
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        if (!list.length) return;
        const i = list.findIndex((n) => n.id === focus);
        const next = i < 0 ? 0 : (i + (e.key === "ArrowRight" ? 1 : list.length - 1)) % list.length;
        setFocus(list[next].id);
        setPanel(true);
      } else if (e.key === "Enter" && focus && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        enter(focus);
      } else if (e.key === "Backspace") {
        e.preventDefault();
        up();
      } else if (e.key === "Escape") {
        if (panel) setPanel(false);
        else up();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nodes, focus, enter, up, panel]);

  const focusNode = nodes?.find((n) => n.id === focus) ?? null;
  const focusRow = focusNode && folder ? rows.find((r) => r.item.path === focusNode.id) : undefined;
  const label = (t: string) => (t === ROOT ? "This PC" : t === DRIVES ? "Drives" : (crumbs(t).pop()?.label ?? t));

  const details = (() => {
    const target = focusNode ?? null;
    if (!volumes) return <p className="text-dim">Reading drives</p>;
    if (!target) {
      if (level === ROOT || level === DRIVES) return <PcDetails volumes={volumes} />;
      return <FolderDetails path={level} volume={volumes.find((v) => pathKey(v.root) === pathKey(level))} measuring={measure.running} onMeasure={(p) => void measure.start(p)} />;
    }
    if (target.kind === "pc") return <PcDetails volumes={volumes} />;
    if (target.kind === "drive")
      return <FolderDetails path={target.id} volume={volumes.find((v) => v.root === target.id)} measuring={measure.running} onMeasure={(p) => void measure.start(p)} />;
    if (target.kind === "folder") return <FolderDetails path={target.id} measuring={measure.running} onMeasure={(p) => void measure.start(p)} />;
    if (target.kind === "file" && focusRow) return <FileDetails row={focusRow} />;
    if (target.kind === "more")
      return (
        <>
          <h2 className="t-title">{target.label}</h2>
          <p className="pt-1 text-dim">Only the {MAX_OBJECTS} largest entries are placed in the space. The rest are listed in the analysis view.</p>
          <Button className="mt-3" onClick={() => onAnalyze(folder ?? "")}>
            Show every entry
          </Button>
        </>
      );
    return (
      <>
        <h2 className="t-title">{target.label}</h2>
        <p className="pt-1 text-dim">{target.sub}</p>
      </>
    );
  })();

  if (!use3d)
    return (
      <div className="grid flex-1 place-items-center p-8">
        <Empty title="The spatial view needs 3D">3D is off in Settings or this PC's graphics couldn't start it. The list and map show the same folders.</Empty>
      </div>
    );

  return (
    <div ref={host} className="relative min-h-0 flex-1 overflow-hidden bg-deep">
      <nav aria-label="Where you are" className="absolute top-3 left-4 z-10 flex max-w-[calc(40%-24px)] flex-wrap items-center gap-1 rounded-[var(--radius-panel)] border border-line bg-deep/80 px-2 py-1 backdrop-blur-sm" style={{ maxWidth: panel ? "calc(40% - 24px)" : "calc(100% - 32px)" }}>
        <Button size="sm" variant="ghost" disabled={trail.length < 2} onClick={up} title="Back out to the parent (Backspace)">
          ← Out
        </Button>
        <ol className="flex flex-wrap items-center gap-0.5">
          {trail.map((t, i) => (
            <li key={t} className="flex items-center gap-0.5">
              {i > 0 && <span className="text-faint">›</span>}
              <button onClick={() => goTo(i)} disabled={i === trail.length - 1} className={`cursor-pointer rounded-[2px] px-1 ${i === trail.length - 1 ? "text-ink" : "text-dim hover:text-ink"}`}>
                {label(t)}
              </button>
            </li>
          ))}
        </ol>
      </nav>

      {measure.running && (
        <p role="status" className="absolute bottom-14 left-4 z-10 max-w-[38%] rounded-[var(--radius-ctl)] bg-deep/85 px-2 py-1 t-small text-dim">
          {measure.progress ? `${plural(measure.progress.files, "file")}, ${bytes(measure.progress.bytes)} so far` : "Starting to measure"}
          <button className="ml-2 cursor-pointer text-ink hover:underline" onClick={measure.stop}>
            Stop
          </button>
        </p>
      )}

      <p className="pointer-events-none absolute bottom-4 left-4 z-10 max-w-[38%] t-small text-faint" style={{ maxWidth: panel ? "38%" : "70%" }}>
        {focusNode ? `${focusNode.label}: ${focusNode.enterable ? "click or press Enter to go in" : focusNode.kind === "more" ? "open the full list" : "can't be entered"}. ` : ""}← → choose, Backspace goes out. Thickness hints at size on a log scale; exact sizes are in the panel.
      </p>
      <span className="sr-only" aria-live="polite">
        {focusNode ? `${focusNode.label}, ${focusNode.sub}` : `${label(level)}, ${nodes ? plural(nodes.length, "object") : "loading"}`}
      </span>

      {panel && (
        <aside aria-label="Details" className="scroll-thin drawer-enter absolute inset-y-0 right-0 z-20 w-[60%] overflow-y-auto border-l border-line bg-panel/95 p-6 backdrop-blur-sm">
          <div className="flex justify-end gap-2 pb-2">
            {folder && (
              <Button size="sm" variant="ghost" onClick={() => onAnalyze(folder)}>
                List and map
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setPanel(false)} title="Close (Esc)">
              Close details
            </Button>
          </div>
          {details}
          <p className="pt-5 t-small text-faint">Read-only. Sizes come from file names and sizes; no file is opened, changed or deleted.</p>
        </aside>
      )}
      {!nodes && <p className="absolute inset-0 grid place-items-center text-dim">Opening {label(level)}</p>}
    </div>
  );
}
