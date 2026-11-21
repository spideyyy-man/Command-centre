import { useEffect, useRef, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { attempt, call, toast, useStore } from "../lib/store";
import { bytes } from "../lib/format";
import { tailOfPath } from "../lib/gaps";
import type { Entry, ScanEvent, ScanReport } from "../lib/types";
import { Glyph } from "../components/ui";

function Bar({ value, max, color }: { value: number; max: number; color: string }) {
  return (
    <div className="mt-0.5 h-1 bg-raised">
      <div className="h-1" style={{ width: `${max ? (value / max) * 100 : 0}%`, background: color }} />
    </div>
  );
}

function Ranked({ title, rows, mono }: { title: string; rows: Entry[]; mono?: boolean }) {
  const max = rows[0]?.bytes ?? 0;
  return (
    <section className="bg-panel p-3">
      <h2 className="pb-1 font-medium">{title}</h2>
      {rows.length === 0 && <p className="text-dim">Nothing found.</p>}
      {rows.map((e) => (
        <div key={e.path} className="py-1">
          <div className="flex justify-between gap-3">
            <span className={`truncate ${mono ? "font-mono text-[11px] text-dim" : ""}`} title={e.path}>{mono ? tailOfPath(e.path, 3) : e.path}</span>
            <span className="shrink-0">{bytes(e.bytes)}</span>
          </div>
          <Bar value={e.bytes} max={max} color="var(--color-disk)" />
        </div>
      ))}
    </section>
  );
}

function Drives() {
  const volumes = useStore((s) => s.volumes);
  const read = useStore((s) => s.frame?.system.disk_read_bps.value);
  const write = useStore((s) => s.frame?.system.disk_write_bps.value);
  return (
    <section className="border-b border-line px-3 py-2">
      <div className="flex items-baseline justify-between pb-1">
        <h2 className="font-medium">Drives</h2>
        <span className="text-dim">Physical disk activity: read {bytes(read)}/s, write {bytes(write)}/s</span>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-x-6 gap-y-2">
        {volumes?.map((v) => {
          const used = v.total - v.free;
          const pct = (used / v.total) * 100;
          return (
            <div key={v.root}>
              <div className="flex justify-between">
                <span>{v.root.slice(0, 2)} <span className="text-dim">{v.filesystem}</span></span>
                <span className="text-dim">{bytes(used)} used of {bytes(v.total)}, {bytes(v.free)} free ({(100 - pct).toFixed(0)}%)</span>
              </div>
              <Bar value={used} max={v.total} color={pct > 90 ? "var(--color-alarm)" : "var(--color-disk)"} />
            </div>
          );
        })}
      </div>
    </section>
  );
}

export default function Storage() {
  const preview = useStore((s) => s.preview);
  const [known, setKnown] = useState<[string, string][]>([]);
  const [roots, setRoots] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [progress, setProgress] = useState<{ files: number; bytes: number; current: string } | null>(null);
  const [report, setReport] = useState<ScanReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const channel = useRef<Channel<ScanEvent> | null>(null);

  useEffect(() => {
    if (!preview) void call<[string, string][]>("known_folders").then((k) => setKnown(k ?? []));
  }, [preview]);

  const add = (path: string) => {
    const p = path.trim().replace(/^"|"$/g, "");
    if (p) setRoots((r) => (r.includes(p) ? r : [...r, p]));
    setDraft("");
  };

  const start = async () => {
    setReport(null);
    setProgress(null);
    setScanning(true);
    const ch = new Channel<ScanEvent>();
    ch.onmessage = (m) => {
      if (m.event === "progress") setProgress(m.data);
      else {
        setReport(m.data);
        setScanning(false);
      }
    };
    channel.current = ch;
    // A refused or failed start must not leave the page stuck in "scanning".
    const r = await attempt("start_scan", { roots, onEvent: ch });
    if (!r.ok) {
      setScanning(false);
      toast(r.error, "alarm");
    }
  };

  return (
    <>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <Drives />
        <section className="border-b border-line px-3 py-2">
          <h2 className="font-medium">Scan folders</h2>
          <p className="pb-2 text-dim">Only the folders listed here are read. The scan looks at file names and sizes, not contents, and never changes or deletes anything.</p>
          <div className="flex flex-wrap gap-1.5 pb-2">
            {known.map(([label, path]) => (
              <button key={path} onClick={() => add(path)} disabled={roots.includes(path)} title={path} className="cursor-pointer bg-raised px-2 py-1 disabled:opacity-40">
                Add {label}
              </button>
            ))}
          </div>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              add(draft);
            }}
          >
            <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Folder path, for example D:\Projects" aria-label="Folder to scan" className="w-96 max-w-full bg-raised px-2 py-1 font-mono text-[12px] placeholder:font-sans placeholder:text-dim" />
            <button type="submit" disabled={!draft.trim()} className="cursor-pointer bg-raised px-2 py-1 disabled:opacity-40">Add folder</button>
          </form>
          {roots.length > 0 && (
            <ul className="pt-2">
              {roots.map((r) => (
                <li key={r} className="flex items-center gap-2 py-0.5">
                  <button aria-label={`Remove ${r} from the list`} onClick={() => setRoots((all) => all.filter((x) => x !== r))} disabled={scanning} className="grid size-5 cursor-pointer place-items-center text-dim hover:text-ink"><Glyph name="close" size={12} /></button>
                  <span className="font-mono text-[12px]">{r}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-center gap-3 pt-2">
            {!scanning ? (
              <button onClick={start} disabled={!roots.length || preview} className="cursor-pointer bg-disk px-3 py-1.5 font-medium text-ground disabled:opacity-40">Start scan</button>
            ) : (
              <button onClick={() => call("cancel_scan")} className="cursor-pointer bg-raised px-3 py-1.5">Stop scan</button>
            )}
            {scanning && progress && <span className="truncate text-dim" title={progress.current}>{progress.files.toLocaleString()} files, {bytes(progress.bytes)}. Reading {progress.current}</span>}
            {scanning && !progress && <span className="text-dim">Starting</span>}
          </div>
        </section>
        {report && (
          <div className="p-2">
            <p className="px-1 pb-2 text-dim">
              {report.cancelled ? "Scan stopped early, so these totals are partial. " : ""}
              {bytes(report.bytes)} in {report.files.toLocaleString()} files and {report.folders.toLocaleString()} folders, read in {(report.elapsed_ms / 1000).toFixed(1)} s. About {bytes(report.on_disk_estimate)} on disk (estimate).
              {report.denied > 0 && ` ${report.denied.toLocaleString()} items could not be read without administrator rights.`}
              {report.links_skipped > 0 && ` ${report.links_skipped.toLocaleString()} links were skipped so nothing is counted twice.`}
              {report.cloud_only_files > 0 && ` ${report.cloud_only_files.toLocaleString()} cloud-only files (${bytes(report.cloud_only_bytes)}) are not on this PC and were not counted.`}
              {report.invalid_roots.length > 0 && ` Not found: ${report.invalid_roots.join(", ")}.`}
            </p>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(360px,1fr))] gap-2">
              <Ranked title="Chosen folders" rows={[...report.roots].sort((a, b) => b.bytes - a.bytes)} mono />
              <Ranked title="By type (these can overlap)" rows={report.categories} />
              <Ranked title="Largest folders" rows={report.largest_folders} mono />
              <Ranked title="Largest files" rows={report.largest_files} mono />
            </div>
          </div>
        )}
      </div>
    </>
  );
}
