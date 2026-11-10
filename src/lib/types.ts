export type Provenance =
  | { kind: "measured" }
  | { kind: "derived" }
  | { kind: "estimate" }
  | { kind: "unavailable"; reason: string };

export interface Metric<T> {
  value: T | null;
  provenance: Provenance;
}

export interface Point {
  t: number;
  cpu: number | null;
  ram: number | null;
  gpu: number | null;
  disk: number | null;
  net: number | null;
}

export interface ProcessRow {
  pid: number;
  parent: number | null;
  name: string;
  /** Exact Windows start time as text. Too large for a JavaScript number. */
  start: string;
  threads: number;
  suspended: boolean;
  cpu: number | null;
  ram: number;
  ws: number;
  commit: number;
  read: number | null;
  write: number | null;
  gpu: number | null;
}

export interface Listener {
  ip: string;
  port: number;
  scope: "loopback" | "all_interfaces" | "specific_address";
  pid: number;
}

export interface SocketTable {
  listeners: Listener[];
  established: [number, number][];
  udp_endpoints: number;
}

export interface Volume {
  root: string;
  filesystem: string;
  total: number;
  free: number;
}

export interface Thermal {
  cpu_c: Metric<number>;
  zones: [string, number][];
  rejected_zones: string[];
}

export interface SystemFrame {
  cpu: {
    utility_pct: Metric<number>;
    time_pct: Metric<number>;
    per_core_utility: [string, number][];
  };
  memory: Metric<{ total: number; available: number; used: number }>;
  commit_bytes: Metric<number>;
  gpu: {
    total_pct: Metric<number>;
    busiest_engine: string | null;
    dedicated_bytes: Metric<number>;
    shared_bytes: Metric<number>;
    render_adapters: string[];
  };
  disk_read_bps: Metric<number>;
  disk_write_bps: Metric<number>;
  net_recv_bps: Metric<number>;
  net_sent_bps: Metric<number>;
  process_error: string | null;
  sockets: SocketTable | null;
  socket_error: string | null;
  volumes: Volume[] | null;
  thermal: Thermal | null;
  warnings: string[];
  timings: { pdh_ms: number; process_ms: number; sockets_ms: number | null };
}

export interface UiFrame {
  point: Point;
  system: SystemFrame;
  process_count: number;
  top_cpu: ProcessRow[];
  top_ram: ProcessRow[];
  processes: ProcessRow[] | null;
  new_paths: [number, string, string][];
  dev: DevSnapshot | null;
  insights: Insight[] | null;
}

export interface Insight {
  id: string;
  severity: "info" | "warning";
  text: string;
  basis: "measured" | "derived" | "estimate";
}

export interface Entry {
  bytes: number;
  path: string;
}

export interface ScanReport {
  roots: Entry[];
  bytes: number;
  on_disk_estimate: number;
  files: number;
  folders: number;
  denied: number;
  links_skipped: number;
  cloud_only_files: number;
  cloud_only_bytes: number;
  categories: Entry[];
  largest_folders: Entry[];
  largest_files: Entry[];
  elapsed_ms: number;
  cancelled: boolean;
  invalid_roots: string[];
}

export type ScanEvent =
  | { event: "progress"; data: { files: number; bytes: number; current: string } }
  | { event: "done"; data: ScanReport };

export interface HistorySeries {
  t: number[];
  cpu: (number | null)[];
  ram: (number | null)[];
  gpu: (number | null)[];
  disk: (number | null)[];
  net: (number | null)[];
  cpu_max: (number | null)[];
  ram_max: (number | null)[];
  resolution_seconds: number;
}

export interface AppUse {
  name: string;
  average: number;
  peak: number;
}

export interface HistoryEvent {
  t: number;
  severity: "info" | "warning";
  text: string;
}

export interface Thresholds {
  app_memory_gb: number;
  drive_free_pct: number;
  cpu_pct: number;
  memory_pct: number;
  sustain_seconds: number;
}

export interface Settings {
  thresholds: Thresholds;
  retention_days: number;
}

export interface Server {
  port: number;
  binds: string[];
  scope: "loopback" | "all_interfaces" | "specific_address";
  pid: number;
  start: number;
  process: string;
  service: string;
  kind: "web" | "database" | "runtime" | "container" | "system" | "tool" | "unknown";
  confidence: "high" | "medium" | "low" | "none";
  project: string | null;
  cpu: number | null;
  ram: number;
}

export interface Runtime {
  pid: number;
  start: number;
  process: string;
  service: string;
  kind: Server["kind"];
  project: string | null;
  ports: number[];
  cpu: number | null;
  ram: number;
}

export interface DevSnapshot {
  servers: Server[];
  runtimes: Runtime[];
  conflicts: { port: number; pids: number[] }[];
  duplicates: { service: string; project: string; ports: number[] }[];
}

export interface ProbeResult {
  port: number;
  state: "responding" | "accepting" | "no_connection" | "no_http_response";
  ms: number;
}

export interface ProcessDetails {
  path: string | null;
  command_line: string | null;
  working_dir: string | null;
}
