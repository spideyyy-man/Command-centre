//! Runs the collector on its own thread and streams compact frames to the window.

use crate::history::{self, AppReading, Settings};
use crate::model::Model;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};
use telemetry::apps::App;
use telemetry::collector::{Collector, Frame};
use telemetry::desktop::{self, Window};
use telemetry::process::{self, ProcessSample};
use telemetry::projects::Project;
use telemetry::storage::{self, KnownPlaces, Report};
use telemetry::{control, details, devenv, rules};

const MIN_INTERVAL_MS: u64 = 500;
const MAX_INTERVAL_MS: u64 = 10_000;
const HISTORY_SECONDS: usize = 3600;
const TOP_N: usize = 8;
/// Socket ticks between writes of the running-projects list.
const SEEN_EVERY: u64 = 20;
/// Measurement stack: recursion follows folder depth.
pub const SCAN_STACK_BYTES: usize = 32 * 1024 * 1024;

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
    /// Sent with each socket reading while a page that shows dev servers is open.
    pub dev: Option<devenv::DevSnapshot>,
    pub insights: Option<Vec<rules::Insight>>,
    /// Applications, sent while a page that shows them is open.
    pub apps: Option<Vec<App>>,
    pub app_count: usize,
    /// Running projects, sent with each socket reading while a page that shows them is open.
    pub projects: Option<Vec<Project>>,
    pub project_count: usize,
    /// The key of Command Center's own application entry, so the UI can show its overhead.
    pub self_key: Option<String>,
    /// Seconds since Windows started.
    pub uptime_seconds: u64,
}

#[derive(Serialize)]
pub struct ProcessDetails {
    pub path: Option<String>,
    /// Credential-looking values are already hidden. Never stored or logged.
    pub command_line: Option<String>,
    pub working_dir: Option<String>,
}

/// The newest applications and projects, used by actions to resolve what a project or app consists of.
#[derive(Default, Clone)]
pub struct Latest {
    pub apps: Vec<App>,
    pub projects: Vec<Project>,
}

pub struct Shared {
    pub interval_ms: Arc<AtomicU64>,
    pub want_processes: Arc<AtomicBool>,
    pub want_dev: Arc<AtomicBool>,
    pub want_apps: Arc<AtomicBool>,
    pub hidden: Arc<AtomicBool>,
    pub scan_cancel: Arc<AtomicBool>,
    pub settings: Arc<Mutex<Settings>>,
    pub generation: Arc<AtomicU64>,
    pub history: Arc<Mutex<VecDeque<Point>>>,
    pub latest: Arc<Mutex<Latest>>,
    /// Project key to (bytes, measured at). Filled from the database and by measurements.
    pub storage_meta: Arc<Mutex<HashMap<String, (u64, i64)>>>,
    pub measuring: Arc<AtomicBool>,
    pub measure_cancel: Arc<AtomicBool>,
    pub thumbs: Mutex<HashMap<String, (i64, String)>>,
}

impl Default for Shared {
    fn default() -> Self {
        Self {
            interval_ms: Arc::new(AtomicU64::new(1000)),
            want_processes: Arc::new(AtomicBool::new(false)),
            want_dev: Arc::new(AtomicBool::new(false)),
            want_apps: Arc::new(AtomicBool::new(false)),
            hidden: Arc::new(AtomicBool::new(false)),
            scan_cancel: Arc::new(AtomicBool::new(false)),
            settings: Arc::new(Mutex::new(Settings::default())),
            generation: Arc::new(AtomicU64::new(0)),
            history: Arc::new(Mutex::new(VecDeque::with_capacity(HISTORY_SECONDS))),
            latest: Arc::new(Mutex::new(Latest::default())),
            storage_meta: Arc::new(Mutex::new(HashMap::new())),
            measuring: Arc::new(AtomicBool::new(false)),
            measure_cancel: Arc::new(AtomicBool::new(false)),
            thumbs: Mutex::new(HashMap::new()),
        }
    }
}

pub fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

pub fn unix_now() -> i64 {
    (now_ms() / 1000.0) as i64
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

/// Seconds since the previous rules check, as measured. Sustained-condition timers add this.
/// A gap far beyond the expected cadence (sleep/resume, a stalled collector) adds nothing,
/// so time the PC wasn't observed is never counted as a sustained condition.
fn rules_elapsed(since_last: Option<Duration>, interval_ms: u64) -> f64 {
    let expected = interval_ms as f64 / 1000.0 * 3.0;
    match since_last {
        None => expected,
        Some(d) if d.as_secs_f64() > expected * 3.0 + 2.0 => 0.0,
        Some(d) => d.as_secs_f64(),
    }
}

fn top_by(rows: &[ProcessSample], key: impl Fn(&ProcessSample) -> f64) -> Vec<ProcessRow> {
    let mut idx: Vec<usize> = (0..rows.len()).filter(|i| rows[*i].pid != 0).collect();
    idx.sort_by(|a, b| key(&rows[*b]).total_cmp(&key(&rows[*a])));
    idx.truncate(TOP_N);
    idx.into_iter().map(|i| (&rows[i]).into()).collect()
}

pub fn database_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("could not create {}: {e}", dir.display()))?;
    Ok(dir.join("history.db"))
}

fn app_facts(apps: &[App], samples: &[ProcessSample]) -> Vec<rules::AppFact> {
    let io: HashMap<(u64, String), f64> = samples
        .iter()
        .map(|p| {
            (
                (p.pid, p.create_time.to_string()),
                p.io_read_bps.value.unwrap_or(0.0) + p.io_write_bps.value.unwrap_or(0.0),
            )
        })
        .collect();
    apps.iter()
        .filter(|a| !a.excluded)
        .map(|a| rules::AppFact {
            key: a.key.clone(),
            name: a.name.clone(),
            ram: a.ram,
            processes: a.process_count,
            cpu: a.cpu,
            cpu_sustained: a.cpu_sustained,
            io_bps: a
                .instances
                .iter()
                .flat_map(|i| &i.members)
                .map(|m| io.get(&(m.pid, m.start.clone())).copied().unwrap_or(0.0))
                .sum(),
            hung_windows: a
                .instances
                .iter()
                .flat_map(|i| &i.windows)
                .filter(|w| w.hung)
                .map(|w| w.title.clone())
                .collect(),
        })
        .collect()
}

/// Measures one running project's folder in the background if it has no recent measurement.
fn maybe_measure(
    shared: &MeasureCtx,
    projects: &[Project],
    s: &Settings,
    tried: &mut HashSet<String>,
) {
    if !s.storage.auto_project_storage || shared.measuring.load(Ordering::SeqCst) {
        return;
    }
    let stale_before = unix_now() - (s.storage.cache_days * 86_400.0) as i64;
    let meta = lock(&shared.meta).clone();
    let Some(p) = projects.iter().find(|p| {
        !tried.contains(&p.key) && meta.get(&p.key).is_none_or(|(_, at)| *at < stale_before)
    }) else {
        return;
    };
    tried.insert(p.key.clone());
    spawn_measure(shared, p.key.clone(), p.root.clone());
}

#[derive(Clone)]
pub struct MeasureCtx {
    pub db: PathBuf,
    pub meta: Arc<Mutex<HashMap<String, (u64, i64)>>>,
    pub measuring: Arc<AtomicBool>,
    pub cancel: Arc<AtomicBool>,
}

/// Starts a project measurement on its own thread unless one is already running. Returns false if busy.
pub fn spawn_measure(ctx: &MeasureCtx, key: String, root: String) -> bool {
    if ctx.measuring.swap(true, Ordering::SeqCst) {
        return false;
    }
    ctx.cancel.store(false, Ordering::SeqCst);
    let busy = ctx.measuring.clone();
    let ctx = ctx.clone();
    let started = thread::Builder::new()
        .name("project-storage".into())
        .stack_size(SCAN_STACK_BYTES)
        .spawn(move || {
            // Same ignore list as the general scan, read at measure time so a settings change applies.
            let ignore = history::load_settings(&ctx.db).storage.ignored_names;
            let b = storage::project_breakdown_ignoring(
                std::path::Path::new(&root),
                &ignore,
                &ctx.cancel,
            );
            if !b.cancelled {
                let at = unix_now();
                if history::save_project_storage(&ctx.db, &key, &b, at).is_ok() {
                    lock(&ctx.meta).insert(key, (b.bytes, at));
                }
            }
            ctx.measuring.store(false, Ordering::SeqCst);
        });
    if started.is_err() {
        busy.store(false, Ordering::SeqCst);
        return false;
    }
    true
}

impl Shared {
    pub fn measure_ctx(&self, db: PathBuf) -> MeasureCtx {
        MeasureCtx {
            db,
            meta: self.storage_meta.clone(),
            measuring: self.measuring.clone(),
            cancel: self.measure_cancel.clone(),
        }
    }
}

/// Starts streaming. A new call replaces the previous stream, which matters across page reloads.
#[tauri::command]
pub fn start_stream(
    app: AppHandle,
    state: State<'_, Shared>,
    on_frame: Channel<UiFrame>,
) -> Result<(), String> {
    let path = database_path(&app)?;
    let loaded = history::load_settings(&path);
    state
        .interval_ms
        .store(loaded.interval_ms, Ordering::Relaxed);
    *lock(&state.settings) = loaded;
    if let Ok(stored) = history::read_project_storage(&path) {
        let mut meta = lock(&state.storage_meta);
        for s in stored {
            let bytes = s.breakdown["bytes"].as_u64().unwrap_or(0);
            meta.insert(s.key, (bytes, s.scanned_at));
        }
    }
    let generation = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    let measure = state.measure_ctx(path.clone());
    let (gen_ref, interval, want, want_dev, want_apps, hidden, history, settings, latest) = (
        state.generation.clone(),
        state.interval_ms.clone(),
        state.want_processes.clone(),
        state.want_dev.clone(),
        state.want_apps.clone(),
        state.hidden.clone(),
        state.history.clone(),
        state.settings.clone(),
        state.latest.clone(),
    );
    let self_pid = std::process::id() as u64;
    thread::Builder::new()
        .name("collector".into())
        .spawn(move || {
            let first = lock(&settings).interval_ms;
            let mut collector = Collector::new(first as f64 / 1000.0);
            let mut model = Model::default();
            let mut dev = devenv::Tracker::default();
            let mut engine = rules::Engine::default();
            let mut active: HashSet<String> = HashSet::new();
            let mut volumes = Vec::new();
            let mut windows: Vec<Window> = Vec::new();
            let mut last_dev: Option<devenv::DevSnapshot> = None;
            let mut projects: Vec<Project> = Vec::new();
            let mut tried: HashSet<String> = HashSet::new();
            let mut socket_ticks = 0u64;
            let mut last_rules: Option<Instant> = None;
            let mut project_log = rules::ProjectLog::default();
            let mut startup_warning = None;
            let mut writer = match history::Writer::open(&path) {
                Ok(w) => Some(w),
                Err(e) => {
                    startup_warning = Some(e);
                    None
                }
            };
            loop {
                let current = lock(&settings).clone();
                let mut ms = interval.load(Ordering::Relaxed);
                if hidden.load(Ordering::Relaxed) && current.performance.slow_when_hidden {
                    ms = (ms * 5).min(MAX_INTERVAL_MS * 3);
                }
                collector.set_interval(ms as f64 / 1000.0);
                thread::sleep(Duration::from_millis(ms));
                if gen_ref.load(Ordering::SeqCst) != generation {
                    return;
                }
                let mut system = collector.sample();
                let samples = std::mem::take(&mut system.processes);
                let point = point_of(&system);
                {
                    let mut h = lock(&history);
                    if h.len() == HISTORY_SECONDS {
                        h.pop_front();
                    }
                    h.push_back(point);
                }
                system.warnings.extend(startup_warning.take());
                if let Some(v) = &system.volumes {
                    volumes.clone_from(v);
                }
                model.refresh(&samples);
                let socket_tick = system.sockets.is_some();
                if socket_tick {
                    windows = desktop::visible_windows();
                    if let Some(table) = &system.sockets {
                        last_dev = Some(dev.snapshot(table, &samples));
                    }
                }
                let apps = model.apps(
                    &samples,
                    &windows,
                    last_dev.as_ref(),
                    &current,
                    point.t / 1000.0,
                );
                let self_key = apps
                    .iter()
                    .find(|a| {
                        a.instances
                            .iter()
                            .any(|i| i.members.iter().any(|m| m.pid == self_pid))
                    })
                    .map(|a| a.key.clone());

                let mut insights = None;
                let mut app_readings = Vec::new();
                if socket_tick {
                    socket_ticks += 1;
                    if let Some(d) = &last_dev {
                        projects = model.projects(d, &apps, &current);
                    }
                    maybe_measure(&measure, &projects, &current, &mut tried);
                    let meta = lock(&measure.meta).clone();
                    let project_facts: Vec<rules::ProjectFact> = projects
                        .iter()
                        .map(|p| rules::ProjectFact {
                            key: p.key.clone(),
                            name: p.name.clone(),
                            storage_bytes: meta.get(&p.key).map(|(b, _)| *b),
                            orphans: p
                                .components
                                .iter()
                                .filter(|c| c.orphan)
                                .map(|c| (c.service.clone(), c.pid))
                                .collect(),
                        })
                        .collect();
                    let facts = app_facts(&apps, &samples);
                    let now_rules = Instant::now();
                    let elapsed = rules_elapsed(last_rules.map(|t| now_rules - t), ms);
                    last_rules = Some(now_rules);
                    let found = engine.evaluate(
                        &rules::Input {
                            memory: system.memory.value.as_ref(),
                            cpu_pct: point.cpu,
                            disk_busy_pct: system.disk_busy_pct.value,
                            volumes: &volumes,
                            apps: &facts,
                            projects: &project_facts,
                            dev: last_dev.as_ref(),
                            elapsed_seconds: elapsed,
                        },
                        &current.thresholds,
                    );
                    let now: HashSet<String> = found.iter().map(|i| i.id.clone()).collect();
                    if let Some(w) = writer.as_mut() {
                        if current.alerts.log_warnings {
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
                        // Starts and stops of dev projects, once detection has had a first look.
                        if last_dev.is_some() {
                            let seen: Vec<rules::ProjectSeen> = projects
                                .iter()
                                .map(|p| rules::ProjectSeen {
                                    key: p.key.clone(),
                                    name: p.name.clone(),
                                    services: p
                                        .components
                                        .iter()
                                        .map(|c| match c.ports.as_slice() {
                                            [] => c.service.clone(),
                                            ports => format!(
                                                "{} on port {}",
                                                c.service,
                                                ports
                                                    .iter()
                                                    .map(|x| x.to_string())
                                                    .collect::<Vec<_>>()
                                                    .join(", ")
                                            ),
                                        })
                                        .collect::<Vec<_>>()
                                        .join(", "),
                                })
                                .collect();
                            for event in project_log.update(&seen) {
                                if current.alerts.log_warnings {
                                    if let Err(e) =
                                        w.record_event((point.t / 1000.0) as i64, &event)
                                    {
                                        system.warnings.push(e);
                                    }
                                }
                            }
                        }
                        if socket_ticks % SEEN_EVERY == 1 && !projects.is_empty() {
                            let seen: Vec<(String, String, String, Vec<String>)> = projects
                                .iter()
                                .map(|p| {
                                    (
                                        p.key.clone(),
                                        p.root.clone(),
                                        p.name.clone(),
                                        p.frameworks.clone(),
                                    )
                                })
                                .collect();
                            if let Err(e) = w.record_projects(unix_now(), &seen) {
                                system.warnings.push(e);
                            }
                        }
                    }
                    active = now;
                    insights = Some(if current.alerts.enabled {
                        found
                    } else {
                        Vec::new()
                    });
                    app_readings = apps
                        .iter()
                        .filter(|a| !a.excluded)
                        .take(12)
                        .map(|a| AppReading {
                            key: a.key.clone(),
                            name: a.name.clone(),
                            ram: a.ram,
                            cpu: a.cpu,
                        })
                        .collect();
                    *lock(&latest) = Latest {
                        apps: apps.clone(),
                        projects: projects.clone(),
                    };
                }
                if let Some(w) = writer.as_mut() {
                    if let Err(e) = w.push(point, app_readings, current.retention_days) {
                        system.warnings.push(e);
                    }
                }
                let wanted = want.load(Ordering::Relaxed);
                let apps_wanted = want_apps.load(Ordering::Relaxed);
                let dev_wanted = want_dev.load(Ordering::Relaxed);
                if apps_wanted && !socket_tick {
                    lock(&latest).apps.clone_from(&apps);
                }
                let frame = UiFrame {
                    dev: last_dev
                        .as_ref()
                        .filter(|_| socket_tick && dev_wanted)
                        .cloned(),
                    insights,
                    point,
                    process_count: samples.len(),
                    top_cpu: top_by(&samples, |p| p.cpu_pct.value.unwrap_or(0.0)),
                    top_ram: top_by(&samples, |p| p.private_ws as f64),
                    processes: wanted.then(|| samples.iter().map(Into::into).collect()),
                    new_paths: if wanted {
                        model.new_paths(&samples)
                    } else {
                        Vec::new()
                    },
                    app_count: apps
                        .iter()
                        .filter(|a| a.kind != telemetry::apps::AppKind::System)
                        .count(),
                    apps: apps_wanted.then_some(apps),
                    project_count: projects.len(),
                    projects: (socket_tick && (dev_wanted || apps_wanted))
                        .then(|| projects.clone()),
                    self_key,
                    uptime_seconds: telemetry::system::uptime_seconds(),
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
pub fn set_views(state: State<'_, Shared>, processes: bool, dev: bool, apps: bool, hidden: bool) {
    state.want_processes.store(processes, Ordering::Relaxed);
    state.want_dev.store(dev, Ordering::Relaxed);
    state.want_apps.store(apps, Ordering::Relaxed);
    state.hidden.store(hidden, Ordering::Relaxed);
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

/// Reads by PID, so the start time is checked first: a reused PID must not show another program's command line.
#[tauri::command]
pub fn process_details(pid: u32, start: String) -> Result<ProcessDetails, String> {
    let start: i64 = start
        .parse()
        .map_err(|_| format!("Invalid process start time: {start}"))?;
    if !details::same_process(pid, start) {
        return Err("That process has ended, or Windows denied access to it.".into());
    }
    Ok(ProcessDetails {
        path: details::image_path(pid),
        command_line: details::command_line(pid).map(|c| details::redact(&c)),
        working_dir: details::working_dir(pid),
    })
}

/// Ends one process after re-checking its identity. See `telemetry::control` for the guards.
#[tauri::command]
pub fn end_process(
    app: AppHandle,
    state: State<'_, Shared>,
    pid: u64,
    start: String,
) -> Result<String, String> {
    let s = lock(&state.settings).clone();
    if !s.apps.allow_force_stop {
        return Err("Ending processes is turned off in Settings.".into());
    }
    let start: i64 = start
        .parse()
        .map_err(|_| format!("Invalid process start time: {start}"))?;
    let rows = process::Reader::default().snapshot()?;
    let target = telemetry::actions::Target { pid, start };
    let result = telemetry::actions::verify(&[target], &rows, &s.apps.protected)
        .and_then(|_| control::end_process(pid, start, &rows));
    crate::commands::audit(&app, &s, "end_process", &format!("PID {pid}"), &result);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use telemetry::metric::Metric;

    #[test]
    fn rules_time_is_measured_and_gaps_are_not_counted() {
        // First check: nothing measured yet, use the expected cadence.
        assert_eq!(rules_elapsed(None, 1000), 3.0);
        // Collection cost makes real ticks longer than the interval; that time counts.
        assert_eq!(rules_elapsed(Some(Duration::from_millis(3300)), 1000), 3.3);
        // Sleep/resume: hours unobserved must not become "sustained for hours".
        assert_eq!(rules_elapsed(Some(Duration::from_secs(3600)), 1000), 0.0);
    }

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

/// Scans exactly the folders the user listed. Reads names and sizes only. Results also refresh the size cache.
#[tauri::command]
pub fn start_scan(
    app: AppHandle,
    state: State<'_, Shared>,
    roots: Vec<String>,
    on_event: Channel<ScanEvent>,
) -> Result<(), String> {
    if roots.is_empty() || roots.len() > 64 {
        return Err("Choose between 1 and 64 folders.".into());
    }
    let db = database_path(&app)?;
    let cancel = state.scan_cancel.clone();
    cancel.store(false, Ordering::SeqCst);
    let mut places = KnownPlaces::from_environment();
    places.ignore = lock(&state.settings).storage.ignored_names.clone();
    // Local, existing folders only: a UNC root would make Windows send credentials to another computer.
    let roots = roots
        .iter()
        .map(|r| telemetry::actions::validate_dir(r))
        .collect::<Result<Vec<PathBuf>, String>>()?;
    thread::Builder::new()
        .name("storage-scan".into())
        .stack_size(SCAN_STACK_BYTES)
        .spawn(move || {
            let mut report = storage::scan(&roots, &places, &cancel, &mut |files, bytes, dir| {
                let _ = on_event.send(ScanEvent::Progress {
                    files,
                    bytes,
                    current: dir.to_string_lossy().into_owned(),
                });
            });
            if !report.cancelled {
                let at = unix_now();
                for root in &report.roots {
                    let prefix = format!(
                        "{}\\",
                        root.path.trim_end_matches('\\').to_ascii_lowercase()
                    );
                    let records: Vec<_> = report
                        .records
                        .iter()
                        .filter(|r| {
                            let p = r.path.to_ascii_lowercase();
                            p == root.path.trim_end_matches('\\').to_ascii_lowercase()
                                || p.starts_with(&prefix)
                        })
                        .cloned()
                        .collect();
                    let _ = history::save_folders(&db, &root.path, &records, at);
                }
            }
            report.records.clear();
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

#[tauri::command(async)]
pub fn history_range(app: AppHandle, seconds: i64) -> Result<history::Series, String> {
    history::read_range(
        &database_path(&app)?,
        unix_now(),
        seconds.clamp(60, 90 * 86_400),
    )
}

#[tauri::command(async)]
pub fn history_apps(app: AppHandle, seconds: i64) -> Result<Vec<history::AppUse>, String> {
    history::read_apps(
        &database_path(&app)?,
        unix_now(),
        seconds.clamp(60, 90 * 86_400),
    )
}

#[tauri::command(async)]
pub fn history_events(app: AppHandle, seconds: i64) -> Result<Vec<history::Event>, String> {
    history::read_events(
        &database_path(&app)?,
        unix_now(),
        seconds.clamp(60, 90 * 86_400),
    )
}

#[tauri::command]
pub fn get_settings(app: AppHandle) -> Result<Settings, String> {
    Ok(history::load_settings(&database_path(&app)?))
}

#[tauri::command]
pub fn default_settings() -> Settings {
    Settings::default()
}

/// Validates, saves and applies settings. Returns what was actually saved, after range checks.
#[tauri::command]
pub fn set_settings(
    app: AppHandle,
    state: State<'_, Shared>,
    settings: Settings,
) -> Result<Settings, String> {
    let settings = settings.clamped();
    history::save_settings(&database_path(&app)?, &settings)?;
    state
        .interval_ms
        .store(settings.interval_ms, Ordering::Relaxed);
    *lock(&state.settings) = settings.clone();
    Ok(settings)
}

#[tauri::command(async)]
pub fn clear_history(app: AppHandle, state: State<'_, Shared>) -> Result<(), String> {
    history::clear(&database_path(&app)?)?;
    lock(&state.storage_meta).clear();
    Ok(())
}

#[tauri::command]
pub fn database_info(app: AppHandle) -> Result<history::DbInfo, String> {
    Ok(history::info(&database_path(&app)?))
}

#[tauri::command]
pub fn history(state: State<'_, Shared>) -> Vec<Point> {
    lock(&state.history).iter().copied().collect()
}
