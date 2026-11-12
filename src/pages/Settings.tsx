import { useEffect, useState, type ReactNode } from "react";
import { attempt, call, saveSettings, toast, useStore } from "../lib/store";
import { bytes, pct } from "../lib/format";
import type { AuditEntry, Settings as Prefs } from "../lib/types";
import { Button, ConfirmDialog, PageHeader, Panel } from "../components/ui";
import { dateLabel } from "../views/HistoryCharts";

type Category = "monitoring" | "apps" | "dev" | "storage" | "preview" | "safety" | "appearance" | "performance" | "data";

const categories: [Category, string, string][] = [
  ["monitoring", "Monitoring", "Refresh rate, limits and history"],
  ["apps", "Applications", "Grouping, exclusions and protection"],
  ["dev", "Development", "Project folders and detection"],
  ["storage", "Storage", "Ignored folders and measurements"],
  ["preview", "Previews", "Thumbnails and embedded pages"],
  ["safety", "Safety", "Closing, stopping and the audit log"],
  ["appearance", "Appearance", "Theme, accent and motion"],
  ["performance", "Performance", "Background work and budget"],
  ["data", "Your data", "History file, export and reset"],
];

const BUILT_IN_PROTECTED = "System, Registry, Memory Compression, smss, csrss, wininit, winlogon, services, lsass, anything Windows marks as critical, and Command Center itself";

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-6 border-b border-line/60 px-4 py-2.5 last:border-b-0">
      <span>
        {label}
        {hint && <span className="block t-small text-dim">{hint}</span>}
      </span>
      <span className="flex items-center gap-1.5">{children}</span>
    </label>
  );
}

function Num({ value, min, max, step = 1, unit, onChange }: { value: number; min: number; max: number; step?: number; unit?: string; onChange: (v: number) => void }) {
  return (
    <>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        onBlur={(e) => onChange(Math.min(max, Math.max(min, Number(e.target.value) || min)))}
        className="h-7 w-24 rounded-[var(--radius-ctl)] bg-raised px-2 text-right"
      />
      {unit && <span className="w-10 t-small text-dim">{unit}</span>}
    </>
  );
}

function Toggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      onClick={() => onChange(!value)}
      className={`relative h-5 w-9 cursor-pointer rounded-full transition-colors ${value ? "bg-accent" : "bg-line-strong"}`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-ink transition-transform ${value ? "translate-x-4" : "translate-x-0.5"}`} />
    </button>
  );
}

function Choice<T extends string | number>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <select value={String(value)} onChange={(e) => onChange(options.find(([v]) => String(v) === e.target.value)![0])} className="h-7 rounded-[var(--radius-ctl)] bg-raised px-2">
      {options.map(([v, l]) => (
        <option key={String(v)} value={String(v)}>
          {l}
        </option>
      ))}
    </select>
  );
}

function List({ value, placeholder, onChange }: { value: string[]; placeholder: string; onChange: (v: string[]) => void }) {
  const [text, setText] = useState(value.join("\n"));
  useEffect(() => setText(value.join("\n")), [value]);
  return (
    <textarea
      value={text}
      placeholder={placeholder}
      rows={Math.min(6, Math.max(2, value.length + 1))}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => onChange(text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean))}
      className="w-72 rounded-[var(--radius-ctl)] bg-raised px-2 py-1 t-path placeholder:font-sans placeholder:text-faint"
    />
  );
}

function AuditLog() {
  const [rows, setRows] = useState<AuditEntry[] | null>(null);
  useEffect(() => {
    void call<AuditEntry[]>("audit_log").then((r) => setRows(r ?? []));
  }, []);
  if (!rows) return <p className="px-4 py-3 text-dim">Reading the log</p>;
  if (!rows.length) return <p className="px-4 py-3 text-dim">Nothing has been closed, stopped or restarted from Command Center yet.</p>;
  return (
    <ul className="divide-y divide-line/60 t-small">
      {rows.map((r, i) => (
        <li key={i} className="grid grid-cols-[110px_130px_minmax(0,1fr)] gap-3 px-4 py-1.5">
          <span className="text-faint">{dateLabel(r.t)}</span>
          <span className="text-dim">{r.action.replace(/_/g, " ")}</span>
          <span className="min-w-0">
            <span className="text-ink">{r.target}</span>: {r.result}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Diagnostics() {
  const timings = useStore((s) => s.frame?.system.timings);
  const warnings = useStore((s) => s.warnings);
  const self = useStore((s) => (s.frame?.self_key ? s.apps?.find((a) => a.key === s.frame?.self_key) : undefined));
  return (
    <div className="space-y-1 px-4 py-3">
      <p>
        Last reading took {timings ? `${timings.pdh_ms.toFixed(1)} ms for hardware counters and ${timings.process_ms.toFixed(1)} ms for processes` : "–"}.
      </p>
      <p>{self ? `Command Center is using ${bytes(self.ram)} of private memory and ${pct(self.cpu, 1)} CPU across ${self.process_count} processes, including its window.` : "Own usage appears when an application page is open."}</p>
      {warnings.map((w, i) => (
        <p key={i} className="text-alarm">
          {w}
        </p>
      ))}
    </div>
  );
}

function DataTools({ draft, onImported }: { draft: Prefs; onImported: (p: Prefs) => void }) {
  const db = useStore((s) => s.preview);
  const [info, setInfo] = useState<{ path: string; bytes: number } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [text, setText] = useState("");
  const refresh = () => void call<{ path: string; bytes: number }>("database_info").then((d) => setInfo(d ?? null));
  useEffect(() => {
    if (!db) refresh();
  }, [db]);
  const clear = async () => {
    const r = await attempt("clear_history");
    setConfirm(false);
    if (r.ok) toast("History cleared. Settings and the audit log were kept.");
    else toast(r.error, "alarm");
    refresh();
  };
  const doImport = () => {
    try {
      const parsed = JSON.parse(text) as Partial<Prefs>;
      if (typeof parsed !== "object" || parsed === null || !("thresholds" in parsed)) throw new Error("not a settings export");
      onImported({ ...draft, ...parsed } as Prefs);
      setImporting(false);
      toast("Settings imported into the form. Review them, then save.");
    } catch (e) {
      toast(`That text isn't a Command Center settings export (${String(e)}).`, "alarm");
    }
  };
  return (
    <>
      <Row label="History file" hint={info?.path}>
        <span className="text-dim">{info ? bytes(info.bytes) : "–"}</span>
      </Row>
      <Row label="Clear recorded history" hint="Metrics, events and cached folder sizes. Settings and the audit log stay.">
        <Button variant="danger" onClick={() => setConfirm(true)}>
          Clear history
        </Button>
      </Row>
      <Row label="Export settings" hint="Copy them as text to keep or move to another PC.">
        <Button onClick={() => setExporting(true)}>Export</Button>
      </Row>
      <Row label="Import settings" hint="Paste text from an export. You review the result before saving.">
        <Button onClick={() => setImporting(true)}>Import</Button>
      </Row>
      {confirm && (
        <ConfirmDialog title="Clear recorded history?" confirmLabel="Clear history" tone="danger" onConfirm={() => void clear()} onCancel={() => setConfirm(false)}>
          <p>All recorded metrics, logged warnings and cached folder sizes are removed. This can't be undone.</p>
        </ConfirmDialog>
      )}
      {exporting && (
        <ConfirmDialog
          title="Export settings"
          confirmLabel="Copy"
          onConfirm={() => {
            void navigator.clipboard.writeText(JSON.stringify(draft, null, 2)).then(
              () => toast("Settings copied."),
              () => toast("Couldn't reach the clipboard. Select the text and copy it instead.", "warn"),
            );
            setExporting(false);
          }}
          onCancel={() => setExporting(false)}
        >
          <textarea readOnly value={JSON.stringify(draft, null, 2)} rows={12} className="w-full rounded-[var(--radius-ctl)] bg-raised p-2 t-path text-ink" />
        </ConfirmDialog>
      )}
      {importing && (
        <ConfirmDialog title="Import settings" confirmLabel="Import" onConfirm={doImport} onCancel={() => setImporting(false)}>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={12} placeholder="Paste exported settings here" className="w-full rounded-[var(--radius-ctl)] bg-raised p-2 t-path text-ink" />
        </ConfirmDialog>
      )}
    </>
  );
}

export default function Settings() {
  const saved = useStore((s) => s.settings);
  const preview = useStore((s) => s.preview);
  const [cat, setCat] = useState<Category>("monitoring");
  const [draft, setDraft] = useState<Prefs | null>(saved);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (saved && !draft) setDraft(saved);
  }, [saved, draft]);
  if (!draft) return <p className="p-5 text-dim">Loading settings</p>;

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const set = <K extends keyof Prefs>(k: K, v: Prefs[K]) => setDraft({ ...draft, [k]: v });
  const sub = <K extends keyof Prefs>(k: K, patch: Partial<Prefs[K]>) => setDraft({ ...draft, [k]: { ...(draft[k] as object), ...patch } as Prefs[K] });
  const t = draft.thresholds;

  const save = async () => {
    setSaving(true);
    const result = await saveSettings(draft);
    setSaving(false);
    if (result) {
      const adjusted = JSON.stringify(result) !== JSON.stringify(draft);
      setDraft(result);
      toast(adjusted ? "Saved. Some values were moved into their allowed range." : "Settings saved.");
    }
  };
  const restore = async () => {
    const d = await call<Prefs>("default_settings");
    if (d) {
      setDraft(d);
      toast("Defaults loaded into the form. Save to apply them.");
    }
  };

  return (
    <>
      <PageHeader page="settings" title="Settings" summary={preview ? "Preview only: settings are saved by the desktop app." : dirty ? "You have unsaved changes." : "Every control here changes how Command Center behaves."}>
        <Button variant="ghost" onClick={() => void restore()}>
          Restore defaults
        </Button>
        <Button disabled={!dirty} onClick={() => setDraft(saved)}>
          Discard changes
        </Button>
        <Button variant="primary" disabled={!dirty || saving || preview} onClick={() => void save()}>
          {saving ? "Saving" : "Save settings"}
        </Button>
      </PageHeader>
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Settings categories" className="scroll-thin w-56 shrink-0 overflow-y-auto border-r border-line p-2 max-[900px]:w-40">
          {categories.map(([c, label, hint]) => (
            <button key={c} onClick={() => setCat(c)} aria-current={cat === c ? "true" : undefined} className={`block w-full cursor-pointer rounded-[var(--radius-ctl)] px-3 py-1.5 text-left ${cat === c ? "bg-raised" : "hover:bg-panel"}`}>
              <span className={cat === c ? "text-ink" : "text-dim"}>{label}</span>
              <span className="t-small block truncate text-faint max-[900px]:hidden">{hint}</span>
            </button>
          ))}
        </nav>
        <div className="scroll-thin min-w-0 flex-1 overflow-y-auto p-5">
          <div className="max-w-3xl space-y-4">
            {cat === "monitoring" && (
              <>
                <Panel title="Updates">
                  <Row label="Refresh every" hint="Faster updates use a little more CPU.">
                    <Choice value={draft.interval_ms} onChange={(v) => set("interval_ms", v)} options={[[500, "0.5 s"], [1000, "1 s"], [2000, "2 s"], [5000, "5 s"], [10000, "10 s"]]} />
                  </Row>
                  <Row label="Keep history for" hint="Older data is removed automatically.">
                    <Num value={draft.retention_days} min={1} max={90} unit="days" onChange={(v) => set("retention_days", v)} />
                  </Row>
                </Panel>
                <Panel title="Limits">
                  <Row label="High CPU" hint="Total CPU, sustained">
                    <Num value={t.cpu_pct} min={10} max={100} unit="%" onChange={(v) => sub("thresholds", { cpu_pct: v })} />
                  </Row>
                  <Row label="High memory" hint="Memory in use, sustained">
                    <Num value={t.memory_pct} min={10} max={100} unit="%" onChange={(v) => sub("thresholds", { memory_pct: v })} />
                  </Row>
                  <Row label="One application's CPU" hint="Its average over a minute, sustained">
                    <Num value={t.app_cpu_pct} min={1} max={100} unit="%" onChange={(v) => sub("thresholds", { app_cpu_pct: v })} />
                  </Row>
                  <Row label="Busy disk" hint="Share of time the disk is busy, sustained">
                    <Num value={t.disk_busy_pct} min={10} max={100} unit="%" onChange={(v) => sub("thresholds", { disk_busy_pct: v })} />
                  </Row>
                  <Row label="Must last at least" hint="Shorter spikes are ignored.">
                    <Num value={t.sustain_seconds} min={3} max={3600} unit="s" onChange={(v) => sub("thresholds", { sustain_seconds: v })} />
                  </Row>
                  <Row label="Low drive space" hint="Free space below this">
                    <Num value={t.drive_free_pct} min={1} max={50} unit="%" onChange={(v) => sub("thresholds", { drive_free_pct: v })} />
                  </Row>
                  <Row label="Large application" hint="Noted when an app's memory reaches this">
                    <Num value={t.app_memory_gb} min={0.1} max={1024} step={0.1} unit="GB" onChange={(v) => sub("thresholds", { app_memory_gb: v })} />
                  </Row>
                  <Row label="Large project folder" hint="Noted when a measured project reaches this">
                    <Num value={t.project_storage_gb} min={0.1} max={10000} step={0.5} unit="GB" onChange={(v) => sub("thresholds", { project_storage_gb: v })} />
                  </Row>
                </Panel>
                <Panel title="Alerts">
                  <Row label="Show findings" hint="Off hides findings everywhere in the app.">
                    <Toggle value={draft.alerts.enabled} onChange={(v) => sub("alerts", { enabled: v })} />
                  </Row>
                  <Row label="Log warnings" hint="Keeps a record in Insights and history.">
                    <Toggle value={draft.alerts.log_warnings} onChange={(v) => sub("alerts", { log_warnings: v })} />
                  </Row>
                </Panel>
              </>
            )}
            {cat === "apps" && (
              <>
                <Panel title="Grouping">
                  <Row label="Count helpers with the app that started them" hint="Shells, consoles and runtimes join their parent app. Off shows them on their own.">
                    <Toggle value={draft.apps.group_helpers} onChange={(v) => sub("apps", { group_helpers: v })} />
                  </Row>
                  <Row label="Show Windows programs by default" hint="In rankings and the application list">
                    <Toggle value={draft.apps.show_system} onChange={(v) => sub("apps", { show_system: v })} />
                  </Row>
                  <Row label="Excluded applications" hint="Left out of rankings and findings. One name per line, as shown in the app.">
                    <List value={draft.apps.excluded} placeholder="Steam" onChange={(v) => sub("apps", { excluded: v })} />
                  </Row>
                </Panel>
                <Panel title="Protection">
                  <Row label="Allow force stop" hint="Off disables force stop and ending processes everywhere.">
                    <Toggle value={draft.apps.allow_force_stop} onChange={(v) => sub("apps", { allow_force_stop: v })} />
                  </Row>
                  <Row label="Also protect" hint="Process file names that can never be stopped from here, one per line.">
                    <List value={draft.apps.protected} placeholder="backup-agent.exe" onChange={(v) => sub("apps", { protected: v })} />
                  </Row>
                  <p className="px-4 py-2.5 t-small text-dim">Always protected, whatever this list says: {BUILT_IN_PROTECTED}.</p>
                </Panel>
              </>
            )}
            {cat === "dev" && (
              <>
                <Panel title="Projects">
                  <Row label="Project folders" hint="Their subfolders are listed in Dev environments even when nothing runs. One path per line.">
                    <List value={draft.dev.project_roots} placeholder="D:\Projects" onChange={(v) => sub("dev", { project_roots: v })} />
                  </Row>
                  <Row label="Ignored projects" hint="Folders never treated as projects, one path per line.">
                    <List value={draft.dev.excluded_projects} placeholder="D:\Projects\old-site" onChange={(v) => sub("dev", { excluded_projects: v })} />
                  </Row>
                  <Row label="Allow stopping and restarting servers">
                    <Toggle value={draft.dev.allow_server_control} onChange={(v) => sub("dev", { allow_server_control: v })} />
                  </Row>
                </Panel>
                <Panel title="Detect">
                  <Row label="Node.js, Bun and Deno" hint="Including npm, pnpm, Yarn, Vite, Next.js and others">
                    <Toggle value={draft.dev.detect_node} onChange={(v) => sub("dev", { detect_node: v })} />
                  </Row>
                  <Row label="Python" hint="Including Django, Flask, FastAPI and Uvicorn">
                    <Toggle value={draft.dev.detect_python} onChange={(v) => sub("dev", { detect_python: v })} />
                  </Row>
                  <Row label="Java" hint="Including Spring Boot and Tomcat">
                    <Toggle value={draft.dev.detect_java} onChange={(v) => sub("dev", { detect_java: v })} />
                  </Row>
                  <Row label="Databases" hint="MySQL, PostgreSQL, MongoDB, Redis and others">
                    <Toggle value={draft.dev.detect_databases} onChange={(v) => sub("dev", { detect_databases: v })} />
                  </Row>
                  <Row label="Docker and WSL">
                    <Toggle value={draft.dev.detect_containers} onChange={(v) => sub("dev", { detect_containers: v })} />
                  </Row>
                </Panel>
              </>
            )}
            {cat === "storage" && (
              <Panel title="Storage">
                <Row label="Ignored folder names" hint="Skipped by measurements and not counted, one per line.">
                  <List value={draft.storage.ignored_names} placeholder=".git" onChange={(v) => sub("storage", { ignored_names: v })} />
                </Row>
                <Row label="Measure running projects automatically" hint="One at a time, in the background, when a project has no recent measurement.">
                  <Toggle value={draft.storage.auto_project_storage} onChange={(v) => sub("storage", { auto_project_storage: v })} />
                </Row>
                <Row label="Measurements count as recent for" hint="Older ones are marked and re-measured for projects.">
                  <Num value={draft.storage.cache_days} min={0.1} max={365} step={0.5} unit="days" onChange={(v) => sub("storage", { cache_days: v })} />
                </Row>
              </Panel>
            )}
            {cat === "preview" && (
              <Panel title="Previews">
                <Row label="Thumbnails" hint="A picture of each running frontend, taken by a short-lived hidden Edge window.">
                  <Toggle value={draft.preview.thumbnails} onChange={(v) => sub("preview", { thumbnails: v })} />
                </Row>
                <Row label="Reuse a thumbnail for" hint="Then a new picture is taken when the card is shown.">
                  <Num value={draft.preview.thumbnail_minutes} min={1} max={1440} unit="min" onChange={(v) => sub("preview", { thumbnail_minutes: v })} />
                </Row>
                <Row label="Embedded preview" hint="Off opens previews in your browser instead.">
                  <Toggle value={draft.preview.embedded} onChange={(v) => sub("preview", { embedded: v })} />
                </Row>
                <Row label="Live previews kept open" hint="More makes switching instant but each one uses memory.">
                  <Num value={draft.preview.max_live} min={1} max={4} onChange={(v) => sub("preview", { max_live: v })} />
                </Row>
                <Row label="Offer the browser when a page won't load">
                  <Toggle value={draft.preview.external_fallback} onChange={(v) => sub("preview", { external_fallback: v })} />
                </Row>
                <div className="px-4 py-2.5">
                  <p>Allowed addresses</p>
                  <p className="t-small text-dim">Previews only ever load pages on this computer.</p>
                  <div className="flex gap-4 pt-1.5">
                    {["localhost", "127.0.0.1", "[::1]"].map((h) => (
                      <label key={h} className="flex cursor-pointer items-center gap-1.5 t-path">
                        <input
                          type="checkbox"
                          checked={draft.preview.allowed_hosts.includes(h)}
                          onChange={(e) => sub("preview", { allowed_hosts: e.target.checked ? [...draft.preview.allowed_hosts, h] : draft.preview.allowed_hosts.filter((x) => x !== h) })}
                        />
                        {h}
                      </label>
                    ))}
                  </div>
                </div>
              </Panel>
            )}
            {cat === "safety" && (
              <>
                <Panel title="Closing and stopping">
                  <Row label="Wait for a graceful close" hint="How long to wait before reporting that something is still running">
                    <Num value={draft.safety.graceful_timeout_seconds} min={1} max={60} unit="s" onChange={(v) => sub("safety", { graceful_timeout_seconds: v })} />
                  </Row>
                  <Row label="Force stop confirmation">
                    <Choice value={draft.safety.force_confirm} onChange={(v) => sub("safety", { force_confirm: v })} options={[["dialog", "Confirm in a dialog"], ["type_name", "Type the app's name"]]} />
                  </Row>
                  <Row label="Stopping a project stops all of it" hint="Off stops only the server you chose when a project has several.">
                    <Toggle value={draft.safety.stop_whole_project} onChange={(v) => sub("safety", { stop_whole_project: v })} />
                  </Row>
                  <Row label="Keep an audit log" hint="Records every close, stop and restart done from Command Center.">
                    <Toggle value={draft.safety.audit} onChange={(v) => sub("safety", { audit: v })} />
                  </Row>
                </Panel>
                <Panel title="Audit log">
                  <AuditLog />
                </Panel>
              </>
            )}
            {cat === "appearance" && (
              <Panel title="Appearance">
                <Row label="Theme">
                  <Choice value={draft.appearance.theme} onChange={(v) => sub("appearance", { theme: v })} options={[["dark", "Dark"], ["contrast", "High contrast"]]} />
                </Row>
                <Row label="Accent" hint="Marks focus and selection.">
                  <span className="flex gap-1.5">
                    {(["signal", "amber", "violet", "lime", "cyan"] as const).map((a) => (
                      <button
                        key={a}
                        type="button"
                        aria-label={a}
                        aria-pressed={draft.appearance.accent === a}
                        onClick={() => sub("appearance", { accent: a })}
                        className={`h-6 w-6 cursor-pointer rounded-full border-2 ${draft.appearance.accent === a ? "border-ink" : "border-transparent"}`}
                        style={{ background: { signal: "#5fd4c4", amber: "#f2b84b", violet: "#9a8cff", lime: "#a6d65a", cyan: "#4fc3e8" }[a] }}
                      />
                    ))}
                  </span>
                </Row>
                <Row label="Motion" hint="Reduced keeps state changes but drops movement.">
                  <Choice value={draft.appearance.motion} onChange={(v) => sub("appearance", { motion: v })} options={[["system", "Follow Windows"], ["full", "Full"], ["reduced", "Reduced"], ["off", "Off"]]} />
                </Row>
                <Row label="3D gate hall" hint="Off shows the sections as a simple grid.">
                  <Choice value={draft.appearance.quality_3d} onChange={(v) => sub("appearance", { quality_3d: v })} options={[["high", "High quality"], ["low", "Low (lighter on the GPU)"], ["off", "Off"]]} />
                </Row>
              </Panel>
            )}
            {cat === "performance" && (
              <>
                <Panel title="Performance">
                  <Row label="Slow down while hidden" hint="Samples five times less often while the window is minimised or covered.">
                    <Toggle value={draft.performance.slow_when_hidden} onChange={(v) => sub("performance", { slow_when_hidden: v })} />
                  </Row>
                  <Row label="3D frame rate limit">
                    <Choice value={draft.performance.fps_cap} onChange={(v) => sub("performance", { fps_cap: v })} options={[[30, "30 frames per second"], [60, "60 frames per second"]]} />
                  </Row>
                  <Row label="Memory budget" hint="Command Center flags its own memory above this.">
                    <Num value={draft.performance.budget_mb} min={50} max={4096} step={10} unit="MB" onChange={(v) => sub("performance", { budget_mb: v })} />
                  </Row>
                </Panel>
                <Panel title="Diagnostics">
                  <Diagnostics />
                </Panel>
              </>
            )}
            {cat === "data" && (
              <Panel title="Your data">
                <p className="border-b border-line/60 px-4 py-2.5 text-dim">Command Center only records while it is open and doesn't start with Windows. Nothing leaves this PC, and command lines are never saved.</p>
                <DataTools draft={draft} onImported={setDraft} />
              </Panel>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
