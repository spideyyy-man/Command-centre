import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { attempt, call, saveSettings, toast, useStore } from "../lib/store";
import { bytes, pct } from "../lib/format";
import type { AuditEntry, Settings as Prefs } from "../lib/types";
import { Button, ConfirmDialog, PageHeader, Panel } from "../components/ui";
import { dateLabel } from "../views/HistoryCharts";

type Category = "general" | "monitoring" | "apps" | "dev" | "storage" | "preview" | "safety" | "appearance" | "performance" | "data";

const categories: [Category, string, string][] = [
  ["general", "General", "Where Command Center opens"],
  ["monitoring", "Monitoring", "Refresh rate, limits and history"],
  ["apps", "Applications", "Grouping, exclusions and protection"],
  ["dev", "Development", "Project folders and detection"],
  ["storage", "Storage", "Ignored folders and measurements"],
  ["preview", "Preview engine", "Thumbnails and embedded pages"],
  ["safety", "Safety and actions", "Closing, stopping and the audit log"],
  ["appearance", "Appearance", "Theme, accent and motion"],
  ["performance", "Performance", "Background work and 3D"],
  ["data", "Data and privacy", "History file, export and reset"],
];

/** The parts of the settings record each category owns, for resetting one category to its defaults. */
const owned: Record<Category, (keyof Prefs)[]> = {
  general: ["general"],
  monitoring: ["interval_ms", "retention_days", "thresholds", "alerts"],
  apps: ["apps"],
  dev: ["dev"],
  storage: ["storage"],
  preview: ["preview"],
  safety: ["safety"],
  appearance: ["appearance"],
  performance: ["performance"],
  data: [],
};

/** The search text; rows that don't match it hide themselves, and so do panels left empty. */
const Query = createContext("");

const BUILT_IN_PROTECTED = "System, Registry, Memory Compression, smss, csrss, wininit, winlogon, services, lsass, anything Windows marks as critical, and Command Center itself";

const matches = (q: string, text: string) => !q || text.toLowerCase().includes(q);

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const q = useContext(Query);
  if (!matches(q, `${label} ${hint ?? ""}`)) return null;
  return (
    <label className="settings-row grid grid-cols-[minmax(0,1fr)_auto] items-center gap-6 border-b border-line/60 px-4 py-2.5 last:border-b-0">
      <span>
        {label}
        {hint && <span className="block t-small text-dim">{hint}</span>}
      </span>
      <span className="flex items-center gap-1.5">{children}</span>
    </label>
  );
}

/** Text or controls inside a panel that should be found by search like a row. */
function Block({ terms, children, className = "" }: { terms: string; children: ReactNode; className?: string }) {
  const q = useContext(Query);
  if (!matches(q, terms)) return null;
  return <div className={`settings-row ${className}`}>{children}</div>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Panel title={title} className="settings-panel">
      {children}
    </Panel>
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
      toast("Imported. Review the settings, then apply or cancel.");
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

type SaveState = { kind: "idle" } | { kind: "saving" } | { kind: "saved"; adjusted: boolean } | { kind: "failed" };

function Controls({ cat, draft, set, sub, onImported, thumbs }: {
  cat: Category | "all";
  draft: Prefs;
  set: <K extends keyof Prefs>(k: K, v: Prefs[K]) => void;
  sub: <K extends keyof Prefs>(k: K, patch: Partial<Prefs[K]>) => void;
  onImported: (p: Prefs) => void;
  thumbs: boolean | null;
}) {
  const t = draft.thresholds;
  const show = (c: Category) => cat === "all" || cat === c;
  return (
    <>
      {show("general") && (
        <Section title="General">
          <Row label="Open on" hint="Applies the next time Command Center starts.">
            <Choice value={draft.general.start_page} onChange={(v) => sub("general", { start_page: v })} options={[["home", "Home corridor"], ["overview", "PC overview"]]} />
          </Row>
          <Block terms="startup windows launch login background service" className="px-4 py-2.5 t-small text-dim">
            Command Center doesn't start with Windows and has no background service; it records only while open.
          </Block>
        </Section>
      )}
      {show("monitoring") && (
        <>
          <Section title="Updates">
            <Row label="Refresh every" hint="Faster updates use a little more CPU.">
              <Choice value={draft.interval_ms} onChange={(v) => set("interval_ms", v)} options={[[500, "0.5 s"], [1000, "1 s"], [2000, "2 s"], [5000, "5 s"], [10000, "10 s"]]} />
            </Row>
            <Row label="Keep history for" hint="Older data is removed automatically.">
              <Num value={draft.retention_days} min={1} max={90} unit="days" onChange={(v) => set("retention_days", v)} />
            </Row>
          </Section>
          <Section title="Limits">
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
          </Section>
          <Section title="Findings and events">
            <Row label="Show findings" hint="Off hides findings everywhere in the app.">
              <Toggle value={draft.alerts.enabled} onChange={(v) => sub("alerts", { enabled: v })} />
            </Row>
            <Row label="Log events" hint="Keeps warnings, and dev projects starting and stopping, in Insights and history.">
              <Toggle value={draft.alerts.log_warnings} onChange={(v) => sub("alerts", { log_warnings: v })} />
            </Row>
          </Section>
        </>
      )}
      {show("apps") && (
        <>
          <Section title="Grouping">
            <Row label="Count helpers with the app that started them" hint="Shells, consoles and runtimes join their parent app. Off shows them on their own.">
              <Toggle value={draft.apps.group_helpers} onChange={(v) => sub("apps", { group_helpers: v })} />
            </Row>
            <Row label="Show Windows programs by default" hint="In rankings and the application list">
              <Toggle value={draft.apps.show_system} onChange={(v) => sub("apps", { show_system: v })} />
            </Row>
            <Row label="Excluded applications" hint="Left out of rankings and findings. One name per line, as shown in the app.">
              <List value={draft.apps.excluded} placeholder="Steam" onChange={(v) => sub("apps", { excluded: v })} />
            </Row>
          </Section>
          <Section title="Protection">
            <Row label="Allow force stop" hint="Off disables force stop and ending processes everywhere.">
              <Toggle value={draft.apps.allow_force_stop} onChange={(v) => sub("apps", { allow_force_stop: v })} />
            </Row>
            <Row label="Also protect" hint="Process file names that can never be stopped from here, one per line.">
              <List value={draft.apps.protected} placeholder="backup-agent.exe" onChange={(v) => sub("apps", { protected: v })} />
            </Row>
            <Block terms={`protected critical always ${BUILT_IN_PROTECTED}`} className="px-4 py-2.5 t-small text-dim">
              Always protected, whatever this list says: {BUILT_IN_PROTECTED}.
            </Block>
          </Section>
        </>
      )}
      {show("dev") && (
        <>
          <Section title="Projects">
            <Row label="Project folders" hint="Their subfolders are listed in Dev environments even when nothing runs. One path per line.">
              <List value={draft.dev.project_roots} placeholder="D:\Projects" onChange={(v) => sub("dev", { project_roots: v })} />
            </Row>
            <Row label="Ignored projects" hint="Folders never treated as projects, one path per line.">
              <List value={draft.dev.excluded_projects} placeholder="D:\Projects\old-site" onChange={(v) => sub("dev", { excluded_projects: v })} />
            </Row>
            <Row label="Allow stopping and restarting servers" hint="Off turns off stop and restart for dev projects.">
              <Toggle value={draft.dev.allow_server_control} onChange={(v) => sub("dev", { allow_server_control: v })} />
            </Row>
          </Section>
          <Section title="Detect">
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
            <Row label="Docker and WSL" hint="Recognised from their processes; not yet checked against a real installation.">
              <Toggle value={draft.dev.detect_containers} onChange={(v) => sub("dev", { detect_containers: v })} />
            </Row>
          </Section>
        </>
      )}
      {show("storage") && (
        <Section title="Storage">
          <Row label="Ignored folder names" hint="Skipped by measurements and not counted, one per line.">
            <List value={draft.storage.ignored_names} placeholder=".git" onChange={(v) => sub("storage", { ignored_names: v })} />
          </Row>
          <Row label="Measure running projects automatically" hint="One at a time, in the background, when a project has no recent measurement.">
            <Toggle value={draft.storage.auto_project_storage} onChange={(v) => sub("storage", { auto_project_storage: v })} />
          </Row>
          <Row label="Measurements count as recent for" hint="Older ones are marked and re-measured for projects.">
            <Num value={draft.storage.cache_days} min={0.1} max={365} step={0.5} unit="days" onChange={(v) => sub("storage", { cache_days: v })} />
          </Row>
        </Section>
      )}
      {show("preview") && (
        <Section title="Preview engine">
          <Row label="Thumbnails" hint={thumbs === false ? "Microsoft Edge wasn't found, so pictures can't be taken on this PC." : "A picture of each running frontend, taken by a short-lived hidden Edge window."}>
            <Toggle value={draft.preview.thumbnails} onChange={(v) => sub("preview", { thumbnails: v })} />
          </Row>
          <Row label="Reuse a thumbnail for" hint="Then a new picture is taken when the card is shown.">
            <Num value={draft.preview.thumbnail_minutes} min={1} max={1440} unit="min" onChange={(v) => sub("preview", { thumbnail_minutes: v })} />
          </Row>
          <Row label="Embedded preview" hint="Off shows pictures only and opens pages in your browser.">
            <Toggle value={draft.preview.embedded} onChange={(v) => sub("preview", { embedded: v })} />
          </Row>
          <Row label="Live previews kept open" hint="More makes switching back instant, but each one uses memory.">
            <Num value={draft.preview.max_live} min={1} max={4} onChange={(v) => sub("preview", { max_live: v })} />
          </Row>
          <Row label="Offer the browser when a page won't load">
            <Toggle value={draft.preview.external_fallback} onChange={(v) => sub("preview", { external_fallback: v })} />
          </Row>
          <Block terms="allowed addresses hosts localhost 127.0.0.1 ::1 loopback" className="px-4 py-2.5">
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
          </Block>
        </Section>
      )}
      {show("safety") && (
        <>
          <Section title="Closing and stopping">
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
          </Section>
          {cat !== "all" && (
            <Panel title="Audit log">
              <AuditLog />
            </Panel>
          )}
        </>
      )}
      {show("appearance") && (
        <Section title="Appearance">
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
          <Row label="Motion" hint="Reduced keeps state changes but drops movement, including camera travel in the 3D views.">
            <Choice value={draft.appearance.motion} onChange={(v) => sub("appearance", { motion: v })} options={[["system", "Follow Windows"], ["full", "Full"], ["reduced", "Reduced"], ["off", "Off"]]} />
          </Row>
          <Row label="3D views" hint="Home, PC overview and Storage. Off shows them in 2D. Applies the next time a 3D view opens.">
            <Choice value={draft.appearance.quality_3d} onChange={(v) => sub("appearance", { quality_3d: v })} options={[["high", "High quality"], ["low", "Low (lighter on the GPU)"], ["off", "Off"]]} />
          </Row>
        </Section>
      )}
      {show("performance") && (
        <>
          <Section title="Performance">
            <Row label="Slow down while hidden" hint="Samples five times less often while the window is minimised or covered.">
              <Toggle value={draft.performance.slow_when_hidden} onChange={(v) => sub("performance", { slow_when_hidden: v })} />
            </Row>
            <Row label="3D frame rate limit" hint="Applies the next time a 3D view opens.">
              <Choice value={draft.performance.fps_cap} onChange={(v) => sub("performance", { fps_cap: v })} options={[[30, "30 frames per second"], [60, "60 frames per second"]]} />
            </Row>
            <Row label="Memory budget" hint="Command Center flags its own memory above this.">
              <Num value={draft.performance.budget_mb} min={50} max={4096} step={10} unit="MB" onChange={(v) => sub("performance", { budget_mb: v })} />
            </Row>
          </Section>
          {cat !== "all" && (
            <Panel title="Diagnostics">
              <Diagnostics />
            </Panel>
          )}
        </>
      )}
      {show("data") && (
        <Section title="Data and privacy">
          <Block terms="privacy local nothing leaves command lines" className="border-b border-line/60 px-4 py-2.5 text-dim">
            Command Center only records while it is open. Nothing leaves this PC, and command lines are never saved.
          </Block>
          <DataTools draft={draft} onImported={onImported} />
        </Section>
      )}
    </>
  );
}

export default function Settings() {
  const saved = useStore((s) => s.settings);
  const preview = useStore((s) => s.preview);
  const [cat, setCat] = useState<Category>("general");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Prefs | null>(saved);
  const [staged, setStaged] = useState<Prefs | null>(null);
  const [status, setStatus] = useState<SaveState>({ kind: "idle" });
  const [confirm, setConfirm] = useState<"all" | Category | null>(null);
  const [thumbs, setThumbs] = useState<boolean | null>(null);
  const [dbPath, setDbPath] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (saved && !draft) setDraft(saved);
  }, [saved, draft]);
  useEffect(() => {
    if (preview) return;
    void call<boolean>("thumbnails_available").then((v) => setThumbs(v ?? null));
    void call<{ path: string }>("database_info").then((d) => setDbPath(d?.path ?? null));
  }, [preview]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  // Every change is validated and saved by the backend shortly after it is made; list fields save when they lose focus.
  const persist = (next: Prefs) => {
    setDraft(next);
    if (timer.current) clearTimeout(timer.current);
    setStatus({ kind: "saving" });
    timer.current = setTimeout(async () => {
      const result = await saveSettings(next);
      if (!result) {
        setStatus({ kind: "failed" });
        return;
      }
      const adjusted = JSON.stringify(result) !== JSON.stringify(next);
      if (adjusted) setDraft(result);
      setStatus({ kind: "saved", adjusted });
    }, 450);
  };

  if (!draft) return <p className="p-5 text-dim">Loading settings</p>;

  const shown = staged ?? draft;
  const change = (next: Prefs) => (staged ? setStaged(next) : persist(next));
  const set = <K extends keyof Prefs>(k: K, v: Prefs[K]) => change({ ...shown, [k]: v });
  const sub = <K extends keyof Prefs>(k: K, patch: Partial<Prefs[K]>) => change({ ...shown, [k]: { ...(shown[k] as object), ...patch } as Prefs[K] });

  const reset = async (which: "all" | Category) => {
    setConfirm(null);
    const d = await call<Prefs>("default_settings");
    if (!d) return;
    if (which === "all") persist(d);
    else {
      const next = { ...draft };
      for (const k of owned[which]) (next as Record<string, unknown>)[k] = d[k];
      persist(next);
    }
    toast(which === "all" ? "Every setting is back to its default." : `${categories.find((c) => c[0] === which)![1]} is back to its defaults.`);
  };

  const q = query.trim().toLowerCase();
  const statusText = preview
    ? "Preview only: the desktop app saves settings."
    : staged
      ? "Imported settings aren't saved yet."
      : status.kind === "saving"
        ? "Saving"
        : status.kind === "saved"
          ? status.adjusted
            ? "Saved. Some values were moved into their allowed range."
            : "Saved"
          : status.kind === "failed"
            ? "Couldn't save. The previous settings are still in use."
            : "Changes save as you make them.";
  const current = categories.find((c) => c[0] === cat)!;

  return (
    <>
      <PageHeader
        page="settings"
        title="Settings"
        summary={
          <span role="status" className={status.kind === "failed" ? "text-alarm" : undefined}>
            {statusText}
          </span>
        }
      >
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search settings"
          aria-label="Search settings"
          className="h-7 w-64 rounded-[var(--radius-ctl)] bg-raised px-2 placeholder:text-faint"
        />
      </PageHeader>
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Settings categories" className="scroll-thin flex w-60 shrink-0 flex-col overflow-y-auto border-r border-line p-2 max-[900px]:w-44">
          {categories.map(([c, label, hint]) => (
            <button
              key={c}
              onClick={() => {
                setCat(c);
                setQuery("");
              }}
              aria-current={!q && cat === c ? "true" : undefined}
              className={`block w-full cursor-pointer rounded-[var(--radius-ctl)] px-3 py-1.5 text-left ${!q && cat === c ? "bg-raised" : "hover:bg-panel"}`}
            >
              <span className={!q && cat === c ? "text-ink" : "text-dim"}>{label}</span>
              <span className="t-small block truncate text-faint max-[900px]:hidden">{hint}</span>
            </button>
          ))}
          <div className="mt-auto space-y-2 px-3 pt-6 pb-2 t-small text-faint">
            <Button size="sm" variant="ghost" className="-ml-2.5" onClick={() => setConfirm("all")} disabled={preview || !!staged}>
              Restore all defaults
            </Button>
            <p>Command Center {__APP_VERSION__}</p>
            {dbPath && (
              <p className="t-path break-all" title="Settings and history are stored here">
                {dbPath}
              </p>
            )}
          </div>
        </nav>
        <div className="scroll-thin min-w-0 flex-1 overflow-y-auto p-5">
          <div className="max-w-3xl space-y-4">
            {staged && (
              <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-panel)] border border-warn/50 bg-warn/10 px-4 py-2.5">
                <span className="flex-1">Imported settings are shown below. Review them, then apply or cancel.</span>
                <Button onClick={() => setStaged(null)}>Cancel</Button>
                <Button
                  variant="primary"
                  onClick={() => {
                    persist(staged);
                    setStaged(null);
                  }}
                >
                  Apply
                </Button>
              </div>
            )}
            {q ? (
              <p className="text-dim">Settings matching "{query.trim()}"</p>
            ) : (
              <header className="flex flex-wrap items-end gap-3 pb-1">
                <div className="min-w-0 flex-1">
                  <h2 className="t-title">{current[1]}</h2>
                  <p className="text-dim">{current[2]}</p>
                </div>
                {owned[cat].length > 0 && (
                  <Button size="sm" variant="ghost" onClick={() => setConfirm(cat)} disabled={preview || !!staged}>
                    Reset {current[1].toLowerCase()} to defaults
                  </Button>
                )}
              </header>
            )}
            <Query.Provider value={q}>
              <div className="settings-results space-y-4">
                <Controls cat={q ? "all" : cat} draft={shown} set={set} sub={sub} onImported={setStaged} thumbs={thumbs} />
              </div>
              {q && <p className="settings-none hidden text-dim">No setting matches that. Try a shorter word.</p>}
            </Query.Provider>
          </div>
        </div>
      </div>
      {confirm && (
        <ConfirmDialog
          title={confirm === "all" ? "Restore every default?" : `Reset ${categories.find((c) => c[0] === confirm)![1].toLowerCase()}?`}
          confirmLabel="Reset"
          onConfirm={() => void reset(confirm)}
          onCancel={() => setConfirm(null)}
        >
          <p>
            {confirm === "all" ? "Every setting goes back to how Command Center ships." : "The settings in this category go back to how Command Center ships."} History, cached sizes and the audit log aren't touched.
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}
