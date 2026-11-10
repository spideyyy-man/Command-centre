import { useEffect, useState, type ReactNode } from "react";
import { call, setIntervalMs, useStore } from "../lib/store";
import { bytes } from "../lib/format";
import type { Settings as SettingsData, Thresholds } from "../lib/types";

const intervals = [500, 1000, 2000, 5000, 10_000];

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex items-center justify-between gap-6 py-1.5">
      <span>
        {label}
        {hint && <span className="block text-dim">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

const fields: { key: keyof Thresholds; label: string; hint: string; min: number; max: number; step: number; unit: string }[] = [
  { key: "app_memory_gb", label: "Large application", hint: "Report apps using at least this much memory", min: 0.1, max: 64, step: 0.1, unit: "GB" },
  { key: "drive_free_pct", label: "Low drive space", hint: "Warn when free space falls below this", min: 1, max: 50, step: 1, unit: "%" },
  { key: "cpu_pct", label: "High CPU", hint: "Warn when total CPU stays above this", min: 10, max: 100, step: 1, unit: "%" },
  { key: "memory_pct", label: "High memory", hint: "Warn when memory stays above this", min: 10, max: 100, step: 1, unit: "%" },
  { key: "sustain_seconds", label: "Must last at least", hint: "Ignores spikes shorter than this", min: 3, max: 3600, step: 1, unit: "s" },
];

export default function Settings() {
  const preview = useStore((s) => s.preview);
  const intervalMs = useStore((s) => s.intervalMs);
  const warnings = useStore((s) => s.warnings);
  const timings = useStore((s) => s.frame?.system.timings);
  const [data, setData] = useState<SettingsData | null>(null);
  const [db, setDb] = useState<{ path: string; bytes: number } | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const refreshDb = () => call<{ path: string; bytes: number }>("database_info").then((d) => setDb(d ?? null));
  useEffect(() => {
    if (preview) return;
    void call<SettingsData>("get_settings").then((s) => setData(s ?? null));
    void refreshDb();
  }, [preview]);

  const save = async () => {
    if (!data) return;
    await call("set_settings", { settings: data });
    setStatus("Settings saved.");
  };
  const clear = async () => {
    await call("clear_history");
    setConfirmClear(false);
    setStatus("History cleared.");
    void refreshDb();
  };
  const setThreshold = (key: keyof Thresholds, value: number) =>
    setData((d) => (d ? { ...d, thresholds: { ...d.thresholds, [key]: value } } : d));

  return (
    <>
      <header className="border-b border-line px-3 py-1.5">
        <h1 className="text-[15px] font-semibold">Settings</h1>
      </header>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="max-w-2xl p-3">
          <h2 className="pb-1 text-[14px] font-medium">Updates</h2>
          <Field label="Refresh every" hint="Faster updates use a little more CPU">
            <select value={intervalMs} onChange={(e) => setIntervalMs(Number(e.target.value))} className="bg-raised px-2 py-1">
              {intervals.map((ms) => (
                <option key={ms} value={ms}>{ms / 1000} s</option>
              ))}
            </select>
          </Field>

          <h2 className="pt-4 pb-1 text-[14px] font-medium">Alerts</h2>
          {data ? (
            <>
              {fields.map((f) => (
                <Field key={f.key} label={f.label} hint={f.hint}>
                  <span className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={f.min}
                      max={f.max}
                      step={f.step}
                      value={data.thresholds[f.key]}
                      onChange={(e) => setThreshold(f.key, Math.min(f.max, Math.max(f.min, Number(e.target.value) || f.min)))}
                      className="w-20 bg-raised px-2 py-1 text-right"
                    />
                    <span className="w-6 text-dim">{f.unit}</span>
                  </span>
                </Field>
              ))}
              <Field label="Keep history for" hint="Older data is removed automatically">
                <span className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={1}
                    max={90}
                    value={data.retention_days}
                    onChange={(e) => setData({ ...data, retention_days: Math.min(90, Math.max(1, Number(e.target.value) || 1)) })}
                    className="w-20 bg-raised px-2 py-1 text-right"
                  />
                  <span className="w-6 text-dim">days</span>
                </span>
              </Field>
              <button onClick={save} className="mt-2 cursor-pointer bg-raised px-3 py-1.5">Save settings</button>
            </>
          ) : (
            <p className="text-dim">{preview ? "Available in the desktop app." : "Loading"}</p>
          )}
          {status && <p role="status" className="pt-2 text-disk">{status}</p>}

          <h2 className="pt-5 pb-1 text-[14px] font-medium">Your data</h2>
          <p className="text-dim">Command Center only records while it is open and doesn't start with Windows. Nothing leaves this PC, and command lines are never saved.</p>
          {db && (
            <p className="py-2">
              History file, {bytes(db.bytes)}:
              <span className="block font-mono text-[11px] break-all text-dim">{db.path}</span>
            </p>
          )}
          {!confirmClear ? (
            <button onClick={() => setConfirmClear(true)} disabled={preview} className="cursor-pointer border border-line px-3 py-1.5 disabled:opacity-40">Clear history</button>
          ) : (
            <div className="flex items-center gap-2">
              <span>Remove all recorded history? Settings are kept.</span>
              <button onClick={clear} className="cursor-pointer bg-alarm px-3 py-1.5 font-medium text-ground">Clear history</button>
              <button onClick={() => setConfirmClear(false)} className="cursor-pointer bg-raised px-3 py-1.5">Keep it</button>
            </div>
          )}

          <h2 className="pt-5 pb-1 text-[14px] font-medium">Diagnostics</h2>
          <p className="text-dim">
            Last reading took {timings ? `${timings.pdh_ms.toFixed(1)} ms for hardware counters and ${timings.process_ms.toFixed(1)} ms for processes` : "–"}.
          </p>
          {warnings.length > 0 && (
            <ul className="pt-1">
              {warnings.map((w, i) => (
                <li key={i} className="text-alarm">{w}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </>
  );
}
