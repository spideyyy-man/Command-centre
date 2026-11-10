// Layout preview for a plain browser in `vite` dev only. Never included in the desktop build.
import type { ProcessRow, UiFrame } from "../lib/types";

const GB = 1024 ** 3;
const names = ["chrome.exe", "Code.exe", "node.exe", "claude.exe", "python.exe", "mysqld.exe", "svchost.exe", "MsMpEng.exe"];

const rows: ProcessRow[] = Array.from({ length: 480 }, (_, i) => ({
  pid: 1000 + i * 4,
  parent: i ? 1000 + Math.floor(i / 4) * 4 : null,
  name: names[i % names.length],
  start: String(133_900_000_000_000_000 + i * 10_000_000),
  threads: 4 + (i % 30),
  suspended: i % 97 === 0,
  cpu: 0,
  ram: (30 + ((i * 53) % 900)) * 1024 ** 2,
  ws: (60 + ((i * 53) % 1200)) * 1024 ** 2,
  commit: (80 + ((i * 53) % 1400)) * 1024 ** 2,
  read: 0,
  write: 0,
  gpu: 0,
}));

const m = <T,>(value: T) => ({ value, provenance: { kind: "measured" as const } });

export function startMock(ingest: (f: UiFrame) => void) {
  let tick = 0;
  const wave = (a: number, b: number) => a + b * (0.5 + 0.5 * Math.sin(tick / 9)) + Math.random() * b * 0.3;
  const emit = (at = Date.now()) => {
    tick += 1;
    const live = rows.map((r) => ({ ...r, cpu: Math.random() * 3, read: Math.random() * 2e5, write: Math.random() * 1e5 }));
    const used = 11.2 * GB + Math.sin(tick / 20) * 0.5 * GB;
    const disk = wave(1e5, 4e7);
    const net = wave(4e3, 9e5);
    ingest({
      point: { t: at, cpu: wave(8, 40), ram: (used / (15.7 * GB)) * 100, gpu: wave(1, 18), disk, net },
      process_count: live.length,
      top_cpu: [...live].sort((a, b) => b.cpu! - a.cpu!).slice(0, 8),
      top_ram: [...live].sort((a, b) => b.ram - a.ram).slice(0, 8),
      processes: live,
      new_paths: tick === 1 ? live.map((r) => [r.pid, r.start, `C:\\Program Files\\Preview\\${r.name}`]) : [],
      dev: null,
      insights: [{ id: "a", severity: "warning", text: "Memory has been above 90% for at least 60 seconds.", basis: "measured" }],
      system: {
        cpu: {
          utility_pct: m(wave(8, 40)),
          time_pct: m(wave(6, 34)),
          per_core_utility: Array.from({ length: 8 }, (_, i) => [`0,${i}`, wave(3, 60)] as [string, number]),
        },
        memory: m({ total: 15.7 * GB, used, available: 15.7 * GB - used }),
        commit_bytes: m(24 * GB),
        gpu: {
          total_pct: m(wave(1, 18)),
          busiest_engine: "3D",
          dedicated_bytes: m(0),
          shared_bytes: m(1.1 * GB),
          render_adapters: ["0x0_0x1"],
        },
        disk_read_bps: m(disk * 0.6),
        disk_write_bps: m(disk * 0.4),
        net_recv_bps: m(net * 0.8),
        net_sent_bps: m(net * 0.2),
        process_error: null,
        socket_error: null,
        sockets: {
          listeners: [
            { ip: "127.0.0.1", port: 5173, scope: "loopback", pid: 1008 },
            { ip: "0.0.0.0", port: 3306, scope: "all_interfaces", pid: 1020 },
          ],
          established: [[1000, 12]],
          udp_endpoints: 30,
        },
        volumes: [
          { root: "C:\\", filesystem: "NTFS", total: 378 * GB, free: 148 * GB },
          { root: "D:\\", filesystem: "NTFS", total: 96 * GB, free: 67 * GB },
        ],
        thermal: {
          cpu_c: { value: 71, provenance: { kind: "estimate" } },
          zones: [["\\_TZ.CPUZ", 71]],
          rejected_zones: ["\\_TZ.PCHZ"],
        },
        warnings: [],
        timings: { pdh_ms: 3, process_ms: 4, sockets_ms: 2 },
      },
    });
  };
  for (let i = 200; i > 0; i -= 1) emit(Date.now() - i * 1000);
  setInterval(() => emit(), 1000);
}
