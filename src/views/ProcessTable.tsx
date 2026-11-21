import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { attempt, pathOf, toast, useStore, watchProcesses } from "../lib/store";
import { bytes, fileTime, pct, rate } from "../lib/format";
import { buildRows, keyOf, type Mode, type Row, type SortKey } from "../lib/processes";
import type { ProcessDetails, ProcessRow } from "../lib/types";
import { Split } from "../components/Split";
import { ConfirmDialog, Glyph } from "../components/ui";

const GRID = "minmax(220px,1.5fr) 62px 62px 62px 86px 56px 90px 56px minmax(180px,2fr) 158px 78px";
const HEAVY_CPU = 25;
const HEAVY_RAM = 1024 ** 3;

const columns: { label: string; sort?: SortKey; right?: boolean; title?: string }[] = [
  { label: "Name", sort: "name" },
  { label: "PID", sort: "pid", right: true },
  { label: "Parent", sort: "parent", right: true },
  { label: "CPU", sort: "cpu", right: true, title: "Share of total CPU time" },
  { label: "Memory", sort: "ram", right: true, title: "Private memory: the part only this process uses" },
  { label: "GPU", sort: "gpu", right: true },
  { label: "I/O", sort: "io", right: true, title: "All file and device reads and writes, which can include more than disk" },
  { label: "Conns", sort: "net", right: true, title: "Open TCP connections. Bytes per process need administrator mode" },
  { label: "Path" },
  { label: "Started", sort: "start" },
  { label: "Status" },
];

function heat(value: number, max: number, color: string) {
  const a = Math.round(Math.min(value / max, 1) * 70);
  return a < 4 ? undefined : { background: `color-mix(in srgb, ${color} ${a}%, transparent)` };
}

function TableRow({ row, selected, onSelect, onToggle }: { row: Row; selected: boolean; onSelect: () => void; onToggle: () => void }) {
  const p = row.process;
  const heavy = (p.cpu ?? 0) >= HEAVY_CPU || p.ram >= HEAVY_RAM;
  const path = row.isGroup ? "" : pathOf(p.pid, p.start);
  return (
    <div
      role="row"
      aria-selected={selected}
      tabIndex={row.isGroup ? undefined : 0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onSelect();
        }
      }}
      className={`grid h-full cursor-default items-center gap-x-2 px-3 ${selected ? "bg-raised" : "hover:bg-panel"}`}
      style={{ gridTemplateColumns: GRID }}
    >
      <span className="flex min-w-0 items-center" style={{ paddingLeft: row.depth * 14 }}>
        {row.hasChildren ? (
          <button
            aria-label={row.expanded ? `Collapse ${p.name}` : `Expand ${p.name}`}
            aria-expanded={row.expanded}
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
            className="w-4 shrink-0 cursor-pointer text-dim hover:text-ink"
          >
            <Glyph name={row.expanded ? "down" : "right"} size={12} />
          </button>
        ) : (
          <span className="w-4 shrink-0" />
        )}
        <span className="truncate">{p.name}</span>
        {row.count > 1 && <span className="ml-1.5 shrink-0 text-dim">{row.count}</span>}
        {heavy && <span className="ml-1.5 h-1.5 w-1.5 shrink-0 bg-alarm" title="Heavy resource use" />}
      </span>
      <span className="text-right text-dim">{row.isGroup ? "" : p.pid}</span>
      <span className="text-right text-dim">{row.isGroup ? "" : p.parent ?? "–"}</span>
      <span className="text-right" style={heat(p.cpu ?? 0, 40, "var(--color-cpu)")}>{pct(p.cpu, 1)}</span>
      <span className="text-right" style={heat(p.ram, 2 * 1024 ** 3, "var(--color-ram)")}>{bytes(p.ram)}</span>
      <span className="text-right" style={heat(p.gpu ?? 0, 60, "var(--color-gpu)")}>{pct(p.gpu)}</span>
      <span className="text-right text-dim">{p.read == null || p.write == null ? "–" : rate(p.read + p.write)}</span>
      <span className="text-right text-dim">{row.net || "–"}</span>
      <span className="truncate font-mono text-[11px] text-dim" title={path}>
        {row.isGroup ? "" : path === "" ? "Access denied" : path ?? "–"}
      </span>
      <span className="truncate text-dim">{row.isGroup ? "" : fileTime(p.start)}</span>
      <span className={p.suspended ? "text-gpu" : "text-dim"}>{p.suspended ? "Suspended" : "Running"}</span>
    </div>
  );
}

function Fact({ label, value, mono }: { label: string; value: string | number | null | undefined; mono?: boolean }) {
  return (
    <div className="py-1">
      <div className="text-dim">{label}</div>
      <div className={`break-words ${mono ? "font-mono text-[11px]" : ""}`}>{value ?? "Not available to this app without administrator rights"}</div>
    </div>
  );
}

function EndDialog({ process, onClose }: { process: ProcessRow; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const typed = useStore((s) => s.settings?.safety.force_confirm === "type_name");
  const end = async () => {
    setBusy(true);
    const r = await attempt<string>("end_process", { pid: process.pid, start: process.start });
    setBusy(false);
    toast(r.ok ? r.value : r.error, r.ok ? "ok" : "alarm");
    onClose();
  };
  return (
    <ConfirmDialog title={`End ${process.name}?`} confirmLabel="End process" tone="danger" busy={busy} requireText={typed ? process.name : undefined} onConfirm={end} onCancel={onClose}>
      <p>Any unsaved work in this process will be lost. Windows won't ask it to close first.</p>
      <p>
        Process ID {process.pid}, started {fileTime(process.start)}.
      </p>
      <p className="t-path break-all">{pathOf(process.pid, process.start) || "Path unknown"}</p>
    </ConfirmDialog>
  );
}

function DetailsPanel({ selected, gone, onEnd }: { selected: ProcessRow | null; gone: boolean; onEnd: () => void }) {
  const [info, setInfo] = useState<ProcessDetails | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const preview = useStore((s) => s.preview);
  const canEnd = useStore((s) => s.settings?.apps.allow_force_stop ?? true);
  const key = selected ? keyOf(selected) : "";
  useEffect(() => {
    setInfo(null);
    setRefused(null);
    if (!selected || preview) return;
    let current = true;
    // The start time lets the backend refuse a PID that Windows has since given to another process.
    void attempt<ProcessDetails>("process_details", { pid: selected.pid, start: selected.start }).then((r) => {
      if (!current) return;
      if (r.ok) setInfo(r.value);
      else setRefused(r.error);
    });
    return () => {
      current = false;
    };
    // Details are fetched once per selection, not on every live update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, preview]);

  if (!selected) {
    return (
      <div className="p-3">
        <p className="text-dim" role={gone ? "status" : undefined}>{gone ? "That process has ended. Select another to see its details." : "Select a process to see its details."}</p>
      </div>
    );
  }
  return (
    <div className="p-3">
      <h2 className="pb-1 text-[15px] font-semibold break-words">{selected.name}</h2>
      <Fact label="Process ID" value={selected.pid} />
      <Fact label="Parent process ID" value={selected.parent ?? "Parent has exited"} />
      <Fact label="Started" value={fileTime(selected.start)} />
      <Fact label="Threads" value={selected.threads} />
      <Fact label="Private memory" value={bytes(selected.ram)} />
      <Fact label="Working set, including shared memory" value={bytes(selected.ws)} />
      <Fact label="Committed memory" value={bytes(selected.commit)} />
      <Fact label="Path" value={info?.path} mono />
      <Fact label="Working folder" value={info?.working_dir} mono />
      <Fact label="Command line (passwords and tokens hidden)" value={info?.command_line} mono />
      {refused && <p className="pt-1 text-dim" role="status">{refused}</p>}
      <button
        onClick={onEnd}
        disabled={!canEnd}
        title={canEnd ? undefined : "Turned off in Settings"}
        className="mt-3 cursor-pointer border border-alarm px-3 py-1.5 text-alarm hover:bg-raised disabled:cursor-default disabled:opacity-40"
      >
        End process
      </button>
    </div>
  );
}

export default function Processes() {
  useEffect(() => watchProcesses(), []);
  const all = useStore((s) => s.processes);
  const sockets = useStore((s) => s.sockets);
  const [mode, setMode] = useState<Mode>("apps");
  const [sort, setSort] = useState<SortKey>("ram");
  const [descending, setDescending] = useState(true);
  const [query, setQuery] = useState("");
  const [app, setApp] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<ProcessRow | null>(null);

  const connections = useMemo(() => new Map(sockets?.established ?? []), [sockets]);
  const rows = useMemo(
    () =>
      buildRows(all ?? [], {
        mode,
        sort,
        descending,
        query,
        app,
        expanded,
        connections,
        pathOf: (p) => pathOf(p.pid, p.start),
      }),
    [all, mode, sort, descending, query, app, expanded, connections],
  );
  const apps = useMemo(() => [...new Set((all ?? []).map((p) => p.name))].sort((a, b) => a.localeCompare(b)), [all]);

  const scroller = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => scroller.current, estimateSize: () => 24, overscan: 12 });

  const selected = useMemo(() => all?.find((p) => keyOf(p) === selectedKey) ?? null, [all, selectedKey]);

  const sortBy = (key: SortKey) => {
    if (sort === key) setDescending((d) => !d);
    else {
      setSort(key);
      setDescending(key !== "name" && key !== "start");
    }
  };
  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const table = (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1.5">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search name, PID or path"
          aria-label="Search processes"
          className="w-56 bg-raised px-2 py-1 placeholder:text-dim"
        />
        <select value={app} onChange={(e) => setApp(e.target.value)} aria-label="Filter by application" className="max-w-48 bg-raised px-2 py-1">
          <option value="">All applications</option>
          {apps.map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
        <div role="group" aria-label="View" className="ml-auto flex gap-px">
          {(
            [
              ["apps", "By application"],
              ["list", "All processes"],
              ["tree", "Tree"],
            ] as [Mode, string][]
          ).map(([m, label]) => (
            <button
              key={m}
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
              className={`cursor-pointer px-2 py-1 ${mode === m ? "bg-raised text-ink" : "text-dim hover:text-ink"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div ref={scroller} role="table" aria-label="Processes" className="scroll-thin min-h-0 flex-1 overflow-auto">
        <div className="min-w-[1180px]">
          <div role="row" className="sticky top-0 z-10 grid items-center gap-x-2 border-b border-line bg-ground px-3 py-1 text-dim" style={{ gridTemplateColumns: GRID }}>
            {columns.map((c) => (
              <span
                role="columnheader"
                key={c.label}
                title={c.title}
                aria-sort={c.sort && sort === c.sort ? (descending ? "descending" : "ascending") : undefined}
                className={c.right ? "text-right" : ""}
              >
                {c.sort ? (
                  <button onClick={() => sortBy(c.sort!)} className={`cursor-pointer hover:text-ink ${sort === c.sort ? "text-ink" : ""}`}>
                    {c.label}
                    {sort === c.sort ? (descending ? " ↓" : " ↑") : ""}
                  </button>
                ) : (
                  c.label
                )}
              </span>
            ))}
          </div>
          <div className="relative" style={{ height: virtual.getTotalSize() }}>
            {virtual.getVirtualItems().map((v) => {
              const row = rows[v.index];
              return (
                <div key={row.key} className="absolute inset-x-0" style={{ height: 24, transform: `translateY(${v.start}px)` }}>
                  <TableRow
                    row={row}
                    selected={selectedKey === row.key}
                    onSelect={() => !row.isGroup && setSelectedKey(row.key)}
                    onToggle={() => toggle(row.key)}
                  />
                </div>
              );
            })}
          </div>
          {all && !rows.length && <p className="p-3 text-dim">No processes match this search.</p>}
          {!all && <p className="p-3 text-dim">Reading the process list</p>}
        </div>
      </div>
    </>
  );

  return (
    <>
      <header className="flex items-baseline gap-3 border-b border-line px-4 py-1.5">
        <h2 className="t-heading">Every process</h2>
        <span className="text-dim">{rows.length} shown</span>
      </header>
      <Split id="processes" left={table} initial={300} right={<DetailsPanel selected={selected} gone={!!selectedKey && !selected} onEnd={() => selected && setConfirming(selected)} />} />
      {confirming && (
        <EndDialog process={confirming} onClose={() => setConfirming(null)} />
      )}
    </>
  );
}
