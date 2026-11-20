//! User-approved actions and on-demand reads. Targets are always resolved from the backend's own latest
//! snapshot (never from process lists sent by the window) and re-verified immediately before acting.

use crate::history::{self, Settings};
use crate::preview;
use crate::stream::{database_path, lock, spawn_measure, unix_now, Latest, Shared};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};
use telemetry::actions::{self, Target, CONSOLE_SHELLS};
use telemetry::apps::{self, App};
use telemetry::process::{RawProcess, Reader};
use telemetry::{desktop, details, storage};

#[derive(Serialize, Debug)]
pub struct ActionResult {
    pub ok: bool,
    pub message: String,
    /// Processes still running afterwards.
    pub remaining: usize,
}

fn done(ok: bool, message: String, remaining: usize) -> Result<ActionResult, String> {
    Ok(ActionResult {
        ok,
        message,
        remaining,
    })
}

/// Writes one line to the audit log when auditing is on. Failures to log never block the action.
pub fn audit(
    app: &AppHandle,
    s: &Settings,
    action: &str,
    target: &str,
    result: &Result<String, String>,
) {
    if !s.safety.audit {
        return;
    }
    if let Ok(db) = database_path(app) {
        let outcome = match result {
            Ok(m) => m.clone(),
            Err(e) => format!("Refused: {e}"),
        };
        if let Err(e) = history::record_audit(&db, unix_now(), action, target, &outcome) {
            eprintln!("audit log write failed for {action}: {e}");
        }
    }
}

static BUSY: std::sync::LazyLock<std::sync::Mutex<HashSet<String>>> =
    std::sync::LazyLock::new(Default::default);

/// Held while an action runs on one application or project, so a second click can't act on the same
/// processes at the same time (for example two restarts starting the server twice). Force stop doesn't
/// wait for it, so a hanging graceful stop can still be overridden.
struct Busy(String);

impl Busy {
    fn claim(key: &str) -> Result<Busy, String> {
        if lock(&BUSY).insert(key.to_string()) {
            Ok(Busy(key.to_string()))
        } else {
            Err("Another action on this is still running. Wait for it to finish.".into())
        }
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        lock(&BUSY).remove(&self.0);
    }
}

fn audit_result(
    app: &AppHandle,
    s: &Settings,
    action: &str,
    target: &str,
    r: &Result<ActionResult, String>,
) {
    let line = match r {
        Ok(a) => Ok(a.message.clone()),
        Err(e) => Err(e.clone()),
    };
    audit(app, s, action, target, &line);
}

fn settings(state: &State<'_, Shared>) -> Settings {
    lock(&state.settings).clone()
}

fn latest(state: &State<'_, Shared>) -> Latest {
    lock(&state.latest).clone()
}

fn find_app<'a>(l: &'a Latest, key: &str) -> Result<&'a App, String> {
    l.apps
        .iter()
        .find(|a| a.key == key)
        .ok_or_else(|| "That application isn't running any more.".to_string())
}

fn targets_of(app: &App, instance: Option<&str>) -> Result<Vec<Target>, String> {
    let raw: Vec<(u64, String)> = app
        .instances
        .iter()
        .filter(|i| instance.is_none_or(|id| i.id == id))
        .flat_map(|i| i.members.iter().map(|m| (m.pid, m.start.clone())))
        .collect();
    if raw.is_empty() {
        return Err("That instance isn't running any more.".into());
    }
    actions::parse_targets(&raw)
}

fn snapshot() -> Result<Vec<RawProcess>, String> {
    Reader::default().snapshot()
}

fn plural(n: usize, word: &str) -> String {
    if n == 1 {
        format!("1 {word}")
    } else {
        format!("{n} {word}es")
    }
}

/// Asks an application (or one instance) to close its windows, then waits for it to exit.
#[tauri::command(async)]
pub fn close_app(
    app: AppHandle,
    state: State<'_, Shared>,
    key: String,
    instance: Option<String>,
) -> Result<ActionResult, String> {
    let s = settings(&state);
    let l = latest(&state);
    let target_app = find_app(&l, &key)?;
    let name = target_app.name.clone();
    let result = (|| {
        let _busy = Busy::claim(&key)?;
        let targets = targets_of(target_app, instance.as_deref())?;
        actions::verify(&targets, &snapshot()?, &s.apps.protected)?;
        let sent = actions::close_windows(&targets, &desktop::visible_windows());
        if sent == 0 {
            return done(
                false,
                format!("{name} has no open windows to close, so it can't be asked to close. Force stop is the only way to end it."),
                targets.len(),
            );
        }
        let timeout = Duration::from_secs_f64(s.safety.graceful_timeout_seconds);
        let left = actions::wait_for_exit(&targets, timeout, &mut snapshot);
        if left.is_empty() {
            done(true, format!("Closed {name}."), 0)
        } else {
            done(
                false,
                format!(
                    "Asked {name} to close. {} of {} still running after {:.0} s. It may be waiting for you, for example to save a file.",
                    left.len(),
                    plural(targets.len(), "process"),
                    s.safety.graceful_timeout_seconds
                ),
                left.len(),
            )
        }
    })();
    audit_result(&app, &s, "close_app", &name, &result);
    result
}

/// Ends every process of an application (or one instance), newest first. The window confirms first.
#[tauri::command(async)]
pub fn force_stop_app(
    app: AppHandle,
    state: State<'_, Shared>,
    key: String,
    instance: Option<String>,
) -> Result<ActionResult, String> {
    let s = settings(&state);
    let l = latest(&state);
    let target_app = find_app(&l, &key)?;
    let name = target_app.name.clone();
    let result = (|| {
        if !s.apps.allow_force_stop {
            return Err("Force stop is turned off in Settings.".to_string());
        }
        let targets = targets_of(target_app, instance.as_deref())?;
        let snap = snapshot()?;
        actions::verify(&targets, &snap, &s.apps.protected)?;
        let (ended, errors) = actions::force_stop(&targets, &snap);
        let left = actions::wait_for_exit(&targets, Duration::from_secs(3), &mut snapshot);
        let mut message = format!("Ended {} of {name}.", plural(ended, "process"));
        if !errors.is_empty() {
            message.push_str(&format!(" {}", errors.join(" ")));
        }
        done(left.is_empty(), message, left.len())
    })();
    audit_result(&app, &s, "force_stop_app", &name, &result);
    result
}

/// The project's processes grouped by instance, from the latest snapshot.
fn project_parts<'a>(l: &'a Latest, key: &str) -> Result<(&'a App, String), String> {
    let p = l
        .projects
        .iter()
        .find(|p| p.key == key)
        .ok_or("That project has nothing running any more.")?;
    Ok((find_app(l, key)?, p.name.clone()))
}

/// Ctrl+C for each launcher, allowed only when everything on its console is the project's own or a shell.
fn interrupt_launchers(
    launchers: &[Target],
    members: &[Target],
    snap: &[RawProcess],
) -> Vec<String> {
    let member_pids: HashSet<u32> = members.iter().map(|t| t.pid as u32).collect();
    let names: HashMap<u32, &str> = snap
        .iter()
        .map(|r| (r.pid as u32, r.name.as_str()))
        .collect();
    let allowed = |p: u32| -> Result<(), String> {
        let name = names.get(&p).copied().unwrap_or("an unknown program");
        if member_pids.contains(&p) || CONSOLE_SHELLS.contains(&name.to_ascii_lowercase().as_str())
        {
            Ok(())
        } else {
            Err(format!(
                "Its console is shared with {name} (PID {p}), so Ctrl+C would reach that program too. Nothing was sent. Force stop ends only the project's own processes."
            ))
        }
    };
    launchers
        .iter()
        .filter_map(|t| actions::interrupt(t.pid as u32, &allowed).err())
        .collect()
}

fn instance_targets(
    app: &App,
    whole: bool,
    instance: Option<&str>,
) -> Result<(Vec<Target>, Vec<Target>), String> {
    let chosen: Vec<_> = app
        .instances
        .iter()
        .filter(|i| whole || instance.is_none_or(|id| i.id == id))
        .collect();
    let launchers: Vec<(u64, String)> = chosen
        .iter()
        .filter_map(|i| i.members.first().map(|m| (m.pid, m.start.clone())))
        .collect();
    let members: Vec<(u64, String)> = chosen
        .iter()
        .flat_map(|i| i.members.iter().map(|m| (m.pid, m.start.clone())))
        .collect();
    Ok((
        actions::parse_targets(&launchers)?,
        actions::parse_targets(&members)?,
    ))
}

/// Stops a project's dev servers the way Ctrl+C in their terminal would, then waits for them to exit.
#[tauri::command(async)]
pub fn stop_project(
    app: AppHandle,
    state: State<'_, Shared>,
    key: String,
    instance: Option<String>,
) -> Result<ActionResult, String> {
    let s = settings(&state);
    let l = latest(&state);
    let (project_app, name) = project_parts(&l, &key)?;
    let result = (|| {
        if !s.dev.allow_server_control {
            return Err("Server control is turned off in Settings.".to_string());
        }
        let _busy = Busy::claim(&key)?;
        let (launchers, members) = instance_targets(
            project_app,
            s.safety.stop_whole_project,
            instance.as_deref(),
        )?;
        let snap = snapshot()?;
        actions::verify(&members, &snap, &s.apps.protected)?;
        let errors = interrupt_launchers(&launchers, &members, &snap);
        if errors.len() == launchers.len() {
            return done(false, errors.join(" "), members.len());
        }
        let timeout = Duration::from_secs_f64(s.safety.graceful_timeout_seconds);
        let left = actions::wait_for_exit(&members, timeout, &mut snapshot);
        let mut message = if left.is_empty() {
            format!("Stopped {name}.")
        } else {
            format!(
                "Sent Ctrl+C to {name}. {} still running after {:.0} s.",
                plural(left.len(), "process"),
                s.safety.graceful_timeout_seconds
            )
        };
        if !errors.is_empty() {
            message.push_str(&format!(" {}", errors.join(" ")));
        }
        done(left.is_empty(), message, left.len())
    })();
    audit_result(&app, &s, "stop_project", &name, &result);
    result
}

#[tauri::command(async)]
pub fn force_stop_project(
    app: AppHandle,
    state: State<'_, Shared>,
    key: String,
) -> Result<ActionResult, String> {
    let s = settings(&state);
    if !s.dev.allow_server_control {
        return Err("Server control is turned off in Settings.".into());
    }
    force_stop_app(app, state, key, None)
}

#[derive(Serialize)]
pub struct LaunchInfo {
    /// Credential-looking values hidden. Shown for confirmation only, never stored.
    pub command: String,
    pub folder: String,
}

fn launcher_of(l: &Latest, key: &str, pid: u64, start: &str) -> Result<(), String> {
    let (project_app, _) = project_parts(l, key)?;
    let ok = project_app.instances.iter().any(|i| {
        i.members
            .first()
            .is_some_and(|m| m.pid == pid && m.start == start)
    });
    if ok {
        Ok(())
    } else {
        Err("That process isn't one of this project's launchers.".into())
    }
}

/// What a restart would run, for the confirmation dialog.
#[tauri::command]
pub fn project_command(
    state: State<'_, Shared>,
    key: String,
    pid: u64,
    start: String,
) -> Result<LaunchInfo, String> {
    launcher_of(&latest(&state), &key, pid, &start)?;
    // The latest snapshot can be seconds old: make sure the PID still names that launcher before reading it.
    actions::verify(&actions::parse_targets(&[(pid, start)])?, &snapshot()?, &[])?;
    let command = details::command_line(pid as u32)
        .ok_or("Windows didn't allow reading its command line.")?;
    let folder = details::working_dir(pid as u32)
        .ok_or("Windows didn't allow reading its working folder.")?;
    Ok(LaunchInfo {
        command: details::redact(&command),
        folder,
    })
}

/// Stops one launcher with Ctrl+C and starts the same command again in a new console window.
#[tauri::command(async)]
pub fn restart_project(
    app: AppHandle,
    state: State<'_, Shared>,
    key: String,
    pid: u64,
    start: String,
) -> Result<ActionResult, String> {
    let s = settings(&state);
    let l = latest(&state);
    let name = l
        .projects
        .iter()
        .find(|p| p.key == key)
        .map(|p| p.name.clone())
        .unwrap_or_default();
    let result = (|| {
        if !s.dev.allow_server_control {
            return Err("Server control is turned off in Settings.".to_string());
        }
        let _busy = Busy::claim(&key)?;
        launcher_of(&l, &key, pid, &start)?;
        let (project_app, _) = project_parts(&l, &key)?;
        let instance = project_app
            .instances
            .iter()
            .find(|i| i.members.first().is_some_and(|m| m.pid == pid))
            .map(|i| i.id.clone());
        let (launchers, members) = instance_targets(project_app, false, instance.as_deref())?;
        let snap = snapshot()?;
        actions::verify(&members, &snap, &s.apps.protected)?;
        // Read what to run again before stopping it; the command line is held in memory only.
        let command = details::command_line(pid as u32)
            .ok_or("Windows didn't allow reading its command line.")?;
        let folder = details::working_dir(pid as u32)
            .ok_or("Windows didn't allow reading its working folder.")?;
        let image = details::image_path(pid as u32);
        let errors = interrupt_launchers(&launchers, &members, &snap);
        if !errors.is_empty() {
            return done(false, errors.join(" "), members.len());
        }
        let timeout = Duration::from_secs_f64(s.safety.graceful_timeout_seconds);
        let left = actions::wait_for_exit(&members, timeout, &mut snapshot);
        if !left.is_empty() {
            return done(
                false,
                format!(
                    "{name} didn't stop within {:.0} s, so nothing was restarted.",
                    s.safety.graceful_timeout_seconds
                ),
                left.len(),
            );
        }
        let runtime_dir = image
            .as_deref()
            .filter(|p| {
                Path::new(p)
                    .file_name()
                    .is_some_and(|n| apps::is_helper(&n.to_string_lossy()))
            })
            .and_then(|p| Path::new(p).parent().map(Path::to_path_buf));
        actions::spawn_in_console(&command, Path::new(&folder), runtime_dir.as_deref())?;
        done(
            true,
            format!("Restarted {name} in a new terminal window."),
            0,
        )
    })();
    audit_result(&app, &s, "restart_project", &name, &result);
    result
}

/// What a stopped project's manifests offer to run, for the Start menu.
#[tauri::command]
pub fn start_choices(root: String) -> Result<Vec<String>, String> {
    let dir = actions::validate_dir(&root)?;
    Ok(telemetry::devenv::start_commands(&dir))
}

static STARTED: std::sync::LazyLock<std::sync::Mutex<HashMap<String, std::time::Instant>>> =
    std::sync::LazyLock::new(Default::default);

/// Starts one of the project's own manifest commands in a new terminal window. The command is matched
/// against what the folder declares, never run as sent, and a project that is already running is refused.
#[tauri::command]
pub fn start_project(
    app: AppHandle,
    state: State<'_, Shared>,
    root: String,
    command: String,
) -> Result<ActionResult, String> {
    let s = settings(&state);
    let result = (|| {
        if !s.dev.allow_server_control {
            return Err("Server control is turned off in Settings.".to_string());
        }
        let dir = actions::validate_dir(&root)?;
        let key = dir.to_string_lossy().to_lowercase();
        if latest(&state)
            .projects
            .iter()
            .any(|p| p.root.to_lowercase() == key)
        {
            return Err("It is already running.".to_string());
        }
        if !telemetry::devenv::start_commands(&dir).contains(&command) {
            return Err("That command isn't one this project's manifest declares.".to_string());
        }
        // A new server takes a few seconds to show up as running; a second click meanwhile must not start it twice.
        {
            let mut recent = lock(&STARTED);
            recent.retain(|_, at| at.elapsed() < Duration::from_secs(20));
            if recent.contains_key(&key) {
                return Err("It was just started. Give it a few seconds to appear.".to_string());
            }
            recent.insert(key.clone(), std::time::Instant::now());
        }
        actions::spawn_in_console(&command, &dir, None).inspect_err(|_| {
            lock(&STARTED).remove(&key);
        })?;
        done(
            true,
            format!("Started {command} in a new terminal window."),
            0,
        )
    })();
    audit_result(&app, &s, "start_project", &root, &result);
    result
}

/// Bumped by every search, so a newer one (or a cancel) stops the walk in progress.
static SEARCH_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Finds names under a folder. Read-only: names and sizes from directory listings, no file is opened.
#[tauri::command(async)]
pub fn search_folder(
    state: State<'_, Shared>,
    root: String,
    query: String,
) -> Result<storage::Search, String> {
    use std::sync::atomic::Ordering;
    let query = query.trim().to_string();
    if query.is_empty() || query.chars().count() > 200 {
        return Err("Type 1 to 200 characters to search for.".into());
    }
    let dir = actions::validate_dir(&root)?;
    let me = SEARCH_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let ignore = settings(&state).storage.ignored_names;
    Ok(storage::search_names(
        &dir,
        &query,
        &ignore,
        500,
        Duration::from_secs(60),
        &|| SEARCH_GEN.load(Ordering::SeqCst) != me,
    ))
}

#[tauri::command]
pub fn cancel_search() {
    SEARCH_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
}

#[tauri::command]
pub fn open_folder(path: String) -> Result<(), String> {
    actions::open_folder(&path)
}

#[tauri::command]
pub fn open_terminal(path: String) -> Result<(), String> {
    actions::open_terminal(&path)
}

#[tauri::command]
pub fn open_url(state: State<'_, Shared>, url: String) -> Result<(), String> {
    actions::open_url(&url, &settings(&state).preview.allowed_hosts)
}

#[derive(Serialize, Clone)]
pub struct Thumbnail {
    pub data: String,
    pub taken_at: i64,
}

/// A picture of a local page, from the cache unless it is older than the configured refresh time.
#[tauri::command(async)]
pub fn thumbnail(
    app: AppHandle,
    state: State<'_, Shared>,
    url: String,
    force: bool,
) -> Result<Thumbnail, String> {
    let s = settings(&state);
    if !s.preview.thumbnails {
        return Err("Thumbnails are turned off in Settings.".into());
    }
    let url = actions::validate_local_url(&url, &s.preview.allowed_hosts)?;
    let max_age = (s.preview.thumbnail_minutes * 60.0) as i64;
    if !force {
        if let Some((at, data)) = lock(&state.thumbs).get(&url) {
            if unix_now() - at < max_age {
                return Ok(Thumbnail {
                    data: data.clone(),
                    taken_at: *at,
                });
            }
        }
    }
    let work = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("thumbnails");
    let png = preview::capture(&url, &work)?;
    let data = preview::data_url(&png);
    let at = unix_now();
    let mut thumbs = lock(&state.thumbs);
    if thumbs.len() > 32 {
        thumbs.clear();
    }
    thumbs.insert(url, (at, data.clone()));
    Ok(Thumbnail { data, taken_at: at })
}

/// Brings one window of an application to the front. The handle comes from the window and is only acted on
/// while it still belongs to `pid`.
#[tauri::command]
pub fn focus_window(handle: u64, pid: u64) -> Result<(), String> {
    if desktop::focus(handle, pid) {
        Ok(())
    } else {
        Err("That window has closed, or Windows didn't allow switching to it.".into())
    }
}

/// Icons of program files as PNG data URLs, cached per path. Only absolute local `.exe` paths are read;
/// network paths are refused because reading them can send credentials to another computer.
#[tauri::command(async)]
pub fn app_icons(paths: Vec<String>) -> Vec<Option<String>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<HashMap<String, Option<String>>>> =
        std::sync::OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    paths
        .iter()
        .take(64)
        .map(|path| {
            let key = path.to_lowercase();
            if let Some(hit) = lock(cache).get(&key) {
                return hit.clone();
            }
            let local = actions::local_path(path).is_ok_and(|p| {
                p.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe")) && p.is_file()
            });
            let icon = if local {
                telemetry::icon::of_file(path)
                    .and_then(|px| encode_png(&px))
                    .map(|png| preview::data_url(&png))
            } else {
                None
            };
            let mut c = lock(cache);
            if c.len() > 512 {
                c.clear();
            }
            c.insert(key, icon.clone());
            icon
        })
        .collect()
}

fn encode_png(px: &telemetry::icon::Pixels) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut enc = png::Encoder::new(&mut out, px.width, px.height);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.write_header().ok()?.write_image_data(&px.rgba).ok()?;
    Some(out)
}

#[tauri::command]
pub fn thumbnails_available() -> bool {
    preview::available()
}

#[derive(Serialize)]
pub struct FolderView {
    pub listing: storage::Listing,
    /// Cached sizes of this folder and its subfolders, keyed by lowercased path.
    pub sizes: HashMap<String, history::CachedFolder>,
    pub stale_before: i64,
}

/// One folder's entries, with cached sizes for it and its subfolders. Reads names and sizes only.
#[tauri::command(async)]
pub fn list_folder(
    app: AppHandle,
    state: State<'_, Shared>,
    path: String,
) -> Result<FolderView, String> {
    let dir = actions::validate_dir(&path)?;
    let listing = storage::list_folder(&dir);
    let mut wanted: Vec<String> = listing
        .items
        .iter()
        .filter(|i| i.is_dir)
        .map(|i| i.path.clone())
        .collect();
    wanted.push(listing.path.clone());
    let sizes = history::lookup_folders(&database_path(&app)?, &wanted)?;
    let s = settings(&state);
    Ok(FolderView {
        listing,
        sizes,
        stale_before: unix_now() - (s.storage.cache_days * 86_400.0) as i64,
    })
}

/// Measures a running or listed project's folder in the background. Returns false if one is already running.
#[tauri::command]
pub fn measure_project(
    app: AppHandle,
    state: State<'_, Shared>,
    root: String,
) -> Result<bool, String> {
    let dir = actions::validate_dir(&root)?;
    let root = dir.to_string_lossy().into_owned();
    let ctx = state.measure_ctx(database_path(&app)?);
    Ok(spawn_measure(&ctx, apps::project_key(&root), root))
}

#[tauri::command]
pub fn cancel_measure(state: State<'_, Shared>) {
    state
        .measure_cancel
        .store(true, std::sync::atomic::Ordering::SeqCst);
}

#[tauri::command]
pub fn measuring(state: State<'_, Shared>) -> bool {
    state.measuring.load(std::sync::atomic::Ordering::SeqCst)
}

#[tauri::command(async)]
pub fn project_storage(app: AppHandle) -> Result<Vec<history::StoredBreakdown>, String> {
    history::read_project_storage(&database_path(&app)?)
}

#[tauri::command(async)]
pub fn projects_seen(app: AppHandle) -> Result<Vec<history::SeenProject>, String> {
    history::read_projects_seen(&database_path(&app)?)
}

const PROJECT_MARKERS: [&str; 8] = [
    "package.json",
    "pyproject.toml",
    "requirements.txt",
    "manage.py",
    "pom.xml",
    "build.gradle",
    "Cargo.toml",
    ".git",
];

/// Direct subfolders of the project folders in Settings that look like projects.
#[tauri::command(async)]
pub fn configured_projects(state: State<'_, Shared>) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for root in settings(&state).dev.project_roots {
        let Ok(dir) = actions::validate_dir(&root) else {
            continue;
        };
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for e in entries.filter_map(Result::ok).take(500) {
            let p = e.path();
            if p.is_dir() && PROJECT_MARKERS.iter().any(|m| p.join(m).exists()) {
                out.push((
                    e.file_name().to_string_lossy().into_owned(),
                    p.to_string_lossy().into_owned(),
                ));
            }
            if out.len() >= 200 {
                return out;
            }
        }
    }
    out
}

#[tauri::command(async)]
pub fn history_app(
    app: AppHandle,
    key: String,
    seconds: i64,
) -> Result<history::AppSeries, String> {
    // Keys are a short prefix plus a path or name; anything longer isn't one of ours.
    if key.is_empty() || key.len() > 1024 {
        return Err("Invalid application key.".into());
    }
    history::read_app_series(
        &database_path(&app)?,
        unix_now(),
        seconds.clamp(60, 90 * 86_400),
        &key,
    )
}

#[tauri::command(async)]
pub fn history_summary(
    app: AppHandle,
    state: State<'_, Shared>,
    seconds: i64,
) -> Result<history::Summary, String> {
    let t = settings(&state).thresholds;
    history::read_summary(
        &database_path(&app)?,
        unix_now(),
        seconds.clamp(60, 90 * 86_400),
        t.cpu_pct,
        t.memory_pct,
    )
}

#[tauri::command(async)]
pub fn audit_log(app: AppHandle) -> Result<Vec<history::AuditEntry>, String> {
    history::read_audit(&database_path(&app)?, 200)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_action_at_a_time_per_target() {
        let first = Busy::claim("project:x").unwrap();
        assert!(Busy::claim("project:x").is_err());
        assert!(
            Busy::claim("project:y").is_ok(),
            "other targets aren't blocked"
        );
        drop(first);
        assert!(
            Busy::claim("project:x").is_ok(),
            "released when the action ends"
        );
    }
}
