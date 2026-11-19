//! Ties the collectors together. Each one fails alone: its metrics go unavailable and the rest continue.

use crate::gpu;
use crate::metric::Metric;
use crate::pdh::{Counter, Query};
use crate::process::{self, ProcessSample};
use crate::sockets::{self, SocketTable};
use crate::system::{self, Memory, Volume};
use crate::thermal::{self, Thermal};
use serde::Serialize;
use std::time::{Duration, Instant};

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
    last: Option<(Instant, u64)>,
    /// When the PDH baseline was last collected, to notice sleep or a stall before reporting rates.
    pdh_at: (Instant, u64),
    /// The last collection failed, so every reading would be stale.
    collect_error: Option<String>,
    /// Too long since the last collection: PDH rates would be an average over the gap.
    gap: bool,
    interval_secs: f64,
    cpus: usize,
    tick: u64,
    warnings: Vec<String>,
    checked: bool,
}

/// Monotonic time and uptime tick as one reading. Uptime counts time asleep, so a sleep that the
/// monotonic clock did not see still shows up.
fn stamp() -> (Instant, u64) {
    (Instant::now(), system::uptime_ms())
}

/// Seconds between two stamps, taking the longer of the two clocks.
fn elapsed_between(from: (Instant, u64), to: (Instant, u64)) -> f64 {
    let mono = to.0.saturating_duration_since(from.0).as_secs_f64();
    mono.max(Duration::from_millis(to.1.saturating_sub(from.1)).as_secs_f64())
}

/// Network Interface has no `_Total`, so the adapters are summed. These are pseudo or virtual adapters whose
/// traffic is also counted on the physical adapter, or never leaves the PC.
fn is_virtual_nic(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    [
        "loopback",
        "isatap",
        "teredo",
        "6to4",
        "hyper-v virtual",
        "kernel debug",
    ]
    .iter()
    .any(|v| n.contains(v))
}

fn net_total(rows: &[(String, f64)]) -> Option<f64> {
    if rows.is_empty() {
        return None;
    }
    let real: Vec<f64> = rows
        .iter()
        .filter(|(n, _)| !is_virtual_nic(n))
        .map(|(_, v)| *v)
        .collect();
    // Only virtual adapters present: better to show them than nothing.
    Some(if real.is_empty() {
        rows.iter().map(|(_, v)| *v).sum()
    } else {
        real.iter().sum()
    })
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
        let thermal_query = Query::open().and_then(|mut q| {
            let c = q.add(r"\Thermal Zone Information(*)\Temperature")?;
            Ok((q, c))
        });
        let thermal_query = thermal_query.map_err(|e| warnings.push(e)).ok();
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
            pdh_at: stamp(),
            collect_error: None,
            gap: false,
            interval_secs,
            cpus,
            tick: 0,
            warnings,
            checked: false,
        }
    }

    /// `rate` counters are averaged by PDH over the time since the last collection, so they are refused
    /// after a gap. Instantaneous ones (committed bytes, GPU memory) are still valid.
    fn read(
        &mut self,
        counter: Option<Counter>,
        what: &str,
        rate: bool,
    ) -> Result<Vec<(String, f64)>, String> {
        if let Some(e) = &self.collect_error {
            return Err(e.clone());
        }
        if rate && self.gap {
            return Err("sample gap (sleep or stall), rate discarded".into());
        }
        let q = self.query.as_mut().ok_or("PDH unavailable")?;
        let c = counter.ok_or_else(|| format!("{what} counter unavailable"))?;
        q.read(c)
    }

    fn total(&mut self, counter: Option<Counter>, what: &str, rate: bool) -> Metric<f64> {
        match self.read(counter, what, rate) {
            Ok(rows) if !rows.is_empty() => Metric::measured(total_of(&rows)),
            Ok(_) => Metric::unavailable("no data yet"),
            Err(e) => Metric::unavailable(e),
        }
    }

    pub fn set_interval(&mut self, secs: f64) {
        self.interval_secs = secs;
    }

    pub fn sample(&mut self) -> Frame {
        let now = stamp();
        let limit = self.interval_secs * STALE_FACTOR;
        let elapsed = self
            .last
            .map(|t| elapsed_between(t, now))
            .filter(|s| *s <= limit);
        self.gap = elapsed_between(self.pdh_at, now) > limit;
        self.last = Some(now);
        self.pdh_at = now;
        self.tick += 1;

        let started = Instant::now();
        self.collect_error = match self.query.as_mut().map(|q| q.collect()) {
            Some(Err(e)) => {
                self.warnings.push(e.clone());
                Some(e)
            }
            _ => None,
        };
        let (u, t) = (self.c.utility, self.c.time);
        let utility_rows = self.read(u, "CPU utility", true);
        let cpu = Cpu {
            utility_pct: match &utility_rows {
                Ok(r) => r
                    .iter()
                    .find(|(n, _)| n == "_Total")
                    .map(|(_, v)| Metric::measured(v.min(100.0)))
                    .unwrap_or_else(|| Metric::unavailable("no data yet")),
                Err(e) => Metric::unavailable(e.clone()),
            },
            time_pct: match self.read(t, "CPU time", true) {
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
        let engine_rows = self.read(e, "GPU engine", true);
        let load = engine_rows
            .as_ref()
            .ok()
            .map(|r| gpu::aggregate(r, &self.adapters))
            .filter(|l| l.instances > 0);
        let on_adapter = |rows: Result<Vec<(String, f64)>, String>, adapters: &[String]| match rows
        {
            Ok(r) => gpu::adapter_memory(&r, adapters)
                .map(Metric::measured)
                .unwrap_or_else(|| Metric::unavailable("no memory counter for the render adapter")),
            Err(e) => Metric::unavailable(e),
        };
        let dedicated_rows = self.read(ad, "GPU dedicated memory", false);
        let shared_rows = self.read(ash, "GPU shared memory", false);
        let dedicated = on_adapter(dedicated_rows, &self.adapters);
        let shared = on_adapter(shared_rows, &self.adapters);
        let gpu = Gpu {
            total_pct: match (&engine_rows, &load) {
                (_, Some(l)) => Metric::measured(l.total_pct),
                (Ok(_), None) => Metric::unavailable("no GPU engine data for the render adapter"),
                (Err(e), None) => Metric::unavailable(e.clone()),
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
        let disk_read_bps = self.total(dr, "disk read", true);
        let disk_write_bps = self.total(dw, "disk write", true);
        let di = self.c.disk_idle;
        let idle = self.total(di, "disk idle time", true);
        let disk_busy_pct = match idle.value {
            Some(v) => Metric::derived((100.0 - v).clamp(0.0, 100.0)),
            None => idle,
        };
        let mut net = |c, what| match self.read(c, what, true) {
            Ok(rows) => net_total(&rows)
                .map(Metric::measured)
                .unwrap_or_else(|| Metric::unavailable("no data yet")),
            Err(e) => Metric::unavailable(e),
        };
        let net_recv_bps = net(nr, "network receive");
        let net_sent_bps = net(ns, "network send");
        let commit_bytes = self.total(cm, "commit", false);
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
                p.gpu_pct = Metric::unavailable("GPU engine data unavailable");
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
                match q.collect().and_then(|_| q.read(*c)) {
                    Ok(r) => therm = Some(thermal::interpret(&r)),
                    Err(e) => self.warnings.push(format!("thermal zones: {e}")),
                }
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
    fn virtual_adapters_are_left_out_of_the_network_total() {
        let rows = [
            ("intel[r] wi-fi 6 ax201 160mhz".to_string(), 100.0),
            ("hyper-v virtual ethernet adapter #2".to_string(), 90.0),
            ("isatap.{abc}".to_string(), 5.0),
        ];
        assert_eq!(net_total(&rows), Some(100.0));
        assert_eq!(
            net_total(&rows[1..]),
            Some(95.0),
            "only virtual: still shown"
        );
        assert_eq!(net_total(&[]), None);
    }

    #[test]
    fn a_sleep_the_monotonic_clock_missed_still_counts_as_a_gap() {
        let t = Instant::now();
        // Monotonic saw 1 s; uptime saw 1 hour (slept).
        let slept = elapsed_between((t, 0), (t + Duration::from_secs(1), 3_600_000));
        assert!((slept - 3600.0).abs() < 0.01);
        let normal = elapsed_between((t, 5_000), (t + Duration::from_secs(2), 5_100));
        assert!((normal - 2.0).abs() < 0.01);
    }

    #[test]
    fn prefers_total_instance_and_falls_back_to_sum() {
        assert_eq!(
            total_of(&[("_Total".into(), 5.0), ("0 C:".into(), 2.0)]),
            5.0
        );
        assert_eq!(total_of(&[("wifi".into(), 2.0), ("eth".into(), 3.0)]), 5.0);
    }
}
