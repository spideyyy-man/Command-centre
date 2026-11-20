// Layout preview for a plain browser in `vite` dev only. Never included in the desktop build.
// Shapes match the real backend messages so pages can be checked at different sizes with Playwright.
import type { App, FolderView, ProcessRow, Project, Settings, UiFrame, WindowInfo } from "../lib/types";

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const names = ["chrome.exe", "Code.exe", "node.exe", "claude.exe", "python.exe", "mysqld.exe", "svchost.exe", "MsMpEng.exe"];

const rows: ProcessRow[] = Array.from({ length: 480 }, (_, i) => ({
  pid: 1000 + i * 4,
  parent: i ? 1000 + Math.floor(i / 4) * 4 : null,
  name: names[i % names.length],
  start: String(133_900_000_000_000_000 + i * 10_000_000),
  threads: 4 + (i % 30),
  suspended: i % 97 === 0,
  cpu: 0,
  ram: (30 + ((i * 53) % 900)) * MB,
  ws: (60 + ((i * 53) % 1200)) * MB,
  commit: (80 + ((i * 53) % 1400)) * MB,
  read: 0,
  write: 0,
  gpu: 0,
}));

const win = (handle: number, pid: number, title: string, extra: Partial<WindowInfo> = {}): WindowInfo => ({
  handle,
  pid,
  title,
  hung: false,
  focused: false,
  minimized: false,
  monitor: 1,
  desktop: "desk-1",
  current_desktop: true,
  ...extra,
});

const member = (i: number, basis: App["basis"] = "path") => ({ pid: rows[i].pid, start: rows[i].start, basis });

function app(key: string, name: string, kind: App["kind"], ram: number, cpu: number, members: number[], extra: Partial<App> = {}): App {
  return {
    key,
    name,
    kind,
    basis: kind === "project" ? "project" : "path",
    name_inferred: false,
    path: kind === "project" ? null : `C:\\Program Files\\${name}\\${name.split(" ")[0].toLowerCase()}.exe`,
    publisher: kind === "app" ? `${name.split(" ")[0]} Inc.` : null,
    package: null,
    project: null,
    ram,
    cpu,
    cpu_sustained: cpu * 0.8,
    cpu_peak: cpu * 1.6,
    process_count: members.length,
    inferred_members: Math.max(0, members.length - 2),
    hung: false,
    excluded: false,
    instances: [
      {
        id: `${rows[members[0]].pid}:${rows[members[0]].start}`,
        label: kind === "app" ? `${name} window` : null,
        ram,
        cpu,
        members: members.map((m, j) => member(m, j > 1 ? "parent" : kind === "project" ? "project" : "path")),
        windows: kind === "app" ? [win(100 + members[0], rows[members[0]].pid, `${name} window`)] : [],
      },
    ],
    ...extra,
  };
}

const apps: App[] = [
  app("path:chrome", "Google Chrome", "app", 1.42 * GB, 6.2, [0, 8, 16, 24, 32, 40]),
  app("path:claude-cli", "Claude Code", "app", 830 * MB, 2.4, [3, 11, 19]),
  app("path:code", "Visual Studio Code", "app", 444 * MB, 1.1, [1, 9, 17]),
  app("project:d:\\work\\site", "Project: site", "project", 260 * MB, 3.5, [2, 10, 18], { project: "D:\\work\\site" }),
  app("name:msmpeng.exe", "MsMpEng", "system", 294 * MB, 0.4, [7], { basis: "name", path: null }),
  app("path:svchost", "Host Process for Windows Services", "system", 246 * MB, 0.9, [6, 14, 22, 30]),
  app("path:mysqld", "MySQL Server", "app", 180 * MB, 0.2, [5]),
];

// Sample windows across two desktops and two monitors, so the Windows view has something to filter.
apps[0].instances[0].windows = [
  win(900, rows[0].pid, "Vite + React - localhost:5173 - Google Chrome", { focused: true }),
  win(901, rows[0].pid, "Pull requests - Google Chrome", { monitor: 2 }),
  win(902, rows[0].pid, "Docs - Google Chrome", { desktop: "desk-2", current_desktop: false }),
];
apps[1].instances[0].windows = [win(903, rows[3].pid, "Claude Code - site")];
apps[2].instances[0].windows = [win(904, rows[1].pid, "App.tsx - site - Visual Studio Code"), win(905, rows[1].pid, "main.py - api - Visual Studio Code", { desktop: "desk-2", current_desktop: false, minimized: true })];

const projects: Project[] = [
  {
    key: "project:d:\\work\\site",
    root: "D:\\work\\site",
    name: "site",
    frameworks: ["Vite", "npm", "React", "TypeScript"],
    status: "running",
    components: [
      { role: "frontend", service: "Vite", pid: rows[10].pid, start: rows[10].start, ports: [5173], cpu: 2.1, ram: 140 * MB, orphan: false, confident: true },
      { role: "tooling", service: "npm", pid: rows[2].pid, start: rows[2].start, ports: [], cpu: 0, ram: 60 * MB, orphan: false, confident: true },
    ],
    endpoints: [{ port: 5173, url: "http://localhost:5173/", service: "Vite", previewable: true, exposed: false }],
    ram: 260 * MB,
    cpu: 3.5,
    process_count: 3,
    launchers: [[rows[2].pid, rows[2].start]],
    duplicate_services: [],
  },
  {
    key: "project:d:\\work\\api",
    root: "D:\\work\\api",
    name: "api",
    frameworks: ["FastAPI", "Uvicorn"],
    status: "partial",
    components: [{ role: "backend", service: "FastAPI", pid: rows[4].pid, start: rows[4].start, ports: [8000], cpu: 0.4, ram: 90 * MB, orphan: true, confident: false }],
    endpoints: [{ port: 8000, url: "http://localhost:8000/", service: "FastAPI", previewable: false, exposed: true }],
    ram: 90 * MB,
    cpu: 0.4,
    process_count: 1,
    launchers: [[rows[4].pid, rows[4].start]],
    duplicate_services: [],
  },
];

export function mockSettings(): Settings {
  return {
    general: { start_page: "home" },
    thresholds: { app_memory_gb: 2, drive_free_pct: 15, cpu_pct: 90, memory_pct: 90, sustain_seconds: 60, app_cpu_pct: 25, disk_busy_pct: 90, project_storage_gb: 5 },
    retention_days: 7,
    interval_ms: 1000,
    alerts: { enabled: true, log_warnings: true },
    apps: { excluded: [], protected: [], allow_force_stop: true, group_helpers: true, show_system: false },
    dev: { project_roots: [], detect_node: true, detect_python: true, detect_java: true, detect_databases: true, detect_containers: true, excluded_projects: [], allow_server_control: true },
    storage: { ignored_names: [], auto_project_storage: true, cache_days: 7 },
    preview: { thumbnails: true, thumbnail_minutes: 10, embedded: true, allowed_hosts: ["localhost", "127.0.0.1", "[::1]"], external_fallback: true, max_live: 1 },
    safety: { graceful_timeout_seconds: 8, force_confirm: "dialog", stop_whole_project: true, audit: true },
    appearance: { theme: "dark", accent: "signal", motion: "system", quality_3d: "high" },
    performance: { slow_when_hidden: true, fps_cap: 60, budget_mb: 400 },
  };
}

const folder: FolderView = {
  listing: {
    path: "C:\\",
    parent: null,
    denied: false,
    unreadable: 0,
    items: [
      { name: "Users", path: "C:\\Users", is_dir: true, bytes: null, modified: 1_790_000_000, link: false, cloud_only: false },
      { name: "Windows", path: "C:\\Windows", is_dir: true, bytes: null, modified: 1_790_000_000, link: false, cloud_only: false },
      { name: "Program Files", path: "C:\\Program Files", is_dir: true, bytes: null, modified: 1_790_000_000, link: false, cloud_only: false },
      { name: "node_modules", path: "C:\\node_modules", is_dir: true, bytes: null, modified: 1_790_000_000, link: false, cloud_only: false },
      { name: "pagefile.sys", path: "C:\\pagefile.sys", is_dir: false, bytes: 6 * GB, modified: 1_790_000_000, link: false, cloud_only: false },
      { name: "Documents and Settings", path: "C:\\Documents and Settings", is_dir: true, bytes: null, modified: 0, link: true, cloud_only: false },
      // Enough extra folders that a level can't fit them all on one screen.
      ...Array.from({ length: 26 }, (_, i) => ({ name: `Sample folder ${i + 1}`, path: `C:\\Sample folder ${i + 1}`, is_dir: true, bytes: null, modified: 1_790_000_000, link: false, cloud_only: false })),
    ],
  },
  sizes: {
    "c:": { bytes: 230 * GB, files: 812_000, folders: 190_000, newest: 1_790_000_000, scanned_at: Date.now() / 1000 - 600 },
    "c:\\users": { bytes: 96 * GB, files: 300_000, folders: 60_000, newest: 1_790_000_000, scanned_at: Date.now() / 1000 - 600 },
    "c:\\windows": { bytes: 38 * GB, files: 400_000, folders: 100_000, newest: 1_790_000_000, scanned_at: Date.now() / 1000 - 600 },
    "c:\\program files": { bytes: 24 * GB, files: 90_000, folders: 20_000, newest: 1_790_000_000, scanned_at: Date.now() / 1000 - 600 },
  },
  stale_before: Date.now() / 1000 - 7 * 86_400,
};

/** Replies for the few commands pages call directly. Anything else returns nothing, as a refusal would. */
export function mockCall(command: string): unknown {
  switch (command) {
    case "list_folder":
      return folder;
    case "search_folder":
      return {
        root: "C:\\",
        query: "report",
        found: [
          { name: "Reports", path: "C:\\Users\\me\\Documents\\Reports", is_dir: true, bytes: null, modified: 1_790_000_000 },
          { name: "report-final.pdf", path: "C:\\Users\\me\\Documents\\Reports\\report-final.pdf", is_dir: false, bytes: 2.4 * MB, modified: 1_790_000_000 },
          { name: "quarterly report.xlsx", path: "C:\\Users\\me\\Downloads\\quarterly report.xlsx", is_dir: false, bytes: 310_000, modified: 1_790_000_000 },
        ],
        folders: 18_204,
        denied: 3,
        ignored: 41,
        links_skipped: 2,
        truncated: false,
        stopped: false,
      };
    case "start_choices":
      return ["npm run dev", "npm run start", "npm run build"];
    case "known_folders":
      return [["Downloads", "C:\\Users\\me\\Downloads"]];
    case "project_storage":
      return [
        {
          key: "project:d:\\work\\site",
          scanned_at: Date.now() / 1000 - 3600,
          breakdown: { root: "D:\\work\\site", bytes: 612 * MB, files: 21_000, parts: [["dependencies", 480 * MB], ["source", 70 * MB], ["version_control", 40 * MB], ["build", 22 * MB]], largest: [{ path: "D:\\work\\site\\node_modules", bytes: 480 * MB }], denied: 0, links_skipped: 0, elapsed_ms: 900, cancelled: false },
        },
      ];
    case "projects_seen":
      return [{ key: "project:d:\\work\\blog", root: "D:\\work\\blog", name: "blog", frameworks: "Astro", last_seen: Date.now() / 1000 - 86_400 }];
    case "history_apps":
      return [
        { key: "path:c:\\program files\\example\\editor.exe", name: "Sample editor", average: 812e6, peak: 1.1e9, cpu_average: 6.2, cpu_peak: 31, minutes: 42 },
        { key: "legacy:Sample browser", name: "Sample browser", average: 640e6, peak: 9e8, cpu_average: null, cpu_peak: null, minutes: 18 },
      ];
    case "configured_projects":
    case "history_events":
    case "audit_log":
      return [];
    case "history_summary":
      return { minutes: 0, cpu_average: null, cpu_peak: null, ram_average: null, ram_peak: null, minutes_cpu_high: 0, minutes_ram_high: 0, disk_peak: null, net_peak: null };
    case "default_settings":
      return mockSettings();
    case "measuring":
      return false;
    default:
      return undefined;
  }
}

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
    const socketTick = tick % 3 === 1;
    ingest({
      point: { t: at, cpu: wave(8, 40), ram: (used / (15.7 * GB)) * 100, gpu: wave(1, 18), disk, net },
      process_count: live.length,
      top_cpu: [...live].sort((a, b) => b.cpu! - a.cpu!).slice(0, 8),
      top_ram: [...live].sort((a, b) => b.ram - a.ram).slice(0, 8),
      processes: live,
      new_paths: tick === 1 ? live.map((r) => [r.pid, r.start, `C:\\Program Files\\Preview\\${r.name}`]) : [],
      dev: null,
      apps: apps.map((a) => ({ ...a, cpu: (a.cpu ?? 0) * (0.7 + Math.random() * 0.6) })),
      app_count: apps.filter((a) => a.kind !== "system").length,
      projects: socketTick ? projects : null,
      project_count: projects.length,
      self_key: null,
      uptime_seconds: 3 * 86_400 + 4 * 3600,
      insights: socketTick
        ? [
            {
              id: "memory-high",
              severity: "warning",
              text: "Memory has been above 90% for at least 60 seconds.",
              basis: "measured",
              subject: { kind: "system", key: "memory" },
              evidence: ["1.4 GB available of 15.7 GB", "Google Chrome: 1.4 GB private memory"],
            },
            { id: "app-chrome", severity: "info", text: "Google Chrome is using 1.4 GB of memory across 6 processes.", basis: "derived", subject: { kind: "app", key: "path:chrome" }, evidence: [] },
          ]
        : null,
      system: {
        cpu: {
          utility_pct: m(wave(8, 40)),
          time_pct: m(wave(6, 34)),
          per_core_utility: Array.from({ length: 8 }, (_, i) => [`0,${i}`, wave(3, 60)] as [string, number]),
        },
        memory: m({ total: 15.7 * GB, used, available: 15.7 * GB - used }),
        commit_bytes: m(24 * GB),
        gpu: { total_pct: m(wave(1, 18)), busiest_engine: "3D", dedicated_bytes: m(0), shared_bytes: m(1.1 * GB), render_adapters: ["0x0_0x1"] },
        disk_read_bps: m(disk * 0.6),
        disk_write_bps: m(disk * 0.4),
        disk_busy_pct: m(wave(2, 30)),
        net_recv_bps: m(net * 0.8),
        net_sent_bps: m(net * 0.2),
        process_error: null,
        socket_error: null,
        sockets: socketTick
          ? {
              listeners: [
                { ip: "127.0.0.1", port: 5173, scope: "loopback", pid: rows[10].pid },
                { ip: "0.0.0.0", port: 3306, scope: "all_interfaces", pid: rows[5].pid },
              ],
              established: [[rows[0].pid, 12]],
              udp_endpoints: 30,
            }
          : null,
        volumes:
          tick === 1
            ? [
                { root: "C:\\", filesystem: "NTFS", total: 378 * GB, free: 148 * GB },
                { root: "D:\\", filesystem: "NTFS", total: 96 * GB, free: 67 * GB },
              ]
            : null,
        thermal: tick === 1 ? { cpu_c: { value: 71, provenance: { kind: "estimate" } }, zones: [["\\_TZ.CPUZ", 71]], rejected_zones: ["\\_TZ.PCHZ"] } : null,
        warnings: [],
        timings: { pdh_ms: 3, process_ms: 4, sockets_ms: 2 },
      },
    });
  };
  for (let i = 200; i > 0; i -= 1) emit(Date.now() - i * 1000);
  setInterval(() => emit(), 1000);
}
