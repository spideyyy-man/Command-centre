import { useEffect, useMemo, useState } from "react";
import { call, navigate, useStore } from "../lib/store";
import { bytes, pct, plural, rate } from "../lib/format";
import type { AppSeries, AppUse, HistoryEvent, Summary } from "../lib/types";
import { Button, Empty, PageHeader, Panel, Tabs } from "../components/ui";
import HistoryCharts, { Chart, dateLabel } from "../views/HistoryCharts";
import { FindingList } from "./Overview";

const ranges: [number, string][] = [
  [3600, "1 hour"],
  [6 * 3600, "6 hours"],
  [86_400, "24 hours"],
  [7 * 86_400, "7 days"],
  [30 * 86_400, "30 days"],
  [90 * 86_400, "90 days"],
];

function SummaryFacts({ seconds }: { seconds: number }) {
  const [s, setS] = useState<Summary | null>(null);
  const limits = useStore((x) => x.settings?.thresholds);
  useEffect(() => {
    void call<Summary>("history_summary", { seconds }).then((v) => setS(v ?? null));
  }, [seconds]);
  if (!s) return <p className="px-3.5 py-3 text-dim">Reading history</p>;
  if (!s.minutes) return <Empty title="Nothing recorded in this period">History is recorded only while Command Center is open.</Empty>;
  const facts = [
    `Recorded for ${plural(s.minutes, "minute")} of this period.`,
    `CPU averaged ${pct(s.cpu_average)} and peaked at ${pct(s.cpu_peak)}.`,
    `Memory averaged ${pct(s.ram_average)} in use and peaked at ${pct(s.ram_peak)}.`,
    s.minutes_cpu_high ? `CPU averaged above your ${limits?.cpu_pct ?? 90}% limit for ${plural(s.minutes_cpu_high, "minute")}.` : null,
    s.minutes_ram_high ? `Memory averaged above your ${limits?.memory_pct ?? 90}% limit for ${plural(s.minutes_ram_high, "minute")}.` : null,
    s.disk_peak != null ? `Disk traffic peaked at ${rate(s.disk_peak)}.` : null,
    s.net_peak != null ? `Network traffic peaked at ${rate(s.net_peak)}.` : null,
  ].filter(Boolean) as string[];
  return (
    <ul className="space-y-1 px-3.5 py-3">
      {facts.map((f) => (
        <li key={f}>{f}</li>
      ))}
    </ul>
  );
}

function AppHistory({ name, seconds, onClose }: { name: string; seconds: number; onClose: () => void }) {
  const [data, setData] = useState<AppSeries | null>(null);
  useEffect(() => {
    void call<AppSeries>("history_app", { name, seconds }).then((d) => setData(d ?? null));
  }, [name, seconds]);
  const mb = useMemo(() => data?.ram ?? [], [data]);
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
        <p className="px-3.5 py-3 text-dim">Not enough recorded minutes for a chart. Application history is kept for the biggest users only, once a minute.</p>
      ) : (
        <div className="flex h-56 flex-col">
          <Chart label="Memory" color="#4fc3e8" percent={false} format={(v) => bytes(v)} t={data.t} values={mb} resolution={60} last={false} syncKey="app" />
          <Chart label="CPU" color="#f2b84b" percent={false} format={(v) => pct(v, 1)} t={data.t} values={data.cpu} resolution={60} last syncKey="app" />
        </div>
      )}
    </Panel>
  );
}

function subjectLink(subject: string | null): (() => void) | null {
  if (!subject) return null;
  const [kind, ...rest] = subject.split(":");
  const key = rest.join(":");
  if (kind === "app") return () => navigate("resources", key);
  if (kind === "project") return () => navigate("dev", key);
  if (kind === "drive") return () => navigate("storage", key);
  return null;
}

function EventLog({ seconds }: { seconds: number }) {
  const [events, setEvents] = useState<HistoryEvent[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => {
    void call<HistoryEvent[]>("history_events", { seconds }).then((e) => setEvents(e ?? []));
  }, [seconds]);
  if (!events.length) return <Empty title="No warnings in this period">Warnings are logged once, the moment they first appear.</Empty>;
  return (
    <ul className="divide-y divide-line">
      {events.map((e, i) => {
        const go = subjectLink(e.subject);
        return (
          <li key={`${e.t}-${i}`} className="px-3.5 py-2">
            <div className="flex items-start gap-2">
              <span className="w-28 shrink-0 t-small text-faint">{dateLabel(e.t)}</span>
              <button className={`flex-1 cursor-pointer text-left ${e.severity === "warning" ? "text-warn" : ""}`} onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
                {e.text}
              </button>
              {go && (
                <Button size="sm" variant="ghost" onClick={go}>
                  Show
                </Button>
              )}
            </div>
            {open === i && (
              <div className="pt-1 pl-30 t-small text-dim">
                {e.evidence.length ? e.evidence.map((x) => <p key={x}>{x}</p>) : <p>Recorded before evidence was stored with events.</p>}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export default function Insights() {
  const retention = useStore((s) => s.settings?.retention_days ?? 7);
  const insights = useStore((s) => s.insights);
  const [seconds, setSeconds] = useState(3600);
  const [apps, setApps] = useState<AppUse[]>([]);
  const [app, setApp] = useState<string | null>(null);
  const options = ranges.filter(([s]) => s <= Math.max(3600, retention * 86_400)).map(([s, l]) => [String(s), l] as [string, string]);

  useEffect(() => {
    void call<AppUse[]>("history_apps", { seconds }).then((a) => setApps(a ?? []));
  }, [seconds]);

  return (
    <>
      <PageHeader page="insights" title="Insights and history" summary={`Kept for ${plural(retention, "day")}. Change this in Settings.`}>
        <Tabs label="Period" value={String(seconds)} onChange={(v) => setSeconds(Number(v))} options={options} />
      </PageHeader>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="grid gap-4 p-5 xl:grid-cols-[minmax(0,1fr)_380px]">
          <div className="min-w-0 space-y-4">
            <Panel title="Right now">
              <FindingList insights={insights ?? []} />
            </Panel>
            <Panel title="This period">
              <SummaryFacts seconds={seconds} />
            </Panel>
            {app && <AppHistory name={app} seconds={seconds} onClose={() => setApp(null)} />}
            <Panel title="System history">
              <HistoryCharts seconds={seconds} />
            </Panel>
          </div>
          <div className="space-y-4">
            <Panel title="Biggest memory users">
              {apps.length === 0 ? (
                <Empty title="Nothing recorded yet" />
              ) : (
                <ul className="divide-y divide-line">
                  {apps.map((a) => (
                    <li key={a.name}>
                      <button onClick={() => setApp(a.name)} aria-pressed={app === a.name} className={`w-full cursor-pointer px-3.5 py-2 text-left ${app === a.name ? "bg-raised" : "hover:bg-hover/40"}`}>
                        <span className="flex justify-between gap-3">
                          <span className="truncate">{a.name}</span>
                          <span>{bytes(a.average)}</span>
                        </span>
                        <span className="t-small block text-faint">
                          peak {bytes(a.peak)}
                          {a.cpu_average != null && `, CPU ${pct(a.cpu_average, 1)} on average, peak ${pct(a.cpu_peak, 1)}`}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
            <Panel title="Logged warnings">
              <EventLog seconds={seconds} />
            </Panel>
          </div>
        </div>
      </div>
    </>
  );
}
