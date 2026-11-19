import { useEffect, useMemo, useState, type ReactNode } from "react";
import { call, useStore } from "../lib/store";
import { bytes, pct, plural, rate } from "../lib/format";
import type { AppSeries, AppUse, HistoryEvent, Summary } from "../lib/types";
import { filterEvents, type EventKind, type EventSeverity } from "../lib/events";
import { Badge, Button, Empty, PageHeader, Panel, Tabs } from "../components/ui";
import { FindingList, subjectTarget } from "../components/Findings";
import HistoryCharts, { Chart } from "../views/HistoryCharts";

const ranges: [number, string][] = [
  [3600, "1 hour"],
  [6 * 3600, "6 hours"],
  [86_400, "24 hours"],
  [7 * 86_400, "7 days"],
  [30 * 86_400, "30 days"],
  [90 * 86_400, "90 days"],
];

function Tile({ label, value, detail, tone }: { label: string; value: ReactNode; detail?: ReactNode; tone?: string }) {
  return (
    <div className="min-w-0 rounded-[var(--radius-panel)] border border-line bg-panel px-3.5 py-2.5">
      <div className="t-small text-dim">{label}</div>
      <div className="t-readout truncate" style={{ color: tone }}>
        {value}
      </div>
      {detail && <div className="t-small truncate text-faint">{detail}</div>}
    </div>
  );
}

function SummaryTiles({ seconds }: { seconds: number }) {
  const [s, setS] = useState<Summary | null>(null);
  const limits = useStore((x) => x.settings?.thresholds);
  useEffect(() => {
    let live = true;
    void call<Summary>("history_summary", { seconds }).then((v) => live && setS(v ?? null));
    return () => {
      live = false;
    };
  }, [seconds]);
  if (!s) return <p className="text-dim">Reading history</p>;
  if (!s.minutes)
    return (
      <div className="rounded-[var(--radius-panel)] border border-line bg-panel">
        <Empty title="Nothing recorded in this period">History is recorded only while Command Center is open.</Empty>
      </div>
    );
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <Tile label="Recorded" value={plural(s.minutes, "minute")} detail="While Command Center was open" />
      <Tile label="CPU" value={pct(s.cpu_average)} detail={`average, peak ${pct(s.cpu_peak)}`} tone="var(--color-cpu)" />
      <Tile label="Memory in use" value={pct(s.ram_average)} detail={`average, peak ${pct(s.ram_peak)}`} tone="var(--color-ram)" />
      <Tile
        label="Above your limits"
        value={plural(s.minutes_cpu_high + s.minutes_ram_high, "minute")}
        detail={`CPU over ${limits?.cpu_pct ?? 90}%: ${s.minutes_cpu_high}, memory over ${limits?.memory_pct ?? 90}%: ${s.minutes_ram_high}`}
        tone={s.minutes_cpu_high + s.minutes_ram_high ? "var(--color-warn)" : undefined}
      />
      <Tile label="Disk traffic peak" value={rate(s.disk_peak)} tone="var(--color-disk)" />
      <Tile label="Network peak" value={rate(s.net_peak)} tone="var(--color-net)" />
    </div>
  );
}

function AppHistory({ app: { key, name }, seconds, onClose }: { app: AppUse; seconds: number; onClose: () => void }) {
  const [data, setData] = useState<AppSeries | null>(null);
  useEffect(() => {
    let live = true;
    // By identity key: two programs with the same name have separate histories.
    void call<AppSeries>("history_app", { key, seconds }).then((d) => live && setData(d ?? null));
    return () => {
      live = false;
    };
  }, [key, seconds]);
  return (
    <Panel
      title={`${name} over this period`}
      action={
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      }
    >
      {!data || data.t.length < 2 ? (
        <p className="px-3.5 py-3 text-dim">Not enough recorded minutes for a chart. Application history is kept once a minute for the biggest users only.</p>
      ) : (
        <div className="flex h-56 flex-col">
          <Chart label="Memory" color="#4fc3e8" percent={false} format={(v) => bytes(v)} t={data.t} values={data.ram} resolution={60} last={false} syncKey="app" />
          <Chart label="CPU" color="#f2b84b" percent={false} format={(v) => pct(v, 1)} t={data.t} values={data.cpu} resolution={60} last syncKey="app" floor={5} />
        </div>
      )}
    </Panel>
  );
}

function AppActivity({ seconds, picked, onPick }: { seconds: number; picked: AppUse | null; onPick: (app: AppUse | null) => void }) {
  const [apps, setApps] = useState<AppUse[]>([]);
  const [rank, setRank] = useState<"memory" | "cpu">("memory");
  useEffect(() => {
    let live = true;
    void call<AppUse[]>("history_apps", { seconds }).then((a) => live && setApps(a ?? []));
    return () => {
      live = false;
    };
  }, [seconds]);
  const rows = useMemo(() => [...apps].sort((a, b) => (rank === "memory" ? b.average - a.average : (b.cpu_average ?? -1) - (a.cpu_average ?? -1))), [apps, rank]);
  const max = Math.max(1, ...rows.map((a) => (rank === "memory" ? a.average : (a.cpu_average ?? 0))));
  return (
    <Panel
      title="Application activity"
      action={
        <Tabs
          label="Rank by"
          value={rank}
          onChange={setRank}
          options={[
            ["memory", "Memory"],
            ["cpu", "CPU"],
          ]}
        />
      }
    >
      {rows.length === 0 ? (
        <Empty title="Nothing recorded yet">Applications are recorded once a minute while Command Center is open.</Empty>
      ) : (
        <ul className="divide-y divide-line/60">
          {rows.slice(0, 12).map((a) => {
            const v = rank === "memory" ? a.average : (a.cpu_average ?? 0);
            return (
              <li key={a.key}>
                <button onClick={() => onPick(picked?.key === a.key ? null : a)} aria-pressed={picked?.key === a.key} className={`w-full cursor-pointer px-3.5 py-2 text-left ${picked?.key === a.key ? "bg-raised" : "hover:bg-hover/40"}`}>
                  <span className="flex justify-between gap-3">
                    <span className="truncate">{a.name}</span>
                    <span>{rank === "memory" ? bytes(a.average) : pct(a.cpu_average, 1)}</span>
                  </span>
                  <span className="mt-1 block h-1 overflow-hidden rounded-full bg-raised">
                    <span className="block h-full rounded-full" style={{ width: `${(v / max) * 100}%`, background: rank === "memory" ? "var(--color-ram)" : "var(--color-cpu)" }} />
                  </span>
                  <span className="t-small block pt-1 text-faint">
                    {rank === "memory" ? `peak ${bytes(a.peak)}` : `peak ${pct(a.cpu_peak, 1)}`}, seen for {plural(a.minutes, "minute")}
                    {a.key.startsWith("legacy:") && " · recorded before program identity was stored, matched by name only"}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

const dayLabel = (t: number) => new Date(t * 1000).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
const timeLabel = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function Timeline({ seconds }: { seconds: number }) {
  const [events, setEvents] = useState<HistoryEvent[] | null>(null);
  const [severity, setSeverity] = useState<EventSeverity>("all");
  const [kind, setKind] = useState<EventKind>("all");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void call<HistoryEvent[]>("history_events", { seconds }).then((e) => live && setEvents(e ?? []));
    return () => {
      live = false;
    };
  }, [seconds]);
  const shown = useMemo(() => filterEvents(events ?? [], severity, kind, query).sort((a, b) => b.t - a.t), [events, severity, kind, query]);
  const days = useMemo(() => {
    const out: [string, HistoryEvent[]][] = [];
    for (const e of shown) {
      const d = dayLabel(e.t);
      if (out.length && out[out.length - 1][0] === d) out[out.length - 1][1].push(e);
      else out.push([d, [e]]);
    }
    return out;
  }, [shown]);
  return (
    <Panel title="Timeline">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3.5 py-2">
        <Tabs
          label="Severity"
          value={severity}
          onChange={setSeverity}
          options={[
            ["all", "All"],
            ["warning", "Warnings"],
            ["info", "Notes"],
          ]}
        />
        <Tabs
          label="About"
          value={kind}
          onChange={setKind}
          options={[
            ["all", "Everything"],
            ["app", "Apps"],
            ["project", "Projects"],
            ["drive", "Drives"],
            ["system", "System"],
          ]}
        />
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search events" aria-label="Search events" className="h-7 w-48 rounded-[var(--radius-ctl)] bg-raised px-2 placeholder:text-faint" />
      </div>
      {!events ? (
        <p className="px-3.5 py-3 text-dim">Reading events</p>
      ) : !shown.length ? (
        <Empty title={events.length ? "No events match" : "No events in this period"}>
          {events.length ? "Try another filter." : "Warnings are logged the moment they first appear, and dev projects when they start or stop, while Command Center is open."}
        </Empty>
      ) : (
        <ol className="px-3.5 py-2">
          {days.map(([day, list]) => (
            <li key={day} className="pb-2">
              <h3 className="sticky top-0 bg-panel py-1 t-small text-faint">{day}</h3>
              <ol className="border-l border-line pl-4">
                {list.map((e) => {
                  const id = `${e.t}-${e.text}`;
                  const [k, ...rest] = (e.subject ?? "").split(":");
                  const target = subjectTarget(k, rest.join(":"));
                  const expanded = open === id;
                  return (
                    <li key={id} className="relative py-1.5">
                      <span aria-hidden className="absolute top-3 -left-[21px] h-2 w-2 rounded-full border border-panel" style={{ background: e.severity === "warning" ? "var(--color-warn)" : "var(--color-line-strong)" }} />
                      <div className="flex items-start gap-3">
                        <span className="w-12 shrink-0 t-small text-faint">{timeLabel(e.t)}</span>
                        <button className="min-w-0 flex-1 cursor-pointer text-left" onClick={() => setOpen(expanded ? null : id)} aria-expanded={expanded}>
                          {e.text}
                        </button>
                        {e.severity === "warning" && <Badge tone="warn">Warning</Badge>}
                      </div>
                      {expanded && (
                        <div className="space-y-1 pt-1 pl-15 t-small text-dim">
                          {e.evidence.length ? e.evidence.map((x) => <p key={x}>{x}</p>) : <p>Recorded before evidence was stored with events.</p>}
                          <p className="text-faint">Recorded {new Date(e.t * 1000).toLocaleString()}. This is what was observed then; it says nothing about the cause.</p>
                          {target && (
                            <Button size="sm" variant="ghost" onClick={target.go}>
                              {target.label}
                            </Button>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

export default function Insights() {
  const retention = useStore((s) => s.settings?.retention_days ?? 7);
  const insights = useStore((s) => s.insights);
  const [seconds, setSeconds] = useState(3600);
  const [app, setApp] = useState<AppUse | null>(null);
  const options = ranges.filter(([s]) => s <= Math.max(3600, retention * 86_400)).map(([s, l]) => [String(s), l] as [string, string]);

  return (
    <>
      <PageHeader page="insights" title="Insights and history" summary={`What happened on this PC and what to look at. Kept for ${plural(retention, "day")}; change this in Settings.`}>
        <Tabs label="Period" value={String(seconds)} onChange={(v) => setSeconds(Number(v))} options={options} />
      </PageHeader>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1500px] space-y-4 p-5">
          <SummaryTiles seconds={seconds} />
          <Panel title="Right now">
            <FindingList insights={insights ?? []} />
          </Panel>
          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_400px]">
            <div className="min-w-0 space-y-4">
              <Panel title="System history">
                <HistoryCharts seconds={seconds} />
              </Panel>
              {app && <AppHistory app={app} seconds={seconds} onClose={() => setApp(null)} />}
            </div>
            <AppActivity seconds={seconds} picked={app} onPick={setApp} />
          </div>
          <Timeline seconds={seconds} />
        </div>
      </div>
    </>
  );
}
