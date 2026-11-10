//! Runs the collector on its own thread and streams compact frames to the window.

use crate::history::{self, Settings};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};
use telemetry::collector::{Collector, Frame};
use telemetry::process::{self, ProcessSample};
use telemetry::storage::{self, KnownPlaces, Report};
use telemetry::{control, details, devenv, rules};

const MIN_INTERVAL_MS: u64 = 500;
const MAX_INTERVAL_MS: u64 = 10_000;
const HISTORY_SECONDS: usize = 3600;
const TOP_N: usize = 8;

#[derive(Serialize, Clone, Copy, Debug, Default)]
pub struct Point {
    pub t: f64,
    pub cpu: Option<f64>,
    pub ram: Option<f64>,
    pub gpu: Option<f64>,
    pub disk: Option<f64>,
    pub net: Option<f64>,
}

/// One process, flattened for the table. `None` means no value yet, never zero.
#[derive(Serialize, Clone, Debug)]
pub struct ProcessRow {
    pub pid: u64,
    pub parent: Option<u64>,
    pub name: String,
    /// Sent as text: these values exceed what a JavaScript number holds exactly,
    /// and ending a process depends on matching this value precisely.
    pub start: String,
    pub threads: u32,
    pub suspended: bool,
    pub cpu: Option<f64>,
    pub ram: u64,
    pub ws: u64,
    pub commit: u64,
    pub read: Option<f64>,
    pub write: Option<f64>,
    pub gpu: Option<f64>,
}

impl From<&ProcessSample> for ProcessRow {
    fn from(p: &ProcessSample) -> Self {
        Self {
            pid: p.pid,
            parent: p.parent_pid,
            name: p.name.clone(),
            start: p.create_time.to_string(),
            threads: p.threads,
            suspended: p.suspended,
            cpu: p.cpu_pct.value,
            ram: p.private_ws,
            ws: p.working_set,
            commit: p.commit,
            read: p.io_read_bps.value,
            write: p.io_write_bps.value,
            gpu: p.gpu_pct.value,
        }
    }
}

#[derive(Serialize, Clone)]
pub struct UiFrame {
    pub point: Point,
    pub system: Frame,
    pub process_count: usize,
    pub top_cpu: Vec<ProcessRow>,
    pub top_ram: Vec<ProcessRow>,
    /// Only sent while a page that shows the full list is open.
    pub processes: Option<Vec<ProcessRow>>,
    /// Paths of processes not sent before. An empty path means Windows denied access.
    pub new_paths: Vec<(u64, String, String)>,
    /// Sent with each socket reading while the Local servers page is open.
    pub dev: Option<devenv::DevSnapshot>,
    pub insights: Option<Vec<rules::Insight>>,
}

#[derive(Default)]
struct PathCache(HashSet<(u64, i64)>);

impl PathCache {
    /// Looks up each new process once, and forgets processes that have exited.
    fn update(&mut self, rows: &[ProcessSample]) -> Vec<(u64, String, String)> {
        let live: HashSet<(u64, i64)> = rows.iter().map(|r| (r.pid, r.create_time)).collect();
        self.0.retain(|k| live.contains(k));
        let mut fresh = Vec::new();
        for r in rows {
            if self.0.insert((r.pid, r.create_time)) {
                let path = details::image_path(r.pid as u32).unwrap_or_default();
                fresh.push((r.pid, r.create_time.to_string(), path));
            }
        }
        fresh
    }
}

#[derive(Serialize)]
pub struct ProcessDetails {
    pub path: Option<String>,
    /// Credential-looking values are already hidden. Never stored or logged.
    pub command_line: Option<String>,
    pub working_dir: Option<String>,
}

pub struct Shared {
    interval_ms: Arc<AtomicU64>,
    want_processes: Arc<AtomicBool>,
    want_dev: Arc<AtomicBool>,
    scan_cancel: Arc<AtomicBool>,
    settings: Arc<Mutex<Settings>>,
    generation: Arc<AtomicU64>,
    history: Arc<Mutex<VecDeque<Point>>>,
}

impl Default for Shared {
    fn default() -> Self {
        Self {
            interval_ms: Arc::new(AtomicU64::new(1000)),
            want_processes: Arc::new(AtomicBool::new(false)),
            want_dev: Arc::new(AtomicBool::new(false)),
            scan_cancel: Arc::new(AtomicBool::new(false)),
            settings: Arc::new(Mutex::new(Settings::default())),
            generation: Arc::new(AtomicU64::new(0)),
            history: Arc::new(Mutex::new(VecDeque::with_capacity(HISTORY_SECONDS))),
        }
    }
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

fn point_of(f: &Frame) -> Point {
    let add = |a: Option<f64>, b: Option<f64>| Some(a? + b?);
    Point {
        t: now_ms(),
        cpu: f.cpu.utility_pct.value,
        ram: f
            .memory
            .value
            .as_ref()
            .map(|m| m.used as f64 / m.total as f64 * 100.0),
        gpu: f.gpu.total_pct.value,
        disk: add(f.disk_read_bps.value, f.disk_write_bps.value),
        net: add(f.net_recv_bps.value, f.net_sent_bps.value),
    }
}

fn top_by(rows: &[ProcessSample], key: impl Fn(&ProcessSample) -> f64) -> Vec<ProcessRow> {
    let mut idx: Vec<usize> = (0..rows.len()).filter(|i| rows[*i].pid != 0).collect();
    idx.sort_by(|a, b| key(&rows[*b]).total_cmp(&key(&rows[*a])));
    idx.truncate(TOP_N);
    idx.into_iter().map(|i| (&rows[i]).into()).collect()
}

/// Private memory per application, largest first. Working sets would double-count shared memory.
fn apps_of(rows: &[ProcessSample]) -> Vec<(String, u64, usize)> {
    let mut map: HashMap<&str, (u64, usize)> = HashMap::new();
    for r in rows.iter().filter(|r| r.pid != 0) {
        let e = map.entry(r.name.as_str()).or_default();
        e.0 += r.private_ws;
        e.1 += 1;
    }
    let mut apps: Vec<(String, u64, usize)> = map
        .into_iter()
        .map(|(n, (ram, count))| (n.to_string(), ram, count))
        .collect();
    apps.sort_by_key(|a| std::cmp::Reverse(a.1));
    apps
}

fn database_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("could not create {}: {e}", dir.display()))?;
    Ok(dir.join("history.db"))
}

/// Starts streaming. A new call replaces the previous stream, which matters across page reloads.
#[tauri::command]
pub fn start_stream(
    app: AppHandle,
    state: State<'_, Shared>,
    on_frame: Channel<UiFrame>,
    interval_ms: u64,
) -> Result<(), String> {
    let interval_ms = interval_ms.clamp(MIN_INTERVAL_MS, MAX_INTERVAL_MS);
    state.interval_ms.store(interval_ms, Ordering::Relaxed);
    let generation = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    let path = database_path(&app)?;
    *state.settings.lock().expect("settings lock poisoned") = history::load_settings(&path);
    let (gen_ref, interval, want, want_dev, history, settings) = (
        state.generation.clone(),
        state.interval_ms.clone(),
        state.want_processes.clone(),
        state.want_dev.clone(),
        state.history.clone(),
        state.settings.clone(),
    );
    thread::Builder::new()
        .name("collector".into())
        .spawn(move || {
            let mut collector = Collector::new(interval_ms as f64 / 1000.0);
            let mut paths = PathCache::default();
            let mut dev = devenv::Tracker::default();
            let mut engine = rules::Engine::default();
            let mut active: HashSet<String> = HashSet::new();
            let mut volumes = Vec::new();
            let mut apps = Vec::new();
            let mut last_dev: Option<devenv::DevSnapshot> = None;
            let mut startup_warning = None;
            let mut writer = match history::Writer::open(&path) {
                Ok(w) => Some(w),
                Err(e) => {
                    startup_warning = Some(e);
                    None
                }
            };
            loop {
                let ms = interval.load(Ordering::Relaxed);
                collector.set_interval(ms as f64 / 1000.0);
                thread::sleep(Duration::from_millis(ms));
                if gen_ref.load(Ordering::SeqCst) != generation {
                    return;
                }
                let mut system = collector.sample();
                let samples = std::mem::take(&mut system.processes);
                let point = point_of(&system);
                {
                    let mut h = history.lock().expect("history lock poisoned");
                    if h.len() == HISTORY_SECONDS {
                        h.pop_front();
                    }
                    h.push_back(point);
                }
                system.warnings.extend(startup_warning.take());
                if let Some(v) = &system.volumes {
                    volumes.clone_from(v);
                }
                let current = settings.lock().expect("settings lock poisoned").clone();
                let mut insights = None;
                if let Some(table) = &system.sockets {
                    apps = apps_of(&samples);
                    let snapshot = dev.snapshot(table, &samples);
                    let found = engine.evaluate(
                        &rules::Input {
                            memory: system.memory.value.as_ref(),
                            cpu_pct: point.cpu,
                            volumes: &volumes,
                            apps: &apps,
                            dev: Some(&snapshot),
                            elapsed_seconds: ms as f64 / 1000.0 * 3.0,
                        },
                        &current.thresholds,
                    );
                    let now: HashSet<String> = found.iter().map(|i| i.id.clone()).collect();
                    if let Some(w) = writer.as_mut() {
                        // Only problems go in the log; informational notes are live-only.
                        let warnings = found.iter().filter(|i| {
                            i.severity == rules::Severity::Warning && !active.contains(&i.id)
                        });
                        for insight in warnings {
                            if let Err(e) = w.record_event((point.t / 1000.0) as i64, insight) {
                                system.warnings.push(e);
                            }
                        }
                    }
                    active = now;
                    insights = Some(found);
                    last_dev = Some(snapshot);
                }
                if let Some(w) = writer.as_mut() {
                    if let Err(e) = w.push(point, &apps, current.retention_days) {
                        system.warnings.push(e);
                    }
                }
                let wanted = want.load(Ordering::Relaxed);
                let frame = UiFrame {
                    dev: last_dev
                        .as_ref()
                        .filter(|_| system.sockets.is_some() && want_dev.load(Ordering::Relaxed))
                        .cloned(),
                    insights,
                    point,
                    process_count: samples.len(),
                    top_cpu: top_by(&samples, |p| p.cpu_pct.value.unwrap_or(0.0)),
                    top_ram: top_by(&samples, |p| p.private_ws as f64),
                    processes: wanted.then(|| samples.iter().map(Into::into).collect()),
                    new_paths: if wanted {
                        paths.update(&samples)
                    } else {
                        Vec::new()
                    },
                    system,
                };
                if on_frame.send(frame).is_err() {
                    return;
                }
            }
        })
        .map_err(|e| format!("could not start collector: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn set_interval(state: State<'_, Shared>, interval_ms: u64) {
    state.interval_ms.store(
        interval_ms.clamp(MIN_INTERVAL_MS, MAX_INTERVAL_MS),
        Ordering::Relaxed,
    );
}

#[tauri::command]
pub fn set_views(state: State<'_, Shared>, processes: bool, dev: bool) {
    state.want_processes.store(processes, Ordering::Relaxed);
    state.want_dev.store(dev, Ordering::Relaxed);
}

#[derive(Deserialize)]
pub struct ProbeTarget {
    port: u16,
    http: bool,
}

const MAX_PROBES: usize = 64;

/// Runs on a worker thread because each check can wait on a slow service.
#[tauri::command(async)]
pub fn check_servers(targets: Vec<ProbeTarget>) -> Vec<devenv::ProbeResult> {
    targets
        .iter()
        .take(MAX_PROBES)
        .map(|t| devenv::probe_loopback(t.port, t.http))
        .collect()
}

#[tauri::command]
pub fn process_details(pid: u32) -> ProcessDetails {
    ProcessDetails {
        path: details::image_path(pid),
        command_line: details::command_line(pid).map(|c| details::redact(&c)),
        working_dir: details::working_dir(pid),
    }
}

/// Ends one process after re-checking its identity. See `telemetry::control` for the guards.
#[tauri::command]
pub fn end_process(pid: u64, start: String) -> Result<String, String> {
    let start: i64 = start
        .parse()
        .map_err(|_| format!("Invalid process start time: {start}"))?;
    let rows = process::Reader::default().snapshot()?;
    control::end_process(pid, start, &rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use telemetry::metric::Metric;

    #[test]
    fn start_time_survives_exactly_as_text() {
        // 2^57-sized value: a JavaScript number would round the last digits.
        let exact: i64 = 133_900_000_000_000_123;
        let sample = ProcessSample {
            pid: 1,
            parent_pid: None,
            name: "x.exe".into(),
            create_time: exact,
            threads: 1,
            suspended: false,
            cpu_pct: Metric::unavailable("test"),
            private_ws: 0,
            working_set: 0,
            commit: 0,
            io_read_bps: Metric::unavailable("test"),
            io_write_bps: Metric::unavailable("test"),
            gpu_pct: Metric::unavailable("test"),
        };
        let json = serde_json::to_value(ProcessRow::from(&sample)).unwrap();
        assert_eq!(json["start"], "133900000000000123");
    }
}

#[derive(Serialize, Clone)]
#[serde(tag = "event", content = "data", rename_all = "snake_case")]
pub enum ScanEvent {
    Progress {
        files: u64,
        bytes: u64,
        current: String,
    },
    Done(Report),
}

/// Recursion follows folder depth, so the scan gets a larger stack than a normal thread.
const SCAN_STACK_BYTES: usize = 32 * 1024 * 1024;

/// Scans exactly the folders the user listed. Reads names and sizes only.
#[tauri::command]
pub fn start_scan(
    state: State<'_, Shared>,
    roots: Vec<String>,
    on_event: Channel<ScanEvent>,
) -> Result<(), String> {
    let cancel = state.scan_cancel.clone();
    cancel.store(false, Ordering::SeqCst);
    let roots: Vec<PathBuf> = roots.into_iter().map(PathBuf::from).collect();
    thread::Builder::new()
        .name("storage-scan".into())
        .stack_size(SCAN_STACK_BYTES)
        .spawn(move || {
            let report = storage::scan(
                &roots,
                &KnownPlaces::from_environment(),
                &cancel,
                &mut |files, bytes, dir| {
                    let _ = on_event.send(ScanEvent::Progress {
                        files,
                        bytes,
                        current: dir.to_string_lossy().into_owned(),
                    });
                },
            );
            let _ = on_event.send(ScanEvent::Done(report));
        })
        .map(|_| ())
        .map_err(|e| format!("could not start the scan: {e}"))
}

#[tauri::command]
pub fn cancel_scan(state: State<'_, Shared>) {
    state.scan_cancel.store(true, Ordering::SeqCst);
}

/// Common folders offered as one-click choices. Nothing is scanned until the user starts a scan.
#[tauri::command]
pub fn known_folders() -> Vec<(String, String)> {
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    let mut out = Vec::new();
    if let Some(home) = env("USERPROFILE") {
        for name in ["Downloads", "Desktop", "Documents"] {
            let redirected = home.join("OneDrive").join(name);
            let local = home.join(name);
            out.push((
                name.to_string(),
                if local.is_dir() { local } else { redirected },
            ));
        }
    }
    out.extend(env("TEMP").map(|p| ("Temporary files".to_string(), p)));
    out.extend(env("LOCALAPPDATA").map(|p| ("Docker data".to_string(), p.join("Docker"))));
    out.into_iter()
        .filter(|(_, p)| p.is_dir())
        .map(|(n, p)| (n, p.to_string_lossy().into_owned()))
        .collect()
}

fn unix_now() -> i64 {
    (now_ms() / 1000.0) as i64
}

#[tauri::command(async)]
pub fn history_range(app: AppHandle, seconds: i64) -> Result<history::Series, String> {
    history::read_range(&database_path(&app)?, unix_now(), seconds)
}

#[tauri::command(async)]
pub fn history_apps(app: AppHandle, seconds: i64) -> Result<Vec<history::AppUse>, String> {
    history::read_apps(&database_path(&app)?, unix_now(), seconds)
}

#[tauri::command(async)]
pub fn history_events(app: AppHandle, seconds: i64) -> Result<Vec<history::Event>, String> {
    history::read_events(&database_path(&app)?, unix_now(), seconds)
}

#[tauri::command]
pub fn get_settings(app: AppHandle) -> Result<Settings, String> {
    Ok(history::load_settings(&database_path(&app)?))
}

#[tauri::command]
pub fn set_settings(
    app: AppHandle,
    state: State<'_, Shared>,
    settings: Settings,
) -> Result<(), String> {
    let settings = settings.clamped();
    history::save_settings(&database_path(&app)?, &settings)?;
    *state.settings.lock().expect("settings lock poisoned") = settings;
    Ok(())
}

#[tauri::command(async)]
pub fn clear_history(app: AppHandle) -> Result<(), String> {
    history::clear(&database_path(&app)?)
}

#[tauri::command]
pub fn database_info(app: AppHandle) -> Result<history::DbInfo, String> {
    Ok(history::info(&database_path(&app)?))
}

#[tauri::command]
pub fn history(state: State<'_, Shared>) -> Vec<Point> {
    state
        .history
        .lock()
        .expect("history lock poisoned")
        .iter()
        .copied()
        .collect()
}
