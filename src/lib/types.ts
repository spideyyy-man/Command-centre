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
  disk_busy_pct: Metric<number>;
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
  apps: App[] | null;
  app_count: number;
  projects: Project[] | null;
  project_count: number;
  self_key: string | null;
  /** Seconds since Windows started. Includes sleep; Fast Startup carries it across shutdowns. */
  uptime_seconds: number;
}

export interface Insight {
  id: string;
  severity: "info" | "warning";
  text: string;
  basis: "measured" | "derived" | "estimate";
  subject: { kind: "app" | "project" | "drive" | "system"; key: string } | null;
  evidence: string[];
}

/** How an owner was established: confirmed (package, path), weak (name) or inferred (parent, project). */
export type Basis = "package" | "path" | "name" | "parent" | "project";

export interface WindowInfo {
  handle: number;
  pid: number;
  title: string;
  hung: boolean;
  /** It has the keyboard focus. */
  focused: boolean;
  minimized: boolean;
  /** 1-based position in Windows' monitor list, when known. */
  monitor: number | null;
  /** Virtual desktop id, when Windows reported one. Names and order aren't available. */
  desktop: string | null;
  current_desktop: boolean | null;
}

export interface Member {
  pid: number;
  start: string;
  basis: Basis;
}

export interface Instance {
  id: string;
  label: string | null;
  ram: number;
  cpu: number | null;
  members: Member[];
  windows: WindowInfo[];
}

export interface App {
  key: string;
  name: string;
  kind: "app" | "system" | "project";
  basis: Basis;
  name_inferred: boolean;
  path: string | null;
  publisher: string | null;
  package: string | null;
  project: string | null;
  ram: number;
  cpu: number | null;
  cpu_sustained: number | null;
  cpu_peak: number | null;
  process_count: number;
  inferred_members: number;
  hung: boolean;
  excluded: boolean;
  instances: Instance[];
}

export type Role = "frontend" | "backend" | "database" | "tooling" | "runtime";

export interface Component {
  role: Role;
  service: string;
  pid: number;
  start: string;
  ports: number[];
  cpu: number | null;
  ram: number;
  orphan: boolean;
  confident: boolean;
}

export interface Endpoint {
  port: number;
  url: string;
  service: string;
  previewable: boolean;
  exposed: boolean;
}

export interface Project {
  key: string;
  root: string;
  name: string;
  frameworks: string[];
  status: "running" | "partial";
  components: Component[];
  endpoints: Endpoint[];
  ram: number;
  cpu: number | null;
  process_count: number;
  launchers: [number, string][];
  duplicate_services: string[];
}

export interface ActionResult {
  ok: boolean;
  message: string;
  remaining: number;
}

export interface LaunchInfo {
  command: string;
  folder: string;
}

export interface Thumbnail {
  data: string;
  taken_at: number;
}

export interface Item {
  name: string;
  path: string;
  is_dir: boolean;
  bytes: number | null;
  modified: number;
  link: boolean;
  cloud_only: boolean;
}

export interface CachedFolder {
  bytes: number;
  files: number;
  folders: number;
  newest: number;
  scanned_at: number;
}

export interface FolderView {
  listing: { path: string; parent: string | null; items: Item[]; denied: boolean; unreadable: number; truncated?: boolean };
  sizes: Record<string, CachedFolder>;
  stale_before: number;
}

export type Part = "source" | "dependencies" | "build" | "cache" | "logs" | "version_control";

export interface Breakdown {
  root: string;
  bytes: number;
  files: number;
  parts: [Part, number][];
  largest: Entry[];
  denied: number;
  links_skipped: number;
  /** Folders left out because their name is on the Storage ignore list. Absent in measurements saved before it existed. */
  ignored?: number;
  elapsed_ms: number;
  cancelled: boolean;
}

export interface StoredBreakdown {
  key: string;
  breakdown: Breakdown;
  scanned_at: number;
}

export interface SeenProject {
  key: string;
  root: string;
  name: string;
  frameworks: string;
  last_seen: number;
}

export interface AppSeries {
  t: number[];
  ram: (number | null)[];
  cpu: (number | null)[];
}

export interface Summary {
  minutes: number;
  cpu_average: number | null;
  cpu_peak: number | null;
  ram_average: number | null;
  ram_peak: number | null;
  minutes_cpu_high: number;
  minutes_ram_high: number;
  disk_peak: number | null;
  net_peak: number | null;
}

export interface AuditEntry {
  t: number;
  action: string;
  target: string;
  result: string;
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
  ignored: number;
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
  /** Application identity. `legacy:` rows were recorded before identity was stored and are known by name only. */
  key: string;
  name: string;
  average: number;
  peak: number;
  cpu_average: number | null;
  cpu_peak: number | null;
  minutes: number;
}

export interface HistoryEvent {
  t: number;
  severity: "info" | "warning";
  text: string;
  subject: string | null;
  evidence: string[];
}

export interface Thresholds {
  app_memory_gb: number;
  drive_free_pct: number;
  cpu_pct: number;
  memory_pct: number;
  sustain_seconds: number;
  app_cpu_pct: number;
  disk_busy_pct: number;
  project_storage_gb: number;
}

export interface Settings {
  general: { start_page: "home" | "overview" };
  thresholds: Thresholds;
  retention_days: number;
  interval_ms: number;
  alerts: { enabled: boolean; log_warnings: boolean };
  apps: { excluded: string[]; protected: string[]; allow_force_stop: boolean; group_helpers: boolean; show_system: boolean };
  dev: {
    project_roots: string[];
    detect_node: boolean;
    detect_python: boolean;
    detect_java: boolean;
    detect_databases: boolean;
    detect_containers: boolean;
    excluded_projects: string[];
    allow_server_control: boolean;
  };
  storage: { ignored_names: string[]; auto_project_storage: boolean; cache_days: number };
  preview: {
    thumbnails: boolean;
    thumbnail_minutes: number;
    embedded: boolean;
    allowed_hosts: string[];
    external_fallback: boolean;
    max_live: number;
  };
  safety: { graceful_timeout_seconds: number; force_confirm: "dialog" | "type_name"; stop_whole_project: boolean; audit: boolean };
  appearance: { theme: "dark" | "contrast"; accent: "signal" | "amber" | "violet" | "lime" | "cyan"; motion: "system" | "full" | "reduced" | "off"; quality_3d: "high" | "low" | "off" };
  performance: { slow_when_hidden: boolean; fps_cap: number; budget_mb: number };
}

export interface Server {
  port: number;
  binds: string[];
  scope: "loopback" | "all_interfaces" | "specific_address";
  pid: number;
  start: string;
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
  start: string;
  process: string;
  service: string;
  kind: Server["kind"];
  confidence: Server["confidence"];
  project: string | null;
  ports: number[];
  cpu: number | null;
  ram: number;
  orphan: boolean;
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

/** A name that matched a folder search. */
export interface Found {
  name: string;
  path: string;
  is_dir: boolean;
  bytes: number | null;
  modified: number;
}

export interface FolderSearch {
  root: string;
  query: string;
  found: Found[];
  folders: number;
  denied: number;
  ignored: number;
  links_skipped: number;
  truncated: boolean;
  stopped: boolean;
}
