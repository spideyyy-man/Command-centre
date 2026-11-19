import { useEffect, useMemo } from "react";
import { useStore, watchProcesses } from "../lib/store";
import { rate } from "../lib/format";
import { TraceStrip } from "../components/TraceStrip";

function Totals() {
  const down = useStore((s) => s.frame?.system.net_recv_bps.value);
  const up = useStore((s) => s.frame?.system.net_sent_bps.value);
  return (
    <>
      <div className="text-[26px] leading-8 font-medium text-net">{rate(down != null && up != null ? down + up : null)}</div>
      <div className="text-dim">Down {rate(down)}</div>
      <div className="text-dim">Up {rate(up)}</div>
    </>
  );
}

function Connections() {
  const sockets = useStore((s) => s.sockets);
  const processes = useStore((s) => s.processes);
  const socketError = useStore((s) => s.frame?.system.socket_error);
  const rows = useMemo(() => {
    const names = new Map((processes ?? []).map((p) => [p.pid, p.name]));
    return [...(sockets?.established ?? [])].sort((a, b) => b[1] - a[1]).map(([pid, count]) => ({ pid, count, name: names.get(pid) ?? `PID ${pid}` }));
  }, [sockets, processes]);
  const total = rows.reduce((t, r) => t + r.count, 0);
  return (
    <section className="scroll-thin min-h-0 flex-[2] overflow-y-auto px-3 py-2">
      <h2 className="font-medium">Open connections by program</h2>
      <p className="pb-1 text-dim">
        {sockets ? `${total} TCP connections, ${sockets.udp_endpoints} UDP endpoints.` : socketError ?? "Connections are read every few seconds; the first reading hasn't arrived."} Bytes per program need administrator mode, so this shows connection counts.
      </p>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-x-6">
        {rows.map((r) => (
          <li key={r.pid} className="flex justify-between gap-3 py-0.5">
            <span className="truncate text-dim">{r.name}</span>
            <span>{r.count}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function Network() {
  useEffect(() => watchProcesses(), []);
  return (
    <>
      <div className="flex min-h-[160px] flex-1">
        <TraceStrip channel="net" label="Throughput" color="#9a8cff" floor={64 * 1024} format={rate} showAxis>
          <Totals />
        </TraceStrip>
      </div>
      <Connections />
    </>
  );
}
