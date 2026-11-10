//! Bounded metric history in SQLite. Writes are batched to limit SSD wear. Command lines are never stored.

use crate::stream::Point;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::path::Path;
use telemetry::rules::{Insight, Thresholds};

const SCHEMA_VERSION: i64 = 1;
const RAW_RETENTION_SECS: i64 = 3600;
const EVENT_RETENTION_SECS: i64 = 30 * 86_400;
pub const FLUSH_EVERY: usize = 30;
pub const DEFAULT_RETENTION_DAYS: f64 = 7.0;

fn open(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.busy_timeout(std::time::Duration::from_secs(3))?;
    let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if version < SCHEMA_VERSION {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS raw (t INTEGER PRIMARY KEY, cpu REAL, ram REAL, gpu REAL, disk REAL, net REAL);
             CREATE TABLE IF NOT EXISTS minute (
               t INTEGER PRIMARY KEY, n INTEGER NOT NULL,
               cpu_sum REAL, cpu_max REAL, ram_sum REAL, ram_max REAL, gpu_sum REAL, gpu_max REAL,
               disk_sum REAL, disk_max REAL, net_sum REAL, net_max REAL);
             CREATE TABLE IF NOT EXISTS app_minute (t INTEGER NOT NULL, name TEXT NOT NULL, ram REAL, PRIMARY KEY (t, name));
             CREATE TABLE IF NOT EXISTS events (t INTEGER NOT NULL, id TEXT NOT NULL, severity TEXT NOT NULL, text TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS events_t ON events (t);
             CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             PRAGMA user_version = 1;
             COMMIT;",
        )?;
    }
    Ok(conn)
}

/// Written from the collector thread only.
pub struct Writer {
    conn: Connection,
    buffer: Vec<Point>,
    apps: Vec<(String, u64)>,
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
        apps: &[(String, u64, usize)],
        retention_days: f64,
    ) -> Result<(), String> {
        self.buffer.push(point);
        if self.buffer.len() < FLUSH_EVERY {
            return Ok(());
        }
        self.apps = apps
            .iter()
            .take(8)
            .map(|(n, r, _)| (n.clone(), *r))
            .collect();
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
            let mut app = tx.prepare_cached("INSERT OR REPLACE INTO app_minute VALUES (?,?,?)")?;
            for (name, ram) in &self.apps {
                app.execute(params![now - now % 60, name, *ram as f64])?;
            }
            let oldest = now - (retention_days * 86_400.0) as i64;
            tx.execute("DELETE FROM raw WHERE t < ?", [now - RAW_RETENTION_SECS])?;
            tx.execute("DELETE FROM minute WHERE t < ?", [oldest])?;
            tx.execute("DELETE FROM app_minute WHERE t < ?", [oldest])?;
            tx.execute(
                "DELETE FROM events WHERE t < ?",
                [now - EVENT_RETENTION_SECS],
            )?;
        }
        tx.commit()
    }

    /// Records an insight the moment it first appears.
    pub fn record_event(&mut self, t: i64, insight: &Insight) -> Result<(), String> {
        let severity = format!("{:?}", insight.severity).to_lowercase();
        self.conn
            .execute(
                "INSERT INTO events VALUES (?,?,?,?)",
                params![t, insight.id, severity, insight.text],
            )
            .map(|_| ())
            .map_err(|e| format!("could not save event: {e}"))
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

fn err(e: rusqlite::Error) -> String {
    e.to_string()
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
    pub name: String,
    pub average: f64,
    pub peak: f64,
}

pub fn read_apps(path: &Path, now: i64, seconds: i64) -> Result<Vec<AppUse>, String> {
    let conn = open(path).map_err(err)?;
    let mut q = conn
        .prepare("SELECT name, AVG(ram), MAX(ram) FROM app_minute WHERE t >= ? GROUP BY name ORDER BY AVG(ram) DESC LIMIT 12")
        .map_err(err)?;
    let rows = q
        .query_map([now - seconds], |r| {
            Ok(AppUse {
                name: r.get(0)?,
                average: r.get(1)?,
                peak: r.get(2)?,
            })
        })
        .map_err(err)?;
    rows.collect::<Result<_, _>>().map_err(err)
}

#[derive(Serialize)]
pub struct Event {
    pub t: i64,
    pub severity: String,
    pub text: String,
}

pub fn read_events(path: &Path, now: i64, seconds: i64) -> Result<Vec<Event>, String> {
    let conn = open(path).map_err(err)?;
    let mut q = conn
        .prepare("SELECT t, severity, text FROM events WHERE t >= ? ORDER BY t DESC LIMIT 200")
        .map_err(err)?;
    let rows = q
        .query_map([now - seconds], |r| {
            Ok(Event {
                t: r.get(0)?,
                severity: r.get(1)?,
                text: r.get(2)?,
            })
        })
        .map_err(err)?;
    rows.collect::<Result<_, _>>().map_err(err)
}

#[derive(Serialize, serde::Deserialize, Clone)]
pub struct Settings {
    pub thresholds: Thresholds,
    pub retention_days: f64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            thresholds: Thresholds::default(),
            retention_days: DEFAULT_RETENTION_DAYS,
        }
    }
}

impl Settings {
    /// Keeps saved values in a sensible range. A retention of zero, for example, would erase all history.
    pub fn clamped(mut self) -> Self {
        let t = &mut self.thresholds;
        t.app_memory_gb = t.app_memory_gb.clamp(0.1, 1024.0);
        t.drive_free_pct = t.drive_free_pct.clamp(1.0, 50.0);
        t.cpu_pct = t.cpu_pct.clamp(10.0, 100.0);
        t.memory_pct = t.memory_pct.clamp(10.0, 100.0);
        t.sustain_seconds = t.sustain_seconds.clamp(3.0, 3600.0);
        self.retention_days = self.retention_days.clamp(1.0, 90.0);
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
        .and_then(|v| serde_json::from_str(&v).ok())
        .unwrap_or_default()
}

pub fn save_settings(path: &Path, s: &Settings) -> Result<(), String> {
    let json = serde_json::to_string(s).map_err(|e| e.to_string())?;
    open(path)
        .map_err(err)?
        .execute("INSERT OR REPLACE INTO settings VALUES ('app', ?)", [json])
        .map(|_| ())
        .map_err(err)
}

/// Removes recorded metrics and events only. Settings stay.
pub fn clear(path: &Path) -> Result<(), String> {
    open(path)
        .map_err(err)?
        .execute_batch("DELETE FROM raw; DELETE FROM minute; DELETE FROM app_minute; DELETE FROM events; VACUUM;")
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

    fn write(db: &TempDb, base: i64, cpus: impl Iterator<Item = f64>, days: f64) {
        let mut w = Writer::open(&db.0).unwrap();
        for (i, c) in cpus.enumerate() {
            w.push(
                point(base + i as i64, c),
                &[("chrome.exe".into(), 1000, 3)],
                days,
            )
            .unwrap();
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
        let s = Settings {
            retention_days: 3.0,
            thresholds: Thresholds {
                cpu_pct: 75.0,
                ..Default::default()
            },
        };
        save_settings(&db.0, &s).unwrap();
        let back = load_settings(&db.0);
        assert_eq!((back.retention_days, back.thresholds.cpu_pct), (3.0, 75.0));
    }

    #[test]
    fn out_of_range_settings_are_pulled_back() {
        let s = Settings {
            retention_days: 0.0,
            thresholds: Thresholds {
                cpu_pct: 900.0,
                sustain_seconds: -1.0,
                ..Default::default()
            },
        }
        .clamped();
        assert_eq!(s.retention_days, 1.0);
        assert_eq!(
            (s.thresholds.cpu_pct, s.thresholds.sustain_seconds),
            (100.0, 3.0)
        );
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
    fn app_usage_reports_average_and_peak() {
        let db = TempDb::new();
        write(&db, NOW, (0..FLUSH_EVERY).map(|_| 1.0), 7.0);
        let apps = read_apps(&db.0, NOW + 60, 3600).unwrap();
        assert_eq!(apps[0].name, "chrome.exe");
        assert_eq!(apps[0].peak, 1000.0);
    }
}
