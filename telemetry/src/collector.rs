//! Ties the collectors together. Each one fails alone: its metrics go unavailable and the rest continue.

use crate::gpu;
use crate::metric::Metric;
use crate::pdh::{Counter, Query};
use crate::process::{self, ProcessSample};
use crate::sockets::{self, SocketTable};
use crate::system::{self, Memory, Volume};
use crate::thermal::{self, Thermal};
use serde::Serialize;
use std::time::Instant;

const SOCKET_EVERY: u64 = 3;
const SLOW_EVERY: u64 = 30;
/// A gap this many times the interval means sleep or a stall, so rates would be meaningless.
const STALE_FACTOR: f64 = 3.0;

#[derive(Serialize, Clone, Debug)]
pub struct Cpu {
    pub utility_pct: Metric<f64>,
    pub time_pct: Metric<f64>,
    pub per_core_utility: Vec<(String, f64)>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Gpu {
    pub total_pct: Metric<f64>,
    pub busiest_engine: Option<String>,
    pub dedicated_bytes: Metric<f64>,
    pub shared_bytes: Metric<f64>,
    pub render_adapters: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Timings {
    pub pdh_ms: f64,
    pub process_ms: f64,
    pub sockets_ms: Option<f64>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Frame {
    pub cpu: Cpu,
    pub memory: Metric<Memory>,
    pub commit_bytes: Metric<f64>,
    pub gpu: Gpu,
    pub disk_read_bps: Metric<f64>,
    pub disk_write_bps: Metric<f64>,
    /// Share of time the disks were busy (100 minus idle time), across all physical disks.
    pub disk_busy_pct: Metric<f64>,
    pub net_recv_bps: Metric<f64>,
    pub net_sent_bps: Metric<f64>,
    pub processes: Vec<ProcessSample>,
    pub process_error: Option<String>,
    pub sockets: Option<SocketTable>,
    pub socket_error: Option<String>,
    pub volumes: Option<Vec<Volume>>,
    pub thermal: Option<Thermal>,
    pub warnings: Vec<String>,
    pub timings: Timings,
}

struct Counters {
    utility: Option<Counter>,
    time: Option<Counter>,
    engine: Option<Counter>,
    adapter_dedicated: Option<Counter>,
    adapter_shared: Option<Counter>,
    disk_read: Option<Counter>,
    disk_write: Option<Counter>,
    disk_idle: Option<Counter>,
    net_recv: Option<Counter>,
    net_sent: Option<Counter>,
    commit: Option<Counter>,
}

pub struct Collector {
    query: Option<Query>,
    thermal_query: Option<(Query, Counter)>,
    c: Counters,
    process_reader: process::Reader,
    tracker: process::Tracker,
    socket_reader: sockets::Reader,
    adapters: Vec<String>,
    last: Option<Instant>,
    interval_secs: f64,
    cpus: usize,
    tick: u64,
    warnings: Vec<String>,
    checked: bool,
}

/// Picks the `_Total` instance, or sums every instance for counter sets that have none.
fn total_of(rows: &[(String, f64)]) -> f64 {
    rows.iter()
        .find(|(n, _)| n == "_Total")
        .map(|(_, v)| *v)
        .unwrap_or_else(|| rows.iter().map(|(_, v)| *v).sum())
}

impl Collector {
    pub fn new(interval_secs: f64) -> Self {
        let mut warnings = Vec::new();
        let mut query = Query::open().map_err(|e| warnings.push(e)).ok();
        let mut add = |path: &str| match query.as_mut().map(|q| q.add(path)) {
            Some(Ok(c)) => Some(c),
            Some(Err(e)) => {
                warnings.push(e);
                None
            }
            None => None,
        };
        let c = Counters {
            utility: add(r"\Processor Information(*)\% Processor Utility"),
            time: add(r"\Processor Information(*)\% Processor Time"),
            engine: add(r"\GPU Engine(*)\Utilization Percentage"),
            adapter_dedicated: add(r"\GPU Adapter Memory(*)\Dedicated Usage"),
            adapter_shared: add(r"\GPU Adapter Memory(*)\Shared Usage"),
            disk_read: add(r"\PhysicalDisk(_Total)\Disk Read Bytes/sec"),
            disk_write: add(r"\PhysicalDisk(_Total)\Disk Write Bytes/sec"),
            disk_idle: add(r"\PhysicalDisk(_Total)\% Idle Time"),
            net_recv: add(r"\Network Interface(*)\Bytes Received/sec"),
            net_sent: add(r"\Network Interface(*)\Bytes Sent/sec"),
            commit: add(r"\Memory\Committed Bytes"),
        };
        if let Some(q) = query.as_mut() {
            // Rate counters report from the second collection onwards.
            if let Err(e) = q.collect() {
                warnings.push(e);
            }
        }
        let thermal_query = Query::open().ok().and_then(|mut q| {
            let c = q.add(r"\Thermal Zone Information(*)\Temperature").ok()?;
            Some((q, c))
        });
        let adapters = gpu::render_adapters().unwrap_or_else(|e| {
            warnings.push(format!("GPU adapters unknown, reporting all: {e}"));
            Vec::new()
        });
        let cpus = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1);
        Self {
            query,
            thermal_query,
            c,
            process_reader: Default::default(),
            tracker: Default::default(),
            socket_reader: Default::default(),
            adapters,
            last: None,
            interval_secs,
            cpus,
            tick: 0,
            warnings,
            checked: false,
        }
    }

    fn read(&mut self, counter: Option<Counter>, what: &str) -> Result<Vec<(String, f64)>, String> {
        let q = self.query.as_mut().ok_or("PDH unavailable")?;
        let c = counter.ok_or_else(|| format!("{what} counter unavailable"))?;
        q.read(c)
    }

    fn total(&mut self, counter: Option<Counter>, what: &str) -> Metric<f64> {
        match self.read(counter, what) {
            Ok(rows) if !rows.is_empty() => Metric::measured(total_of(&rows)),
            Ok(_) => Metric::unavailable("no data yet"),
            Err(e) => Metric::unavailable(e),
        }
    }

    pub fn set_interval(&mut self, secs: f64) {
        self.interval_secs = secs;
    }

    pub fn sample(&mut self) -> Frame {
        let now = Instant::now();
        let elapsed = self
            .last
            .map(|t| now.duration_since(t).as_secs_f64())
            .filter(|s| *s <= self.interval_secs * STALE_FACTOR);
        self.last = Some(now);
        self.tick += 1;

        let started = Instant::now();
        if let Some(Err(e)) = self.query.as_mut().map(|q| q.collect()) {
            self.warnings.push(e);
        }
        let (u, t) = (self.c.utility, self.c.time);
        let utility_rows = self.read(u, "CPU utility");
        let cpu = Cpu {
            utility_pct: match &utility_rows {
                Ok(r) if !r.is_empty() => Metric::measured(
                    r.iter()
                        .find(|(n, _)| n == "_Total")
                        .map(|(_, v)| v.min(100.0))
                        .unwrap_or(0.0),
                ),
                Ok(_) => Metric::unavailable("no data yet"),
                Err(e) => Metric::unavailable(e.clone()),
            },
            time_pct: match self.read(t, "CPU time") {
                Ok(r) => r
                    .iter()
                    .find(|(n, _)| n == "_Total")
                    .map(|(_, v)| Metric::measured(*v))
                    .unwrap_or_else(|| Metric::unavailable("no data yet")),
                Err(e) => Metric::unavailable(e),
            },
            per_core_utility: utility_rows
                .unwrap_or_default()
                .into_iter()
                .filter(|(n, _)| !n.contains("_Total"))
                .collect(),
        };

        let (e, ad, ash) = (
            self.c.engine,
            self.c.adapter_dedicated,
            self.c.adapter_shared,
        );
        let engine_rows = self.read(e, "GPU engine");
        let load = engine_rows
            .as_ref()
            .ok()
            .map(|r| gpu::aggregate(r, &self.adapters));
        let on_adapter = |rows: Result<Vec<(String, f64)>, String>, adapters: &[String]| match rows
        {
            Ok(r) => Metric::measured(
                r.iter()
                    .filter(|(n, _)| adapters.is_empty() || adapters.iter().any(|a| n.contains(a)))
                    .map(|(_, v)| *v)
                    .sum(),
            ),
            Err(e) => Metric::unavailable(e),
        };
        let dedicated_rows = self.read(ad, "GPU dedicated memory");
        let shared_rows = self.read(ash, "GPU shared memory");
        let dedicated = on_adapter(dedicated_rows, &self.adapters);
        let shared = on_adapter(shared_rows, &self.adapters);
        let gpu = Gpu {
            total_pct: match &engine_rows {
                Ok(_) => Metric::measured(load.as_ref().map(|l| l.total_pct).unwrap_or(0.0)),
                Err(e) => Metric::unavailable(e.clone()),
            },
            busiest_engine: load
                .as_ref()
                .map(|l| l.busiest_engine.clone())
                .filter(|s| !s.is_empty()),
            dedicated_bytes: dedicated,
            shared_bytes: shared,
            render_adapters: self.adapters.clone(),
        };

        let (dr, dw, nr, ns, cm) = (
            self.c.disk_read,
            self.c.disk_write,
            self.c.net_recv,
            self.c.net_sent,
            self.c.commit,
        );
        let disk_read_bps = self.total(dr, "disk read");
        let disk_write_bps = self.total(dw, "disk write");
        let di = self.c.disk_idle;
        let idle = self.total(di, "disk idle time");
        let disk_busy_pct = match idle.value {
            Some(v) => Metric::derived((100.0 - v).clamp(0.0, 100.0)),
            None => idle,
        };
        let net_recv_bps = self.total(nr, "network receive");
        let net_sent_bps = self.total(ns, "network send");
        let commit_bytes = self.total(cm, "commit");
        let pdh_ms = started.elapsed().as_secs_f64() * 1000.0;

        let started = Instant::now();
        let (mut processes, process_error) = match self.process_reader.snapshot() {
            Ok(rows) => {
                if !self.checked {
                    self.checked = true;
                    if let Err(e) = system::self_check(&rows) {
                        self.warnings
                            .push(format!("process data self-check failed: {e}"));
                    }
                }
                (self.tracker.update(&rows, elapsed, self.cpus), None)
            }
            Err(e) => (Vec::new(), Some(e)),
        };
        if let Some(l) = &load {
            for p in &mut processes {
                p.gpu_pct = Metric::measured(l.per_process.get(&p.pid).copied().unwrap_or(0.0));
            }
        } else {
            for p in &mut processes {
                p.gpu_pct = Metric::unavailable("GPU counters unavailable");
            }
        }
        let process_ms = started.elapsed().as_secs_f64() * 1000.0;

        let (mut socks, mut socket_error, mut sockets_ms) = (None, None, None);
        if self.tick % SOCKET_EVERY == 1 {
            let started = Instant::now();
            match self.socket_reader.read() {
                Ok(t) => socks = Some(t),
                Err(e) => socket_error = Some(e),
            }
            sockets_ms = Some(started.elapsed().as_secs_f64() * 1000.0);
        }

        let (mut vols, mut therm) = (None, None);
        if self.tick % SLOW_EVERY == 1 {
            vols = Some(system::volumes());
            if let Some((q, c)) = self.thermal_query.as_mut() {
                let _ = q.collect();
                therm = q.read(*c).ok().map(|r| thermal::interpret(&r));
            }
        }

        Frame {
            cpu,
            memory: system::memory()
                .map(Metric::measured)
                .unwrap_or_else(Metric::unavailable),
            commit_bytes,
            gpu,
            disk_read_bps,
            disk_write_bps,
            disk_busy_pct,
            net_recv_bps,
            net_sent_bps,
            processes,
            process_error,
            sockets: socks,
            socket_error,
            volumes: vols,
            thermal: therm,
            warnings: std::mem::take(&mut self.warnings),
            timings: Timings {
                pdh_ms,
                process_ms,
                sockets_ms,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_total_instance_and_falls_back_to_sum() {
        assert_eq!(
            total_of(&[("_Total".into(), 5.0), ("0 C:".into(), 2.0)]),
            5.0
        );
        assert_eq!(total_of(&[("wifi".into(), 2.0), ("eth".into(), 3.0)]), 5.0);
    }
}
