import { useEffect, useMemo, useState, type ReactNode } from "react";
import { call, useStore, watchDev } from "../lib/store";
import { ago, bytes, pct } from "../lib/format";
import { tailOfPath } from "../lib/gaps";
import type { DevSnapshot, ProbeResult, Server } from "../lib/types";

const GRID = "minmax(130px,1fr) 62px minmax(130px,1.1fr) minmax(120px,1fr) 62px 56px 76px minmax(90px,.8fr) minmax(180px,2fr)";

const scopeLabel: Record<Server["scope"], string> = {
  loopback: "This PC only",
  all_interfaces: "All networks",
  specific_address: "One address",
};

const hostOf = (s: Server) => (s.scope === "loopback" ? "localhost" : s.binds.join(", "));

const DEV_KINDS = new Set(["web", "database", "runtime", "container", "tool"]);

function Stat({ value, label, alert }: { value: number | null; label: string; alert?: boolean }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <span className={`text-[20px] font-medium ${alert && value ? "text-alarm" : ""}`}>{value ?? "–"}</span>
      <span className="text-dim">{label}</span>
    </div>
  );
}

function Confidence({ server }: { server: Server }) {
  if (server.confidence === "none") return <span className="text-dim">{server.service}</span>;
  return (
    <span title={`Identification confidence: ${server.confidence}`} className={server.confidence === "high" ? "" : "is-estimate"}>
      {server.service}
    </span>
  );
}

const probeText: Record<ProbeResult["state"], { text: string; ok: boolean }> = {
  responding: { text: "Responding", ok: true },
  accepting: { text: "Accepting", ok: true },
  no_connection: { text: "Not reachable", ok: false },
  no_http_response: { text: "No HTTP reply", ok: false },
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-line px-3 py-2">
      <h2 className="pb-1 font-medium">{title}</h2>
      {children}
    </section>
  );
}

function Problems({ dev }: { dev: DevSnapshot }) {
  if (!dev.conflicts.length && !dev.duplicates.length) return null;
  return (
    <Section title="Needs a look">
      <ul>
        {dev.conflicts.map((c) => (
          <li key={c.port} className="py-0.5">
            <span className="text-alarm">Port {c.port}</span> is held by more than one process: PIDs {c.pids.join(", ")}.
          </li>
        ))}
        {dev.duplicates.map((d) => (
          <li key={d.project + d.service} className="py-0.5">
            <span className="text-alarm">{d.service}</span> is running more than once for <span className="font-mono text-[11px]">{d.project}</span>, on ports {d.ports.join(", ")}.
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Runtimes({ dev }: { dev: DevSnapshot }) {
  const groups = useMemo(() => {
    const map = new Map<string, { count: number; ram: number; cpu: number | null; ports: number }>();
    for (const r of dev.runtimes) {
      const g = map.get(r.service) ?? { count: 0, ram: 0, cpu: null, ports: 0 };
      g.count += 1;
      g.ram += r.ram;
      // Stays unknown until at least one process reports CPU; an unread one adds nothing rather than a zero.
      if (r.cpu != null) g.cpu = (g.cpu ?? 0) + r.cpu;
      g.ports += r.ports.length;
      map.set(r.service, g);
    }
    return [...map.entries()].sort((a, b) => b[1].ram - a[1].ram);
  }, [dev.runtimes]);
  return (
    <Section title="Developer tools running">
      {groups.length === 0 && <p className="text-dim">No developer tools are running.</p>}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-x-6">
        {groups.map(([service, g]) => (
          <div key={service} className="flex justify-between gap-3 py-0.5">
            <span>
              {service} <span className="text-dim">{g.count}</span>
            </span>
            <span className="text-dim">
              {bytes(g.ram)}, {pct(g.cpu, 1)}
            </span>
          </div>
        ))}
      </div>
    </Section>
  );
}

export default function LocalServers() {
  useEffect(() => watchDev(), []);
  const dev = useStore((s) => s.dev);
  const [devOnly, setDevOnly] = useState(true);
  const [probes, setProbes] = useState<Map<number, ProbeResult>>(new Map());
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);

  const rows = useMemo(() => (dev?.servers ?? []).filter((s) => !devOnly || DEV_KINDS.has(s.kind)), [dev, devOnly]);
  const counts = useMemo(() => {
    const servers = dev?.servers ?? [];
    return {
      web: servers.filter((s) => s.kind === "web").length,
      total: new Set(servers.map((s) => s.port)).size,
      open: servers.filter((s) => s.scope === "all_interfaces").length,
    };
  }, [dev]);

  const check = async () => {
    setChecking(true);
    const targets = [...new Map(rows.map((s) => [s.port, { port: s.port, http: s.kind === "web" }])).values()];
    const results = await call<ProbeResult[]>("check_servers", { targets });
    setChecking(false);
    if (results) {
      setProbes(new Map(results.map((r) => [r.port, r])));
      setCheckedAt(Date.now() / 1000);
    }
  };

  return (
    <>
      <header className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-line px-4 py-1.5">
        <h2 className="t-heading">Listening ports</h2>
        <Stat value={dev ? counts.web : null} label="dev servers" />
        <Stat value={dev ? counts.total : null} label="ports listening" />
        <Stat value={dev ? counts.open : null} label="open to all networks" />
        <Stat value={dev ? dev.conflicts.length : null} label="conflicts" alert />
        <Stat value={dev ? dev.duplicates.length : null} label="duplicates" alert />
        <div className="ml-auto flex items-center gap-3">
          <label className="flex cursor-pointer items-center gap-1.5 text-dim">
            <input type="checkbox" checked={devOnly} onChange={(e) => setDevOnly(e.target.checked)} />
            Hide Windows and unknown
          </label>
          <button onClick={check} disabled={checking || !rows.length} className="cursor-pointer bg-raised px-2 py-1 disabled:opacity-50" title="Connects to each port on this PC once. Web servers also get one HTTP request.">
            {checking ? "Checking" : "Check responses"}
          </button>
          <span className="t-small text-faint">{checkedAt ? `Checked ${ago(checkedAt)}` : "Checked only when you ask"}</span>
        </div>
      </header>
      <div className="scroll-thin min-h-0 flex-1 overflow-auto">
        {dev && <Problems dev={dev} />}
        {dev && <Runtimes dev={dev} />}
        <div role="table" aria-label="Listening ports" className="min-w-[1000px]">
          <div role="row" className="sticky top-0 z-10 grid gap-x-2 border-b border-line bg-ground px-3 py-1 text-dim" style={{ gridTemplateColumns: GRID }}>
            {["Host", "Port", "Service", "Reachable from", "PID", "CPU", "Memory", "State", "Project folder"].map((h) => (
              <span role="columnheader" key={h}>{h}</span>
            ))}
          </div>
          {rows.map((s) => {
            const probe = probes.get(s.port);
            return (
              <div role="row" key={`${s.pid}:${s.port}`} className="grid items-center gap-x-2 px-3 py-[3px] hover:bg-panel" style={{ gridTemplateColumns: GRID }}>
                <span className="truncate" title={s.binds.join(", ")}>{hostOf(s)}</span>
                <span className="font-medium">{s.port}</span>
                <span className="truncate" title={s.process}><Confidence server={s} /></span>
                <span className={`truncate ${s.scope === "all_interfaces" ? "text-cpu" : "text-dim"}`}>{scopeLabel[s.scope]}</span>
                <span className="text-dim">{s.pid}</span>
                <span>{pct(s.cpu, 1)}</span>
                <span>{bytes(s.ram)}</span>
                <span className={probe && !probeText[probe.state].ok ? "truncate text-alarm" : "truncate text-dim"} title={probe ? `${probe.ms} ms` : undefined}>
                  {probe ? probeText[probe.state].text : "Listening"}
                </span>
                <span className="truncate font-mono text-[11px] text-dim" title={s.project ?? undefined}>{s.project ? tailOfPath(s.project) : "–"}</span>
              </div>
            );
          })}
          {dev && !rows.length && <p className="p-3 text-dim">No development servers are running. Turn off the filter to see every listening port.</p>}
          {!dev && <p className="p-3 text-dim">Reading listening ports</p>}
        </div>
      </div>
    </>
  );
}
