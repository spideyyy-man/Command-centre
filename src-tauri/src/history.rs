//! Bounded metric history in SQLite. Writes are batched to limit SSD wear. Command lines are never stored.
//! Schema changes are additive and versioned with `user_version`; a v1 database upgrades in place.

use crate::stream::Point;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use telemetry::rules::{Insight, Thresholds};
use telemetry::storage::{Breakdown, FolderRecord};

#[cfg(test)]
const SCHEMA_VERSION: i64 = 3;
const RAW_RETENTION_SECS: i64 = 3600;
const EVENT_RETENTION_SECS: i64 = 30 * 86_400;
const AUDIT_RETENTION_SECS: i64 = 90 * 86_400;
pub const FLUSH_EVERY: usize = 30;
pub const DEFAULT_RETENTION_DAYS: f64 = 7.0;

// Each step runs inside `migrate`'s write transaction, so the scripts have no BEGIN/COMMIT of their own.
const V1: &str = "
     CREATE TABLE IF NOT EXISTS raw (t INTEGER PRIMARY KEY, cpu REAL, ram REAL, gpu REAL, disk REAL, net REAL);
     CREATE TABLE IF NOT EXISTS minute (
       t INTEGER PRIMARY KEY, n INTEGER NOT NULL,
       cpu_sum REAL, cpu_max REAL, ram_sum REAL, ram_max REAL, gpu_sum REAL, gpu_max REAL,
       disk_sum REAL, disk_max REAL, net_sum REAL, net_max REAL);
     CREATE TABLE IF NOT EXISTS app_minute (t INTEGER NOT NULL, name TEXT NOT NULL, ram REAL, PRIMARY KEY (t, name));
     CREATE TABLE IF NOT EXISTS events (t INTEGER NOT NULL, id TEXT NOT NULL, severity TEXT NOT NULL, text TEXT NOT NULL);
     CREATE INDEX IF NOT EXISTS events_t ON events (t);
     CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
     PRAGMA user_version = 1;";

/// Additive only: existing rows keep their values and new columns start as NULL.
const V2: &str = "
     ALTER TABLE app_minute ADD COLUMN cpu REAL;
     ALTER TABLE events ADD COLUMN subject TEXT;
     ALTER TABLE events ADD COLUMN evidence TEXT;
     CREATE TABLE IF NOT EXISTS audit (t INTEGER NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, result TEXT NOT NULL);
     CREATE INDEX IF NOT EXISTS audit_t ON audit (t);
     CREATE TABLE IF NOT EXISTS projects_seen (key TEXT PRIMARY KEY, root TEXT NOT NULL, name TEXT NOT NULL, frameworks TEXT NOT NULL, last_seen INTEGER NOT NULL);
     CREATE TABLE IF NOT EXISTS folder_cache (key TEXT PRIMARY KEY, path TEXT NOT NULL, bytes INTEGER NOT NULL, files INTEGER NOT NULL, folders INTEGER NOT NULL, newest INTEGER NOT NULL, scanned_at INTEGER NOT NULL);
     CREATE TABLE IF NOT EXISTS project_storage (key TEXT PRIMARY KEY, json TEXT NOT NULL, scanned_at INTEGER NOT NULL);
     PRAGMA user_version = 2;";

/// Application history keyed by application identity instead of display name, so two programs that share a
/// name no longer overwrite each other. Every existing row is kept; their identity was the display name only,
/// so they get a `legacy:` key that can't match a live application key.
const V3: &str = "
     CREATE TABLE app_minute_v3 (t INTEGER NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL, ram REAL, cpu REAL, PRIMARY KEY (t, key));
     INSERT INTO app_minute_v3 (t, key, name, ram, cpu) SELECT t, 'legacy:' || name, name, ram, cpu FROM app_minute;
     DROP TABLE app_minute;
     ALTER TABLE app_minute_v3 RENAME TO app_minute;
     PRAGMA user_version = 3;";

const MIGRATIONS: [(i64, &str); 3] = [(1, V1), (2, V2), (3, V3)];

fn user_version(conn: &Connection) -> rusqlite::Result<i64> {
    conn.pragma_query_value(None, "user_version", |r| r.get(0))
}

/// Runs each missing step in its own write transaction, re-reading the version once the lock is held: the
/// collector and a window query can open the database at the same moment on first launch.
fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    for (version, step) in MIGRATIONS {
        if user_version(conn)? >= version {
            continue;
        }
        conn.execute_batch("BEGIN IMMEDIATE")?;
        let result = user_version(conn).and_then(|now| {
            if now < version {
                conn.execute_batch(step)
            } else {
                Ok(())
            }
        });
        match result {
            Ok(()) => conn.execute_batch("COMMIT")?,
            Err(e) => {
                let _ = conn.execute_batch("ROLLBACK");
                return Err(e);
            }
        }
    }
    Ok(())
}

fn open(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    // First, so the pragmas below wait for another connection instead of failing with "database is locked".
    conn.busy_timeout(std::time::Duration::from_secs(3))?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    migrate(&conn)?;
    Ok(conn)
}

fn err(e: rusqlite::Error) -> String {
    e.to_string()
}

/// One application's reading for the per-minute application history.
pub struct AppReading {
    /// The application's identity key (`pkg:`, `path:`, `project:` or `name:`), not its display name.
    pub key: String,
    pub name: String,
    pub ram: u64,
    pub cpu: Option<f64>,
}

/// Written from the collector thread only.
pub struct Writer {
    conn: Connection,
    buffer: Vec<Point>,
    apps: Vec<AppReading>,
}

impl Writer {
    pub fn open(path: &Path) -> Result<Self, String> {
        Ok(Self {
            conn: open(path).map_err(|e| format!("history database: {e}"))?,
            buffer: Vec::with_capacity(FLUSH_EVERY),
            apps: Vec::new(),
        })
    }

    /// Queues a point. Returns an error message if a batch couldn't be written; the app carries on without it.
    pub fn push(
        &mut self,
        point: Point,
        apps: Vec<AppReading>,
        retention_days: f64,
    ) -> Result<(), String> {
        self.buffer.push(point);
        if !apps.is_empty() {
            self.apps = apps;
        }
        if self.buffer.len() < FLUSH_EVERY {
            return Ok(());
        }
        let result = self
            .flush(retention_days)
            .map_err(|e| format!("could not save history: {e}"));
        self.buffer.clear();
        result
    }

    fn flush(&mut self, retention_days: f64) -> rusqlite::Result<()> {
        let now = self
            .buffer
            .last()
            .map(|p| (p.t / 1000.0) as i64)
            .unwrap_or(0);
        let tx = self.conn.transaction()?;
        {
            let mut raw = tx.prepare_cached(
                "INSERT OR REPLACE INTO raw (t, cpu, ram, gpu, disk, net) VALUES (?,?,?,?,?,?)",
            )?;
            let mut minute = tx.prepare_cached(
                "INSERT INTO minute VALUES (?1, 1, ?2, ?2, ?3, ?3, ?4, ?4, ?5, ?5, ?6, ?6)
                 ON CONFLICT(t) DO UPDATE SET n = n + 1,
                   cpu_sum = COALESCE(cpu_sum + excluded.cpu_sum, cpu_sum, excluded.cpu_sum),
                   cpu_max = max(COALESCE(cpu_max, excluded.cpu_max), COALESCE(excluded.cpu_max, cpu_max)),
                   ram_sum = COALESCE(ram_sum + excluded.ram_sum, ram_sum, excluded.ram_sum),
                   ram_max = max(COALESCE(ram_max, excluded.ram_max), COALESCE(excluded.ram_max, ram_max)),
                   gpu_sum = COALESCE(gpu_sum + excluded.gpu_sum, gpu_sum, excluded.gpu_sum),
                   gpu_max = max(COALESCE(gpu_max, excluded.gpu_max), COALESCE(excluded.gpu_max, gpu_max)),
                   disk_sum = COALESCE(disk_sum + excluded.disk_sum, disk_sum, excluded.disk_sum),
                   disk_max = max(COALESCE(disk_max, excluded.disk_max), COALESCE(excluded.disk_max, disk_max)),
                   net_sum = COALESCE(net_sum + excluded.net_sum, net_sum, excluded.net_sum),
                   net_max = max(COALESCE(net_max, excluded.net_max), COALESCE(excluded.net_max, net_max))",
            )?;
            for p in &self.buffer {
                let t = (p.t / 1000.0) as i64;
                raw.execute(params![t, p.cpu, p.ram, p.gpu, p.disk, p.net])?;
                minute.execute(params![t - t % 60, p.cpu, p.ram, p.gpu, p.disk, p.net])?;
            }
            let mut app = tx.prepare_cached(
                "INSERT OR REPLACE INTO app_minute (t, key, name, ram, cpu) VALUES (?,?,?,?,?)",
            )?;
            for a in self.apps.iter().take(12) {
                app.execute(params![now - now % 60, a.key, a.name, a.ram as f64, a.cpu])?;
            }
            let oldest = now - (retention_days * 86_400.0) as i64;
            tx.execute("DELETE FROM raw WHERE t < ?", [now - RAW_RETENTION_SECS])?;
            tx.execute("DELETE FROM minute WHERE t < ?", [oldest])?;
            tx.execute("DELETE FROM app_minute WHERE t < ?", [oldest])?;
            tx.execute(
                "DELETE FROM events WHERE t < ?",
                [now - EVENT_RETENTION_SECS],
            )?;
            tx.execute(
                "DELETE FROM audit WHERE t < ?",
                [now - AUDIT_RETENTION_SECS],
            )?;
        }
        tx.commit()
    }

    /// Records an insight the moment it first appears, with what it is about and its evidence.
    pub fn record_event(&mut self, t: i64, insight: &Insight) -> Result<(), String> {
        let severity = format!("{:?}", insight.severity).to_lowercase();
        let subject = insight
            .subject
            .as_ref()
            .map(|s| format!("{}:{}", format!("{:?}", s.kind).to_lowercase(), s.key));
        self.conn
            .execute(
                "INSERT INTO events (t, id, severity, text, subject, evidence) VALUES (?,?,?,?,?,?)",
                params![t, insight.id, severity, insight.text, subject, insight.evidence.join("\n")],
            )
            .map(|_| ())
            .map_err(|e| format!("could not save event: {e}"))
    }

    /// Remembers running projects so they can be listed after they stop.
    pub fn record_projects(
        &mut self,
        t: i64,
        projects: &[(String, String, String, Vec<String>)],
    ) -> Result<(), String> {
        let mut q = self
            .conn
            .prepare_cached(
                "INSERT INTO projects_seen VALUES (?,?,?,?,?)
                 ON CONFLICT(key) DO UPDATE SET name = excluded.name, frameworks = excluded.frameworks, last_seen = excluded.last_seen",
            )
            .map_err(err)?;
        for (key, root, name, frameworks) in projects {
            q.execute(params![key, root, name, frameworks.join(", "), t])
                .map_err(err)?;
        }
        Ok(())
    }
}

#[derive(Serialize, Default)]
pub struct Series {
    pub t: Vec<i64>,
    pub cpu: Vec<Option<f64>>,
    pub ram: Vec<Option<f64>>,
    pub gpu: Vec<Option<f64>>,
    pub disk: Vec<Option<f64>>,
    pub net: Vec<Option<f64>>,
    pub cpu_max: Vec<Option<f64>>,
    pub ram_max: Vec<Option<f64>>,
    pub resolution_seconds: u32,
}

pub fn read_range(path: &Path, now: i64, seconds: i64) -> Result<Series, String> {
    let conn = open(path).map_err(err)?;
    let from = now - seconds;
    let mut s = Series::default();
    if seconds <= RAW_RETENTION_SECS {
        s.resolution_seconds = 1;
        let mut q = conn
            .prepare("SELECT t, cpu, ram, gpu, disk, net FROM raw WHERE t >= ? ORDER BY t")
            .map_err(err)?;
        let mut rows = q.query([from]).map_err(err)?;
        while let Some(r) = rows.next().map_err(err)? {
            s.t.push(r.get(0).map_err(err)?);
            let cpu: Option<f64> = r.get(1).map_err(err)?;
            let ram: Option<f64> = r.get(2).map_err(err)?;
            s.cpu.push(cpu);
            s.ram.push(ram);
            s.gpu.push(r.get(3).map_err(err)?);
            s.disk.push(r.get(4).map_err(err)?);
            s.net.push(r.get(5).map_err(err)?);
            s.cpu_max.push(cpu);
            s.ram_max.push(ram);
        }
    } else {
        s.resolution_seconds = 60;
        let mut q = conn
            .prepare(
                "SELECT t, cpu_sum/n, ram_sum/n, gpu_sum/n, disk_sum/n, net_sum/n, cpu_max, ram_max
                 FROM minute WHERE t >= ? ORDER BY t",
            )
            .map_err(err)?;
        let mut rows = q.query([from]).map_err(err)?;
        while let Some(r) = rows.next().map_err(err)? {
            s.t.push(r.get(0).map_err(err)?);
            s.cpu.push(r.get(1).map_err(err)?);
            s.ram.push(r.get(2).map_err(err)?);
            s.gpu.push(r.get(3).map_err(err)?);
            s.disk.push(r.get(4).map_err(err)?);
            s.net.push(r.get(5).map_err(err)?);
            s.cpu_max.push(r.get(6).map_err(err)?);
            s.ram_max.push(r.get(7).map_err(err)?);
        }
    }
    Ok(s)
}

#[derive(Serialize)]
pub struct AppUse {
    /// Identity key. `legacy:` means the rows were recorded before identity was stored and only name them.
    pub key: String,
    pub name: String,
    pub average: f64,
    pub peak: f64,
    /// None for periods recorded before v2, which didn't store application CPU.
    pub cpu_average: Option<f64>,
    pub cpu_peak: Option<f64>,
    pub minutes: i64,
}

pub fn read_apps(path: &Path, now: i64, seconds: i64) -> Result<Vec<AppUse>, String> {
    let conn = open(path).map_err(err)?;
    let mut q = conn
        .prepare(
            // shortcut: MAX(name) picks one display name if an app was renamed within the period; fine while
            // names under one key rarely change, upgrade to "name of the newest row" if that shows up.
            "SELECT key, MAX(name), AVG(ram), MAX(ram), AVG(cpu), MAX(cpu), COUNT(*) FROM app_minute
             WHERE t >= ? GROUP BY key ORDER BY AVG(ram) DESC LIMIT 15",
        )
        .map_err(err)?;
    let rows = q
        .query_map([now - seconds], |r| {
            Ok(AppUse {
                key: r.get(0)?,
                name: r.get(1)?,
                average: r.get(2)?,
                peak: r.get(3)?,
                cpu_average: r.get(4)?,
                cpu_peak: r.get(5)?,
                minutes: r.get(6)?,
            })
        })
        .map_err(err)?;
    rows.collect::<Result<_, _>>().map_err(err)
}

#[derive(Serialize, Default)]
pub struct AppSeries {
    pub t: Vec<i64>,
    pub ram: Vec<Option<f64>>,
    pub cpu: Vec<Option<f64>>,
}

pub fn read_app_series(
    path: &Path,
    now: i64,
    seconds: i64,
    key: &str,
) -> Result<AppSeries, String> {
    let conn = open(path).map_err(err)?;
    let mut q = conn
        .prepare("SELECT t, ram, cpu FROM app_minute WHERE t >= ? AND key = ? ORDER BY t")
        .map_err(err)?;
    let mut rows = q.query(params![now - seconds, key]).map_err(err)?;
    let mut s = AppSeries::default();
    while let Some(r) = rows.next().map_err(err)? {
        s.t.push(r.get(0).map_err(err)?);
        s.ram.push(r.get(1).map_err(err)?);
        s.cpu.push(r.get(2).map_err(err)?);
    }
    Ok(s)
}

/// Facts about a period, computed from the per-minute rollups.
#[derive(Serialize, Default, PartialEq, Debug)]
pub struct Summary {
    pub minutes: i64,
    pub cpu_average: Option<f64>,
    pub cpu_peak: Option<f64>,
    pub ram_average: Option<f64>,
    pub ram_peak: Option<f64>,
    /// Minutes whose average was at or above the configured limits.
    pub minutes_cpu_high: i64,
    pub minutes_ram_high: i64,
    pub disk_peak: Option<f64>,
    pub net_peak: Option<f64>,
}

pub fn read_summary(
    path: &Path,
    now: i64,
    seconds: i64,
    cpu_limit: f64,
    ram_limit: f64,
) -> Result<Summary, String> {
    let conn = open(path).map_err(err)?;
    conn.query_row(
        "SELECT COUNT(*), AVG(cpu_sum/n), MAX(cpu_max), AVG(ram_sum/n), MAX(ram_max),
                COALESCE(SUM(cpu_sum/n >= ?2), 0), COALESCE(SUM(ram_sum/n >= ?3), 0), MAX(disk_max), MAX(net_max)
         FROM minute WHERE t >= ?1",
        params![now - seconds, cpu_limit, ram_limit],
        |r| {
            Ok(Summary {
                minutes: r.get(0)?,
                cpu_average: r.get(1)?,
                cpu_peak: r.get(2)?,
                ram_average: r.get(3)?,
                ram_peak: r.get(4)?,
                minutes_cpu_high: r.get(5)?,
                minutes_ram_high: r.get(6)?,
                disk_peak: r.get(7)?,
                net_peak: r.get(8)?,
            })
        },
    )
    .map_err(err)
}

#[derive(Serialize)]
pub struct Event {
    pub t: i64,
    pub severity: String,
    pub text: String,
    pub subject: Option<String>,
    pub evidence: Vec<String>,
}

pub fn read_events(path: &Path, now: i64, seconds: i64) -> Result<Vec<Event>, String> {
    let conn = open(path).map_err(err)?;
    let mut q = conn
        .prepare("SELECT t, severity, text, subject, evidence FROM events WHERE t >= ? ORDER BY t DESC LIMIT 300")
        .map_err(err)?;
    let rows = q
        .query_map([now - seconds], |r| {
            let evidence: Option<String> = r.get(4)?;
            Ok(Event {
                t: r.get(0)?,
                severity: r.get(1)?,
                text: r.get(2)?,
                subject: r.get(3)?,
                evidence: evidence
                    .map(|e| {
                        e.lines()
                            .filter(|l| !l.is_empty())
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default(),
            })
        })
        .map_err(err)?;
    rows.collect::<Result<_, _>>().map_err(err)
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct AuditEntry {
    pub t: i64,
    pub action: String,
    pub target: String,
    pub result: String,
}

pub fn record_audit(
    path: &Path,
    t: i64,
    action: &str,
    target: &str,
    result: &str,
) -> Result<(), String> {
    open(path)
        .map_err(err)?
        .execute(
            "INSERT INTO audit VALUES (?,?,?,?)",
            params![t, action, target, result],
        )
        .map(|_| ())
        .map_err(err)
}

pub fn read_audit(path: &Path, limit: u32) -> Result<Vec<AuditEntry>, String> {
    let conn = open(path).map_err(err)?;
    let mut q = conn
        .prepare("SELECT t, action, target, result FROM audit ORDER BY t DESC LIMIT ?")
        .map_err(err)?;
    let rows = q
        .query_map([limit.min(500)], |r| {
            Ok(AuditEntry {
                t: r.get(0)?,
                action: r.get(1)?,
                target: r.get(2)?,
                result: r.get(3)?,
            })
        })
        .map_err(err)?;
    rows.collect::<Result<_, _>>().map_err(err)
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct SeenProject {
    pub key: String,
    pub root: String,
    pub name: String,
    pub frameworks: String,
    pub last_seen: i64,
}

pub fn read_projects_seen(path: &Path) -> Result<Vec<SeenProject>, String> {
    let conn = open(path).map_err(err)?;
    let mut q = conn
        .prepare("SELECT key, root, name, frameworks, last_seen FROM projects_seen ORDER BY last_seen DESC LIMIT 100")
        .map_err(err)?;
    let rows = q
        .query_map([], |r| {
            Ok(SeenProject {
                key: r.get(0)?,
                root: r.get(1)?,
                name: r.get(2)?,
                frameworks: r.get(3)?,
                last_seen: r.get(4)?,
            })
        })
        .map_err(err)?;
    rows.collect::<Result<_, _>>().map_err(err)
}

/// Replaces the cached sizes under `root` with a fresh scan's records.
pub fn save_folders(
    path: &Path,
    root: &str,
    records: &[FolderRecord],
    scanned_at: i64,
) -> Result<(), String> {
    let mut conn = open(path).map_err(err)?;
    let key = root.trim_end_matches('\\').to_ascii_lowercase();
    let tx = conn.transaction().map_err(err)?;
    // Everything strictly under the root sorts between "root\" and "root]" (']' follows '\').
    tx.execute(
        "DELETE FROM folder_cache WHERE key = ?1 OR (key >= ?1 || '\\' AND key < ?1 || ']')",
        [&key],
    )
    .map_err(err)?;
    {
        let mut q = tx
            .prepare_cached("INSERT OR REPLACE INTO folder_cache VALUES (?,?,?,?,?,?,?)")
            .map_err(err)?;
        for r in records {
            q.execute(params![
                r.path.trim_end_matches('\\').to_ascii_lowercase(),
                r.path,
                r.bytes as i64,
                r.files as i64,
                r.folders as i64,
                r.newest,
                scanned_at
            ])
            .map_err(err)?;
        }
    }
    tx.commit().map_err(err)
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct CachedFolder {
    pub bytes: u64,
    pub files: u64,
    pub folders: u64,
    pub newest: i64,
    pub scanned_at: i64,
}

/// Cached sizes for the given folder paths, keyed by lowercased path.
pub fn lookup_folders(
    path: &Path,
    folders: &[String],
) -> Result<HashMap<String, CachedFolder>, String> {
    let conn = open(path).map_err(err)?;
    let mut q = conn
        .prepare_cached(
            "SELECT bytes, files, folders, newest, scanned_at FROM folder_cache WHERE key = ?",
        )
        .map_err(err)?;
    let mut out = HashMap::new();
    for f in folders {
        let key = f.trim_end_matches('\\').to_ascii_lowercase();
        let hit = q
            .query_row([&key], |r| {
                Ok(CachedFolder {
                    bytes: r.get::<_, i64>(0)? as u64,
                    files: r.get::<_, i64>(1)? as u64,
                    folders: r.get::<_, i64>(2)? as u64,
                    newest: r.get(3)?,
                    scanned_at: r.get(4)?,
                })
            })
            .optional()
            .map_err(err)?;
        if let Some(h) = hit {
            out.insert(key, h);
        }
    }
    Ok(out)
}

pub fn save_project_storage(
    path: &Path,
    key: &str,
    b: &Breakdown,
    scanned_at: i64,
) -> Result<(), String> {
    let json = serde_json::to_string(b).map_err(|e| e.to_string())?;
    open(path)
        .map_err(err)?
        .execute(
            "INSERT OR REPLACE INTO project_storage VALUES (?,?,?)",
            params![key, json, scanned_at],
        )
        .map(|_| ())
        .map_err(err)
}

#[derive(Serialize, Clone, Debug)]
pub struct StoredBreakdown {
    pub key: String,
    pub breakdown: serde_json::Value,
    pub scanned_at: i64,
}

pub fn read_project_storage(path: &Path) -> Result<Vec<StoredBreakdown>, String> {
    let conn = open(path).map_err(err)?;
    let mut q = conn
        .prepare("SELECT key, json, scanned_at FROM project_storage")
        .map_err(err)?;
    let rows = q
        .query_map([], |r| {
            let json: String = r.get(1)?;
            Ok(StoredBreakdown {
                key: r.get(0)?,
                breakdown: serde_json::from_str(&json).unwrap_or(serde_json::Value::Null),
                scanned_at: r.get(2)?,
            })
        })
        .map_err(err)?;
    rows.collect::<Result<_, _>>().map_err(err)
}

// ---------------------------------------------------------------- settings

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Alerts {
    /// Findings are shown in the app.
    pub enabled: bool,
    /// Warnings are written to the event log.
    pub log_warnings: bool,
}

impl Default for Alerts {
    fn default() -> Self {
        Self {
            enabled: true,
            log_warnings: true,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct AppPrefs {
    /// Application names left out of rankings and findings.
    pub excluded: Vec<String>,
    /// Extra process names that can never be stopped from this app.
    pub protected: Vec<String>,
    pub allow_force_stop: bool,
    /// Attribute shells and runtimes to the app that started them.
    pub group_helpers: bool,
    pub show_system: bool,
}

impl Default for AppPrefs {
    fn default() -> Self {
        Self {
            excluded: Vec::new(),
            protected: Vec::new(),
            allow_force_stop: true,
            group_helpers: true,
            show_system: false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct DevPrefs {
    /// Folders whose direct subfolders are listed as projects even when nothing runs.
    pub project_roots: Vec<String>,
    pub detect_node: bool,
    pub detect_python: bool,
    pub detect_java: bool,
    pub detect_databases: bool,
    pub detect_containers: bool,
    pub excluded_projects: Vec<String>,
    pub allow_server_control: bool,
}

impl Default for DevPrefs {
    fn default() -> Self {
        Self {
            project_roots: Vec::new(),
            detect_node: true,
            detect_python: true,
            detect_java: true,
            detect_databases: true,
            detect_containers: true,
            excluded_projects: Vec::new(),
            allow_server_control: true,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct StoragePrefs {
    pub ignored_names: Vec<String>,
    /// Measure running projects' folders automatically, one at a time, in the background.
    pub auto_project_storage: bool,
    /// Cached sizes older than this are marked stale and re-measured when opened.
    pub cache_days: f64,
}

impl Default for StoragePrefs {
    fn default() -> Self {
        Self {
            ignored_names: Vec::new(),
            auto_project_storage: true,
            cache_days: 7.0,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct PreviewPrefs {
    pub thumbnails: bool,
    pub thumbnail_minutes: f64,
    pub embedded: bool,
    pub allowed_hosts: Vec<String>,
    pub external_fallback: bool,
    pub max_live: u32,
}

impl Default for PreviewPrefs {
    fn default() -> Self {
        Self {
            thumbnails: true,
            thumbnail_minutes: 10.0,
            embedded: true,
            allowed_hosts: telemetry::actions::LOOPBACK_HOSTS
                .iter()
                .map(|s| s.to_string())
                .collect(),
            external_fallback: true,
            max_live: 1,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ForceConfirm {
    Dialog,
    TypeName,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct SafetyPrefs {
    pub graceful_timeout_seconds: f64,
    pub force_confirm: ForceConfirm,
    /// Project stop and restart also stop the project's other services, not only the one chosen.
    pub stop_whole_project: bool,
    pub audit: bool,
}

impl Default for SafetyPrefs {
    fn default() -> Self {
        Self {
            graceful_timeout_seconds: 8.0,
            force_confirm: ForceConfirm::Dialog,
            stop_whole_project: true,
            audit: true,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct General {
    /// The section shown when Command Center opens: the "home" corridor or the PC "overview".
    pub start_page: String,
}

impl Default for General {
    fn default() -> Self {
        Self {
            start_page: "home".into(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Appearance {
    pub theme: String,
    pub accent: String,
    pub motion: String,
    pub quality_3d: String,
}

impl Default for Appearance {
    fn default() -> Self {
        Self {
            theme: "dark".into(),
            accent: "signal".into(),
            motion: "system".into(),
            quality_3d: "high".into(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Performance {
    /// Sample five times less often while the window is hidden or minimised.
    pub slow_when_hidden: bool,
    pub fps_cap: u32,
    /// Command Center's own memory is flagged above this.
    pub budget_mb: f64,
}

impl Default for Performance {
    fn default() -> Self {
        Self {
            slow_when_hidden: true,
            fps_cap: 60,
            budget_mb: 400.0,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Settings {
    pub general: General,
    pub thresholds: Thresholds,
    pub retention_days: f64,
    pub interval_ms: u64,
    pub alerts: Alerts,
    pub apps: AppPrefs,
    pub dev: DevPrefs,
    pub storage: StoragePrefs,
    pub preview: PreviewPrefs,
    pub safety: SafetyPrefs,
    pub appearance: Appearance,
    pub performance: Performance,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            general: General::default(),
            thresholds: Thresholds::default(),
            retention_days: DEFAULT_RETENTION_DAYS,
            interval_ms: 1000,
            alerts: Alerts::default(),
            apps: AppPrefs::default(),
            dev: DevPrefs::default(),
            storage: StoragePrefs::default(),
            preview: PreviewPrefs::default(),
            safety: SafetyPrefs::default(),
            appearance: Appearance::default(),
            performance: Performance::default(),
        }
    }
}

fn clean_list(list: &mut Vec<String>, max: usize, max_len: usize) {
    for s in list.iter_mut() {
        *s = s.trim().to_string();
    }
    list.retain(|s| !s.is_empty() && s.len() <= max_len && !s.contains(['\0', '\r', '\n']));
    list.sort_by_key(|s| s.to_ascii_lowercase());
    list.dedup_by_key(|s| s.to_ascii_lowercase());
    list.truncate(max);
}

fn one_of(value: &mut String, allowed: &[&str], default: &str) {
    if !allowed.contains(&value.as_str()) {
        *value = default.to_string();
    }
}

impl Settings {
    /// Keeps every value in a sensible range. A retention of zero, for example, would erase all history.
    pub fn clamped(mut self) -> Self {
        let t = &mut self.thresholds;
        t.app_memory_gb = t.app_memory_gb.clamp(0.1, 1024.0);
        t.drive_free_pct = t.drive_free_pct.clamp(1.0, 50.0);
        t.cpu_pct = t.cpu_pct.clamp(10.0, 100.0);
        t.memory_pct = t.memory_pct.clamp(10.0, 100.0);
        t.sustain_seconds = t.sustain_seconds.clamp(3.0, 3600.0);
        t.app_cpu_pct = t.app_cpu_pct.clamp(1.0, 100.0);
        t.disk_busy_pct = t.disk_busy_pct.clamp(10.0, 100.0);
        t.project_storage_gb = t.project_storage_gb.clamp(0.1, 10_000.0);
        self.retention_days = self.retention_days.clamp(1.0, 90.0);
        self.interval_ms = self.interval_ms.clamp(500, 10_000);
        clean_list(&mut self.apps.excluded, 200, 260);
        clean_list(&mut self.apps.protected, 200, 260);
        clean_list(&mut self.dev.project_roots, 50, 1024);
        clean_list(&mut self.dev.excluded_projects, 200, 1024);
        clean_list(&mut self.storage.ignored_names, 100, 255);
        self.storage.cache_days = self.storage.cache_days.clamp(0.1, 365.0);
        self.preview.thumbnail_minutes = self.preview.thumbnail_minutes.clamp(1.0, 1440.0);
        self.preview.max_live = self.preview.max_live.clamp(1, 4);
        // Previews can only ever reach this computer, whatever is saved.
        self.preview.allowed_hosts.retain(|h| {
            telemetry::actions::LOOPBACK_HOSTS.contains(&h.to_ascii_lowercase().as_str())
        });
        clean_list(&mut self.preview.allowed_hosts, 3, 16);
        self.safety.graceful_timeout_seconds =
            self.safety.graceful_timeout_seconds.clamp(1.0, 60.0);
        let a = &mut self.appearance;
        one_of(&mut a.theme, &["dark", "contrast"], "dark");
        one_of(
            &mut a.accent,
            &["signal", "amber", "violet", "lime", "cyan"],
            "signal",
        );
        one_of(
            &mut a.motion,
            &["system", "full", "reduced", "off"],
            "system",
        );
        one_of(&mut a.quality_3d, &["high", "low", "off"], "high");
        one_of(&mut self.general.start_page, &["home", "overview"], "home");
        self.performance.fps_cap = if self.performance.fps_cap <= 30 {
            30
        } else {
            60
        };
        self.performance.budget_mb = self.performance.budget_mb.clamp(50.0, 4096.0);
        self
    }
}

pub fn load_settings(path: &Path) -> Settings {
    open(path)
        .ok()
        .and_then(|c| {
            c.query_row("SELECT value FROM settings WHERE key = 'app'", [], |r| {
                r.get::<_, String>(0)
            })
            .ok()
        })
        .and_then(|v| serde_json::from_str::<Settings>(&v).ok())
        .unwrap_or_default()
        .clamped()
}

pub fn save_settings(path: &Path, s: &Settings) -> Result<(), String> {
    let json = serde_json::to_string(s).map_err(|e| e.to_string())?;
    open(path)
        .map_err(err)?
        .execute("INSERT OR REPLACE INTO settings VALUES ('app', ?)", [json])
        .map(|_| ())
        .map_err(err)
}

/// Removes recorded metrics, events and cached measurements. Settings and the audit log stay.
pub fn clear(path: &Path) -> Result<(), String> {
    open(path)
        .map_err(err)?
        .execute_batch(
            "DELETE FROM raw; DELETE FROM minute; DELETE FROM app_minute; DELETE FROM events;
             DELETE FROM folder_cache; DELETE FROM project_storage; DELETE FROM projects_seen; VACUUM;",
        )
        .map_err(err)
}

#[derive(Serialize)]
pub struct DbInfo {
    pub path: String,
    pub bytes: u64,
}

pub fn info(path: &Path) -> DbInfo {
    let bytes = ["", "-wal", "-shm"]
        .iter()
        .filter_map(|s| std::fs::metadata(format!("{}{s}", path.display())).ok())
        .map(|m| m.len())
        .sum();
    DbInfo {
        path: path.display().to_string(),
        bytes,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU32, Ordering};
    use telemetry::rules::{Basis, Severity, Subject, SubjectKind};

    static NEXT: AtomicU32 = AtomicU32::new(0);

    struct TempDb(PathBuf);
    impl TempDb {
        fn new() -> Self {
            let n = NEXT.fetch_add(1, Ordering::SeqCst);
            Self(std::env::temp_dir().join(format!("cc-history-{}-{n}.db", std::process::id())))
        }
    }
    impl Drop for TempDb {
        fn drop(&mut self) {
            for s in ["", "-wal", "-shm"] {
                let _ = std::fs::remove_file(format!("{}{s}", self.0.display()));
            }
        }
    }

    fn point(t_secs: i64, cpu: f64) -> Point {
        Point {
            t: t_secs as f64 * 1000.0,
            cpu: Some(cpu),
            ram: Some(50.0),
            gpu: None,
            disk: Some(1.0),
            net: Some(2.0),
        }
    }

    const NOW: i64 = 1_800_000_000;

    fn chrome() -> Vec<AppReading> {
        vec![AppReading {
            key: r"path:c:\program files\google\chrome\application\chrome.exe".into(),
            name: "Google Chrome".into(),
            ram: 1000,
            cpu: Some(4.0),
        }]
    }

    fn write(db: &TempDb, base: i64, cpus: impl Iterator<Item = f64>, days: f64) {
        let mut w = Writer::open(&db.0).unwrap();
        for (i, c) in cpus.enumerate() {
            w.push(point(base + i as i64, c), chrome(), days).unwrap();
        }
    }

    #[test]
    fn nothing_is_written_until_a_full_batch() {
        let db = TempDb::new();
        write(&db, NOW, (0..FLUSH_EVERY - 1).map(|_| 1.0), 7.0);
        assert!(read_range(&db.0, NOW + 60, 120).unwrap().t.is_empty());
    }

    #[test]
    fn recent_ranges_use_raw_points_and_missing_values_stay_null() {
        let db = TempDb::new();
        write(&db, NOW, (0..FLUSH_EVERY).map(|i| i as f64), 7.0);
        let s = read_range(&db.0, NOW + 40, 600).unwrap();
        assert_eq!(s.resolution_seconds, 1);
        assert_eq!(s.t.len(), FLUSH_EVERY);
        assert_eq!(s.gpu[0], None, "a missing reading must not become zero");
    }

    #[test]
    fn minute_rollup_keeps_average_and_peak() {
        let db = TempDb::new();
        let base = NOW - NOW % 60;
        write(
            &db,
            base,
            (0..FLUSH_EVERY).map(|i| if i == 5 { 100.0 } else { 10.0 }),
            7.0,
        );
        let s = read_range(&db.0, base + 100, 7200).unwrap();
        assert_eq!(s.resolution_seconds, 60);
        assert_eq!(s.cpu_max[0], Some(100.0));
        assert!((s.cpu[0].unwrap() - 13.0).abs() < 1e-9);
    }

    #[test]
    fn retention_keeps_the_database_bounded() {
        let db = TempDb::new();
        write(&db, NOW - 10 * 86_400, (0..FLUSH_EVERY).map(|_| 1.0), 7.0);
        write(&db, NOW, (0..FLUSH_EVERY).map(|_| 1.0), 7.0);
        let s = read_range(&db.0, NOW + 40, 30 * 86_400).unwrap();
        assert!(
            s.t.iter().all(|t| *t >= NOW - 7 * 86_400),
            "old minutes pruned"
        );
        assert_eq!(s.t.len(), 1);
        let conn = open(&db.0).unwrap();
        let raw: i64 = conn
            .query_row("SELECT COUNT(*) FROM raw", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            raw, FLUSH_EVERY as i64,
            "only the last hour of raw points stays"
        );
    }

    #[test]
    fn settings_round_trip_and_default_when_absent() {
        let db = TempDb::new();
        assert_eq!(load_settings(&db.0).retention_days, DEFAULT_RETENTION_DAYS);
        let mut s = Settings {
            retention_days: 3.0,
            ..Default::default()
        };
        s.thresholds.cpu_pct = 75.0;
        s.apps.excluded = vec!["Steam".into()];
        save_settings(&db.0, &s).unwrap();
        let back = load_settings(&db.0);
        assert_eq!(
            back,
            s.clamped(),
            "loading returns the saved values, normalised"
        );
    }

    #[test]
    fn a_v1_settings_record_loads_with_defaults_for_everything_new() {
        let v1 = r#"{"thresholds":{"app_memory_gb":3.0,"drive_free_pct":15.0,"cpu_pct":80.0,"memory_pct":90.0,"sustain_seconds":60.0},"retention_days":14.0}"#;
        let s: Settings = serde_json::from_str(v1).unwrap();
        assert_eq!((s.retention_days, s.thresholds.cpu_pct), (14.0, 80.0));
        assert_eq!(s.interval_ms, 1000);
        assert!(s.apps.group_helpers && s.preview.embedded);
    }

    #[test]
    fn out_of_range_and_unsafe_settings_are_pulled_back() {
        let mut s = Settings {
            retention_days: 0.0,
            interval_ms: 1,
            ..Default::default()
        };
        s.thresholds.cpu_pct = 900.0;
        s.thresholds.sustain_seconds = -1.0;
        s.preview.allowed_hosts = vec![
            "localhost".into(),
            "evil.example".into(),
            "192.168.1.2".into(),
        ];
        s.preview.max_live = 50;
        s.appearance.theme = "neon".into();
        s.apps.protected = vec![
            "  a.exe ".into(),
            "A.EXE".into(),
            String::new(),
            "x\ny".into(),
        ];
        let s = s.clamped();
        assert_eq!(s.retention_days, 1.0);
        assert_eq!(s.interval_ms, 500);
        assert_eq!(
            (s.thresholds.cpu_pct, s.thresholds.sustain_seconds),
            (100.0, 3.0)
        );
        assert_eq!(s.preview.allowed_hosts, vec!["localhost"]);
        assert_eq!(s.preview.max_live, 4);
        assert_eq!(s.appearance.theme, "dark");
        assert_eq!(s.apps.protected, vec!["a.exe"]);
    }

    #[test]
    fn clear_removes_metrics_but_keeps_settings() {
        let db = TempDb::new();
        write(&db, NOW, (0..FLUSH_EVERY).map(|_| 1.0), 7.0);
        let s = Settings {
            retention_days: 2.0,
            ..Default::default()
        };
        save_settings(&db.0, &s).unwrap();
        clear(&db.0).unwrap();
        assert!(read_range(&db.0, NOW + 40, 600).unwrap().t.is_empty());
        assert_eq!(load_settings(&db.0).retention_days, 2.0);
    }

    #[test]
    fn app_usage_reports_memory_and_cpu() {
        let db = TempDb::new();
        write(&db, NOW, (0..FLUSH_EVERY).map(|_| 1.0), 7.0);
        let apps = read_apps(&db.0, NOW + 60, 3600).unwrap();
        assert_eq!(apps[0].name, "Google Chrome");
        assert_eq!((apps[0].peak, apps[0].cpu_peak), (1000.0, Some(4.0)));
        let series = read_app_series(&db.0, NOW + 60, 3600, &apps[0].key).unwrap();
        assert_eq!(series.ram, vec![Some(1000.0)]);
    }

    #[test]
    fn two_programs_with_the_same_name_keep_separate_history() {
        let db = TempDb::new();
        let mut w = Writer::open(&db.0).unwrap();
        let same = |key: &str, ram: u64| AppReading {
            key: key.into(),
            name: "node.exe".into(),
            ram,
            cpu: None,
        };
        for i in 0..FLUSH_EVERY {
            let apps = vec![same(r"path:c:\nvm\node.exe", 100), same(r"path:d:\tools\node.exe", 900)];
            w.push(point(NOW + i as i64, 1.0), apps, 7.0).unwrap();
        }
        let read = read_apps(&db.0, NOW + 60, 3600).unwrap();
        assert_eq!(read.len(), 2, "one name, two programs, two histories");
        assert_eq!((read[0].average, read[1].average), (900.0, 100.0));
    }

    #[test]
    fn a_migration_already_done_by_another_connection_is_not_repeated() {
        let db = TempDb::new();
        let first = open(&db.0).unwrap();
        // A second connection that read the old version before the first migrated would re-run V3 and fail on
        // the missing table; migrate re-checks the version under the write lock instead.
        assert!(migrate(&first).is_ok());
        assert!(open(&db.0).is_ok());
        assert_eq!(user_version(&first).unwrap(), SCHEMA_VERSION);
    }

    #[test]
    fn a_v1_database_upgrades_in_place_and_keeps_its_data() {
        let db = TempDb::new();
        {
            let conn = Connection::open(&db.0).unwrap();
            conn.execute_batch(V1).unwrap();
            conn.execute("INSERT INTO app_minute VALUES (60, 'chrome.exe', 5.0)", [])
                .unwrap();
            conn.execute(
                "INSERT INTO events VALUES (61, 'cpu-high', 'warning', 'CPU high')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO settings VALUES ('app', '{\"thresholds\":{\"app_memory_gb\":2.0,\"drive_free_pct\":15.0,\"cpu_pct\":70.0,\"memory_pct\":90.0,\"sustain_seconds\":60.0},\"retention_days\":9.0}')",
                [],
            )
            .unwrap();
        }
        let conn = open(&db.0).unwrap();
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        let (key, name, ram, cpu): (String, String, f64, Option<f64>) = conn
            .query_row("SELECT key, name, ram, cpu FROM app_minute", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .unwrap();
        // Kept, and marked as identified by name only.
        assert_eq!(
            (key.as_str(), name.as_str(), ram, cpu),
            ("legacy:chrome.exe", "chrome.exe", 5.0, None)
        );
        let events = read_events(&db.0, 100, 1000).unwrap();
        assert_eq!(
            (events[0].text.as_str(), events[0].subject.clone()),
            ("CPU high", None)
        );
        let s = load_settings(&db.0);
        assert_eq!((s.retention_days, s.thresholds.cpu_pct), (9.0, 70.0));
        drop(conn);
        // Opening again doesn't try to migrate twice.
        assert!(open(&db.0).is_ok());
    }

    #[test]
    fn start_page_defaults_for_old_records_and_rejects_unknown_values() {
        // A record saved before the General section existed loads with the default.
        let old: Settings = serde_json::from_str(r#"{"retention_days": 7}"#).unwrap();
        assert_eq!(old.general.start_page, "home");
        let mut s = Settings::default();
        s.general.start_page = "storage".into();
        assert_eq!(s.clamped().general.start_page, "home");
        let mut s = Settings::default();
        s.general.start_page = "overview".into();
        assert_eq!(s.clamped().general.start_page, "overview");
    }

    #[test]
    fn events_keep_subject_and_evidence() {
        let db = TempDb::new();
        let mut w = Writer::open(&db.0).unwrap();
        w.record_event(
            NOW,
            &Insight {
                id: "app-x".into(),
                severity: Severity::Warning,
                text: "X is not responding.".into(),
                basis: Basis::Measured,
                subject: Some(Subject {
                    kind: SubjectKind::App,
                    key: "path:x".into(),
                }),
                evidence: vec!["one".into(), "two".into()],
            },
        )
        .unwrap();
        let e = read_events(&db.0, NOW + 1, 60).unwrap();
        assert_eq!(e[0].subject.as_deref(), Some("app:path:x"));
        assert_eq!(e[0].evidence, vec!["one", "two"]);
    }

    #[test]
    fn folder_cache_replaces_a_subtree_and_leaves_siblings() {
        let db = TempDb::new();
        let rec = |p: &str, bytes| FolderRecord {
            path: p.into(),
            bytes,
            files: 1,
            folders: 1,
            newest: 5,
            depth: 0,
        };
        save_folders(&db.0, r"D:\a", &[rec(r"D:\a", 10), rec(r"D:\a\b", 4)], 100).unwrap();
        save_folders(&db.0, r"D:\ab", &[rec(r"D:\ab", 99)], 100).unwrap();
        save_folders(&db.0, r"D:\a", &[rec(r"D:\a", 20)], 200).unwrap();
        let hits =
            lookup_folders(&db.0, &[r"D:\A".into(), r"d:\a\b".into(), r"D:\ab".into()]).unwrap();
        assert_eq!(hits[r"d:\a"].bytes, 20);
        assert!(
            !hits.contains_key(r"d:\a\b"),
            "old subtree rows are replaced"
        );
        assert_eq!(
            hits[r"d:\ab"].bytes, 99,
            "a sibling with a shared prefix is untouched"
        );
    }

    #[test]
    fn audit_and_projects_seen_round_trip() {
        let db = TempDb::new();
        record_audit(
            &db.0,
            NOW,
            "force_stop",
            "node.exe (PID 7)",
            "Ended 1 process",
        )
        .unwrap();
        assert_eq!(read_audit(&db.0, 10).unwrap()[0].action, "force_stop");
        let mut w = Writer::open(&db.0).unwrap();
        w.record_projects(
            NOW,
            &[(
                "project:d:\\a".into(),
                r"D:\a".into(),
                "a".into(),
                vec!["Vite".into()],
            )],
        )
        .unwrap();
        w.record_projects(
            NOW + 5,
            &[(
                "project:d:\\a".into(),
                r"D:\a".into(),
                "a".into(),
                vec!["Vite".into()],
            )],
        )
        .unwrap();
        let seen = read_projects_seen(&db.0).unwrap();
        assert_eq!((seen.len(), seen[0].last_seen), (1, NOW + 5));
    }

    #[test]
    fn summary_counts_high_minutes() {
        let db = TempDb::new();
        let base = NOW - NOW % 60;
        write(&db, base, (0..FLUSH_EVERY).map(|_| 95.0), 7.0);
        let s = read_summary(&db.0, base + 100, 3600 * 2, 90.0, 90.0).unwrap();
        assert_eq!(
            (s.minutes, s.minutes_cpu_high, s.minutes_ram_high),
            (1, 1, 0)
        );
        assert_eq!(s.cpu_peak, Some(95.0));
    }
}
