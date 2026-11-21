import { useEffect, useMemo, useState } from "react";
import { attempt, navigate, saveSettings, toast, useStore, watchProcesses } from "../lib/store";
import { bytes, pct, plural } from "../lib/format";
import type { ActionResult, App, Instance, ProcessRow } from "../lib/types";
import { Badge, BasisBadge, basisDetail, Button, ConfirmDialog, Fact, Glyph } from "./ui";

type Pending = { kind: "close" | "force"; instance?: Instance } | null;

const kindLabel = { app: "Application", system: "Windows or background", project: "Development project" } as const;

function cpuText(a: { cpu: number | null; cpu_sustained?: number | null }) {
  return pct(a.cpu, 1);
}

/** Close and force-stop with their confirmations. Used by the inspector and by Overview quick actions. */
export function useAppActions(app: App | null) {
  const settings = useStore((s) => s.settings);
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    if (!app || !pending) return;
    setBusy(true);
    const command = pending.kind === "close" ? "close_app" : "force_stop_app";
    const r = await attempt<ActionResult>(command, { key: app.key, instance: pending.instance?.id ?? null });
    setBusy(false);
    setPending(null);
    if (r.ok) toast(r.value.message, r.value.ok ? "ok" : "warn");
    else toast(r.error, "alarm");
  };

  const canForce = settings?.apps.allow_force_stop ?? true;
  const windows = (i?: Instance) => (i ? i.windows.length : app?.instances.reduce((t, x) => t + x.windows.length, 0) ?? 0);
  const processes = (i?: Instance) => (i ? i.members.length : app?.process_count ?? 0);

  const dialog =
    app && pending ? (
      pending.kind === "close" ? (
        <ConfirmDialog
          title={`Close ${pending.instance?.label ?? app.name}?`}
          confirmLabel="Close"
          busy={busy}
          onConfirm={run}
          onCancel={() => setPending(null)}
        >
          <p>
            Command Center asks its {plural(windows(pending.instance), "window")} to close, the same as clicking the window's close button. The app can still ask to save, or
            refuse.
          </p>
          <p>
            It waits up to {settings?.safety.graceful_timeout_seconds ?? 8} s, then tells you whether {plural(processes(pending.instance), "process", "processes")} ended.
          </p>
        </ConfirmDialog>
      ) : (
        <ConfirmDialog
          title={`Force stop ${pending.instance?.label ?? app.name}?`}
          confirmLabel="Force stop"
          tone="danger"
          busy={busy}
          requireText={settings?.safety.force_confirm === "type_name" ? app.name : undefined}
          onConfirm={run}
          onCancel={() => setPending(null)}
        >
          <p>
            This ends {plural(processes(pending.instance), "process", "processes")} immediately, without asking the app. Unsaved work in it is lost.
          </p>
          <p>Each process is checked again just before it is ended. Protected Windows processes and those on your protected list are refused.</p>
        </ConfirmDialog>
      )
    ) : null;

  return {
    dialog,
    close: (instance?: Instance) => setPending({ kind: "close", instance }),
    force: (instance?: Instance) => setPending({ kind: "force", instance }),
    canForce,
    hasWindows: windows() > 0,
  };
}

async function switchTo(w: { handle: number; pid: number }) {
  const r = await attempt("focus_window", { handle: w.handle, pid: w.pid });
  if (!r.ok) toast(r.error, "warn");
}

function MemberTree({ instance, rows }: { instance: Instance; rows: Map<string, ProcessRow> }) {
  // Indent by parent within the instance, so the launcher sits above what it started.
  const ordered = useMemo(() => {
    const byPid = new Map(instance.members.map((m) => [m.pid, m]));
    const children = new Map<number, number[]>();
    const roots: number[] = [];
    for (const m of instance.members) {
      const parent = rows.get(`${m.pid}:${m.start}`)?.parent;
      if (parent != null && byPid.has(parent) && parent !== m.pid) {
        const list = children.get(parent) ?? [];
        list.push(m.pid);
        children.set(parent, list);
      } else roots.push(m.pid);
    }
    const out: { pid: number; depth: number }[] = [];
    const seen = new Set<number>();
    const visit = (pid: number, depth: number) => {
      if (seen.has(pid) || out.length > 400) return;
      seen.add(pid);
      out.push({ pid, depth });
      for (const c of children.get(pid) ?? []) visit(c, depth + 1);
    };
    roots.forEach((r) => visit(r, 0));
    return out.map((o) => ({ ...o, member: byPid.get(o.pid)! }));
  }, [instance, rows]);

  return (
    <ul className="t-small">
      {ordered.map(({ member, depth }) => {
        const row = rows.get(`${member.pid}:${member.start}`);
        return (
          <li key={`${member.pid}:${member.start}`} className="grid grid-cols-[1fr_64px_52px] items-center gap-2 py-0.5" title={basisDetail(member.basis)}>
            <span className="truncate" style={{ paddingLeft: depth * 12 }}>
              {depth > 0 && <span className="text-faint">└ </span>}
              {row?.name ?? `PID ${member.pid}`} <span className="text-faint">{member.pid}</span>
              {member.basis === "parent" && <span className="text-faint">, started by it</span>}
            </span>
            <span className="text-right">{bytes(row?.ram)}</span>
            <span className="text-right text-dim">{pct(row?.cpu, 1)}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function AppInspector({ app, compact }: { app: App; compact?: boolean }) {
  useEffect(() => watchProcesses(), []);
  const processes = useStore((s) => s.processes);
  const settings = useStore((s) => s.settings);
  const rows = useMemo(() => new Map((processes ?? []).map((p) => [`${p.pid}:${p.start}`, p])), [processes]);
  const actions = useAppActions(app);
  const [open, setOpen] = useState<string | null>(app.instances.length === 1 ? app.instances[0].id : null);

  const toggleExcluded = async () => {
    if (!settings) return;
    const list = settings.apps.excluded.filter((n) => n.toLowerCase() !== app.name.toLowerCase());
    if (!app.excluded) list.push(app.name);
    const saved = await saveSettings({ ...settings, apps: { ...settings.apps, excluded: list } });
    if (saved) toast(app.excluded ? `${app.name} is back in rankings and findings.` : `${app.name} is left out of rankings and findings.`);
  };

  const openLocation = async () => {
    if (!app.path) return;
    const dir = app.path.replace(/\\[^\\]+$/, "");
    const r = await attempt("open_folder", { path: dir });
    if (!r.ok) toast(r.error, "alarm");
  };

  return (
    <div className="flex flex-col gap-4 p-4">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="t-title break-words">{app.name}</h2>
          {app.hung && <Badge tone="alarm">Not responding</Badge>}
          {app.excluded && <Badge>Excluded</Badge>}
        </div>
        <p className="pt-1 text-dim">
          {kindLabel[app.kind]}, {plural(app.process_count, "process", "processes")}
          {app.instances.length > 1 && `, ${plural(app.instances.length, "instance")}`}
        </p>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <div>
          <div className="t-small text-dim" title="Sum of private memory of its processes. Shared memory isn't included.">
            Memory
          </div>
          <div className="t-readout" style={{ color: "var(--color-ram)" }}>
            {bytes(app.ram)}
          </div>
        </div>
        <div>
          <div className="t-small text-dim" title="Share of total CPU across all cores, now">
            CPU now
          </div>
          <div className="t-readout" style={{ color: "var(--color-cpu)" }}>
            {cpuText(app)}
          </div>
        </div>
        <div>
          <div className="t-small text-dim" title="Average over the last minute, and the highest reading in that minute">
            Last minute
          </div>
          <div className="t-heading pt-1">
            {app.cpu_sustained == null ? "Measuring" : `${pct(app.cpu_sustained, 1)} average`}
          </div>
          <div className="t-small text-dim">peak {pct(app.cpu_peak, 1)}</div>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button onClick={() => actions.close()} disabled={!actions.hasWindows} title={actions.hasWindows ? "Ask its windows to close" : "It has no windows to ask"}>
          Close
        </Button>
        <Button variant="danger" onClick={() => actions.force()} disabled={!actions.canForce} title={actions.canForce ? "End all its processes now" : "Turned off in Settings"}>
          Force stop
        </Button>
        {compact && (
          <Button variant="ghost" onClick={() => navigate("resources", app.key)}>
            Open in resource manager
          </Button>
        )}
        {app.project && (
          <Button variant="ghost" onClick={() => navigate("dev", app.key)}>
            Open project
          </Button>
        )}
        {app.path && !compact && (
          <Button variant="ghost" onClick={openLocation}>
            Show file location
          </Button>
        )}
        {!compact && (
          <Button variant="ghost" onClick={toggleExcluded}>
            {app.excluded ? "Include in rankings" : "Exclude from rankings"}
          </Button>
        )}
      </div>

      <dl className="border-t border-line pt-3">
        <Fact label="Identified by">
          <span className="flex flex-wrap items-center gap-2">
            <BasisBadge basis={app.basis} />
            <span className="text-dim">{basisDetail(app.basis)}</span>
          </span>
          {app.name_inferred && <span className="block pt-1 text-dim">The name comes from where it is installed, not from the file itself.</span>}
          {app.inferred_members > 0 && (
            <span className="block pt-1 text-dim">
              {plural(app.inferred_members, "process", "processes")} counted here because this app started them.
            </span>
          )}
        </Fact>
        {app.publisher && (
          <Fact label="Publisher">
            {app.publisher} <span className="text-faint">(from file details, not a verified signature)</span>
          </Fact>
        )}
        {app.package && <Fact label="Package">{app.package}</Fact>}
        {app.path && (
          <Fact label="Program file" mono>
            {app.path}
          </Fact>
        )}
        {app.project && (
          <Fact label="Project folder" mono>
            {app.project}
          </Fact>
        )}
      </dl>

      <section>
        <h3 className="t-heading pb-1">{app.instances.length > 1 ? "Instances" : "Processes"}</h3>
        {app.instances.length > 1 && (app.name.includes("Chrome") || app.name.includes("Visual Studio Code")) && (
          <p className="pb-2 t-small text-dim">One main process serves all of its windows, so memory can't be split per window.</p>
        )}
        <ul className="divide-y divide-line rounded-[var(--radius-panel)] border border-line">
          {app.instances.map((inst) => {
            const expanded = open === inst.id || app.instances.length === 1;
            return (
              <li key={inst.id} className="px-3 py-2">
                <div className="flex items-center gap-2">
                  <button
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                    aria-expanded={expanded}
                    onClick={() => setOpen(expanded ? null : inst.id)}
                  >
                    <span className="text-faint"><Glyph name={expanded ? "down" : "right"} size={12} /></span>
                    <span className="truncate">{inst.label ?? `Instance started as PID ${inst.id.split(":")[0]}`}</span>
                  </button>
                  <span className="t-small text-dim">{plural(inst.members.length, "process", "processes")}</span>
                  <span className="w-16 text-right">{bytes(inst.ram)}</span>
                  {app.instances.length > 1 && (
                    <>
                      <Button size="sm" variant="ghost" disabled={!inst.windows.length} onClick={() => actions.close(inst)}>
                        Close
                      </Button>
                      <Button size="sm" variant="ghost" disabled={!actions.canForce} onClick={() => actions.force(inst)} className="text-alarm">
                        Stop
                      </Button>
                    </>
                  )}
                </div>
                {inst.windows.length > 0 && expanded && (
                  <ul className="pt-1 pl-5 t-small text-dim">
                    {inst.windows.map((w) => (
                      <li key={w.handle} className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate">
                          Window: {w.title} {w.hung && <span className="text-alarm">(not responding)</span>}
                          {w.focused && <span className="text-ok"> (focused)</span>}
                        </span>
                        <button className="shrink-0 cursor-pointer text-accent hover:underline" onClick={() => void switchTo(w)}>
                          Switch to
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {expanded && (
                  <div className="pt-2 pl-5">
                    {processes ? <MemberTree instance={inst} rows={rows} /> : <p className="t-small text-dim">Reading processes</p>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      {actions.dialog}
    </div>
  );
}
