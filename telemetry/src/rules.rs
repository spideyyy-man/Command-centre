//! Turns readings into plain statements of fact. It reports what is happening and never advises what to close.
//! Every finding names what it is about (`subject`) and lists the measurements behind it (`evidence`).

use crate::devenv::{DevSnapshot, Kind};
use crate::system::{Memory, Volume};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
const MIB: f64 = 1024.0 * 1024.0;
const WATCHED_PORTS: [u16; 8] = [3000, 3001, 4200, 5000, 5173, 5174, 8000, 8080];
/// A window must be reported hung on this many consecutive checks before it is called unresponsive.
const HUNG_CHECKS: u32 = 2;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Thresholds {
    pub app_memory_gb: f64,
    pub drive_free_pct: f64,
    pub cpu_pct: f64,
    pub memory_pct: f64,
    pub sustain_seconds: f64,
    /// One application's sustained share of total CPU.
    pub app_cpu_pct: f64,
    pub disk_busy_pct: f64,
    pub project_storage_gb: f64,
}

impl Default for Thresholds {
    fn default() -> Self {
        Self {
            app_memory_gb: 2.0,
            drive_free_pct: 15.0,
            cpu_pct: 90.0,
            memory_pct: 90.0,
            sustain_seconds: 60.0,
            app_cpu_pct: 25.0,
            disk_busy_pct: 90.0,
            project_storage_gb: 5.0,
        }
    }
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    Info,
    Warning,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Basis {
    Measured,
    Derived,
    Estimate,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum SubjectKind {
    App,
    Project,
    Drive,
    System,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Subject {
    pub kind: SubjectKind,
    pub key: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Insight {
    pub id: String,
    pub severity: Severity,
    pub text: String,
    pub basis: Basis,
    pub subject: Option<Subject>,
    pub evidence: Vec<String>,
}

/// One application as the rules need it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AppFact {
    pub key: String,
    pub name: String,
    pub ram: u64,
    pub processes: usize,
    pub cpu: Option<f64>,
    pub cpu_sustained: Option<f64>,
    pub io_bps: f64,
    pub hung_windows: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProjectFact {
    pub key: String,
    pub name: String,
    pub storage_bytes: Option<u64>,
    /// Services whose launching process has exited.
    pub orphans: Vec<(String, u64)>,
}

pub struct Input<'a> {
    pub memory: Option<&'a Memory>,
    pub cpu_pct: Option<f64>,
    pub disk_busy_pct: Option<f64>,
    pub volumes: &'a [Volume],
    pub apps: &'a [AppFact],
    pub projects: &'a [ProjectFact],
    pub dev: Option<&'a DevSnapshot>,
    pub elapsed_seconds: f64,
}

/// How long a limit has been exceeded and over how many checks. A single check never raises a finding.
#[derive(Default)]
struct Run {
    secs: f64,
    checks: u32,
}

impl Run {
    fn update(&mut self, over: bool, elapsed: f64, sustain: f64) -> bool {
        if !over {
            *self = Run::default();
            return false;
        }
        self.secs += elapsed;
        self.checks += 1;
        self.checks >= 2 && self.secs >= sustain
    }
}

/// Remembers how long a limit has been exceeded, so a brief spike doesn't raise an alert.
#[derive(Default)]
pub struct Engine {
    cpu_over: Run,
    memory_over: Run,
    disk_over: Run,
    app_cpu_over: HashMap<String, Run>,
    hung: HashMap<String, u32>,
}

fn plural(n: usize, word: &str) -> String {
    let suffix = match (n, word.ends_with('s')) {
        (1, _) => "",
        (_, true) => "es",
        (_, false) => "s",
    };
    format!("{n} {word}{suffix}")
}

fn app(key: &str) -> Option<Subject> {
    Some(Subject {
        kind: SubjectKind::App,
        key: key.to_string(),
    })
}

fn top(apps: &[AppFact], by: impl Fn(&AppFact) -> f64, n: usize) -> Vec<&AppFact> {
    let mut v: Vec<&AppFact> = apps.iter().filter(|a| by(a) > 0.0).collect();
    v.sort_by(|a, b| by(b).total_cmp(&by(a)));
    v.truncate(n);
    v
}

impl Engine {
    pub fn evaluate(&mut self, i: &Input, t: &Thresholds) -> Vec<Insight> {
        let mut out = Vec::new();
        let mut push = |id: String, severity, text: String, basis, subject, evidence| {
            out.push(Insight {
                id,
                severity,
                text,
                basis,
                subject,
                evidence,
            })
        };
        let sustain = t.sustain_seconds;
        let track = |run: &mut Run, value: Option<f64>, limit: f64, elapsed: f64| {
            run.update(value.is_some_and(|v| v >= limit), elapsed, sustain)
        };

        if track(&mut self.cpu_over, i.cpu_pct, t.cpu_pct, i.elapsed_seconds) {
            let mut evidence = vec![format!(
                "CPU utility {:.0}% at the latest check (limit {:.0}%); every check in the window was at or above the limit",
                i.cpu_pct.unwrap_or(0.0),
                t.cpu_pct
            )];
            evidence.extend(
                top(i.apps, |a| a.cpu.unwrap_or(0.0), 3)
                    .iter()
                    .map(|a| format!("{}: {:.0}% of total CPU now", a.name, a.cpu.unwrap_or(0.0))),
            );
            push(
                "cpu-high".into(),
                Severity::Warning,
                format!(
                    "CPU has been above {:.0}% for at least {sustain:.0} seconds.",
                    t.cpu_pct
                ),
                Basis::Measured,
                Some(Subject {
                    kind: SubjectKind::System,
                    key: "cpu".into(),
                }),
                evidence,
            );
        }

        let memory_pct = i.memory.map(|m| m.used as f64 / m.total as f64 * 100.0);
        if track(
            &mut self.memory_over,
            memory_pct,
            t.memory_pct,
            i.elapsed_seconds,
        ) {
            let mut evidence: Vec<String> = i
                .memory
                .map(|m| {
                    vec![format!(
                        "{:.0}% in use at the latest check (limit {:.0}%): {:.1} GB available of {:.1} GB",
                        memory_pct.unwrap_or(0.0),
                        t.memory_pct,
                        m.available as f64 / GIB,
                        m.total as f64 / GIB
                    )]
                })
                .unwrap_or_default();
            evidence.extend(
                top(i.apps, |a| a.ram as f64, 3)
                    .iter()
                    .map(|a| format!("{}: {:.1} GB private memory", a.name, a.ram as f64 / GIB)),
            );
            push(
                "memory-high".into(),
                Severity::Warning,
                format!(
                    "Memory has been above {:.0}% for at least {sustain:.0} seconds.",
                    t.memory_pct
                ),
                Basis::Measured,
                Some(Subject {
                    kind: SubjectKind::System,
                    key: "memory".into(),
                }),
                evidence,
            );
        }

        if track(
            &mut self.disk_over,
            i.disk_busy_pct,
            t.disk_busy_pct,
            i.elapsed_seconds,
        ) {
            let mut evidence = vec![format!(
                "Disk busy {:.0}% of the time at the latest check (limit {:.0}%)",
                i.disk_busy_pct.unwrap_or(0.0),
                t.disk_busy_pct
            )];
            evidence.extend(
                top(i.apps, |a| a.io_bps, 3)
                    .iter()
                    .map(|a| format!("{}: {:.1} MB/s file and device I/O", a.name, a.io_bps / MIB)),
            );
            push(
                "disk-busy".into(),
                Severity::Warning,
                format!(
                    "The disk has been busy at least {:.0}% of the time for {sustain:.0} seconds.",
                    t.disk_busy_pct
                ),
                Basis::Derived,
                Some(Subject {
                    kind: SubjectKind::System,
                    key: "disk".into(),
                }),
                evidence,
            );
        }

        for v in i.volumes {
            let free = v.free as f64 / v.total as f64 * 100.0;
            if free < t.drive_free_pct {
                let drive = v.root.trim_end_matches('\\').to_string();
                push(
                    format!("drive-{}", v.root),
                    Severity::Warning,
                    format!(
                        "Drive {drive} has only {free:.0}% free ({:.0} GB).",
                        v.free as f64 / GIB
                    ),
                    Basis::Measured,
                    Some(Subject {
                        kind: SubjectKind::Drive,
                        key: v.root.clone(),
                    }),
                    vec![format!(
                        "{:.0} GB used of {:.0} GB; limit {:.0}% free",
                        (v.total - v.free) as f64 / GIB,
                        v.total as f64 / GIB,
                        t.drive_free_pct
                    )],
                );
            }
        }

        let live: Vec<&str> = i.apps.iter().map(|a| a.key.as_str()).collect();
        self.app_cpu_over.retain(|k, _| live.contains(&k.as_str()));
        self.hung.retain(|k, _| live.contains(&k.as_str()));
        for a in i.apps {
            if a.ram as f64 >= t.app_memory_gb * GIB {
                push(
                    format!("app-{}", a.key),
                    Severity::Info,
                    format!(
                        "{} is using {:.1} GB of memory across {}.",
                        a.name,
                        a.ram as f64 / GIB,
                        plural(a.processes, "process")
                    ),
                    Basis::Derived,
                    app(&a.key),
                    vec![
                        "Sum of private memory of its processes; shared memory isn't included"
                            .into(),
                        format!("Limit {:.1} GB", t.app_memory_gb),
                    ],
                );
            }
            let over = self.app_cpu_over.entry(a.key.clone()).or_default();
            if over.update(
                a.cpu_sustained.is_some_and(|c| c >= t.app_cpu_pct),
                i.elapsed_seconds,
                sustain,
            ) {
                push(
                    format!("app-cpu-{}", a.key),
                    Severity::Warning,
                    format!(
                        "{} has used at least {:.0}% of total CPU for over {sustain:.0} seconds.",
                        a.name, t.app_cpu_pct
                    ),
                    Basis::Derived,
                    app(&a.key),
                    vec![format!(
                        "Average over the last minute: {:.0}% (limit {:.0}%) across {}",
                        a.cpu_sustained.unwrap_or(0.0),
                        t.app_cpu_pct,
                        plural(a.processes, "process")
                    )],
                );
            }
            let checks = self.hung.entry(a.key.clone()).or_default();
            if a.hung_windows.is_empty() {
                *checks = 0;
            } else {
                *checks += 1;
            }
            if *checks >= HUNG_CHECKS {
                push(
                    format!("hung-{}", a.key),
                    Severity::Warning,
                    format!("{} is not responding.", a.name),
                    Basis::Measured,
                    app(&a.key),
                    a.hung_windows
                        .iter()
                        .map(|w| format!("Window \"{w}\" has stopped processing input"))
                        .collect(),
                );
            }
        }

        for p in i.projects {
            let subject = Some(Subject {
                kind: SubjectKind::Project,
                key: p.key.clone(),
            });
            if let Some(bytes) = p
                .storage_bytes
                .filter(|b| *b as f64 >= t.project_storage_gb * GIB)
            {
                push(
                    format!("project-storage-{}", p.key),
                    Severity::Info,
                    format!("{} takes {:.1} GB on disk.", p.name, bytes as f64 / GIB),
                    Basis::Measured,
                    subject.clone(),
                    vec!["From the last storage measurement of the project folder".into()],
                );
            }
            for (service, pid) in &p.orphans {
                push(
                    format!("orphan-{pid}"),
                    Severity::Info,
                    format!(
                        "{service} in {} is still running, but the process that started it has exited.",
                        p.name
                    ),
                    Basis::Measured,
                    subject.clone(),
                    vec![format!("PID {pid} has no living parent process")],
                );
            }
        }

        if let Some(dev) = i.dev {
            let mut services: BTreeMap<&str, usize> = BTreeMap::new();
            let mut seen = Vec::new();
            for s in dev.servers.iter().filter(|s| s.kind == Kind::Web) {
                if !seen.contains(&s.pid) {
                    seen.push(s.pid);
                    *services.entry(s.service).or_default() += 1;
                }
            }
            for (service, n) in services {
                let label = if service.ends_with(" server") {
                    service.to_string()
                } else {
                    format!("{service} server")
                };
                push(
                    format!("servers-{service}"),
                    Severity::Info,
                    format!(
                        "{} {} active.",
                        plural(n, &label),
                        if n == 1 { "is" } else { "are" }
                    ),
                    Basis::Estimate,
                    None,
                    vec!["Identified from the program name and command line".into()],
                );
            }
            for s in dev
                .servers
                .iter()
                .filter(|s| WATCHED_PORTS.contains(&s.port))
            {
                push(
                    format!("port-{}", s.port),
                    Severity::Info,
                    format!(
                        "Port {} is in use by {} (PID {}).",
                        s.port,
                        s.process.strip_suffix(".exe").unwrap_or(&s.process),
                        s.pid
                    ),
                    Basis::Measured,
                    None,
                    vec![],
                );
            }
            for c in &dev.conflicts {
                push(
                    format!("conflict-{}", c.port),
                    Severity::Warning,
                    format!("Port {} is held by more than one process.", c.port),
                    Basis::Measured,
                    None,
                    vec![format!(
                        "PIDs {}",
                        c.pids
                            .iter()
                            .map(u64::to_string)
                            .collect::<Vec<_>>()
                            .join(", ")
                    )],
                );
            }
            for d in &dev.duplicates {
                push(
                    format!("duplicate-{}-{}", d.service, d.project),
                    Severity::Warning,
                    format!(
                        "{} is running more than once for the same project, on ports {}.",
                        d.service,
                        d.ports
                            .iter()
                            .map(u16::to_string)
                            .collect::<Vec<_>>()
                            .join(", ")
                    ),
                    Basis::Estimate,
                    Some(Subject {
                        kind: SubjectKind::Project,
                        key: crate::apps::project_key(&d.project),
                    }),
                    vec![format!("Same project folder: {}", d.project)],
                );
            }
            let containers: u64 = dev
                .runtimes
                .iter()
                .filter(|r| r.service == "Docker" || r.service == "WSL")
                .map(|r| r.ram)
                .sum();
            if containers as f64 >= t.app_memory_gb * GIB {
                push(
                    "containers".into(),
                    Severity::Info,
                    format!(
                        "Docker and WSL processes are using {:.1} GB of memory.",
                        containers as f64 / GIB
                    ),
                    Basis::Derived,
                    None,
                    vec![],
                );
            }
        }
        out
    }
}

/// A running project as the start/stop log needs it.
#[derive(Clone, Debug, PartialEq)]
pub struct ProjectSeen {
    pub key: String,
    pub name: String,
    /// Its services and ports, for example "Vite on port 5173, npm".
    pub services: String,
}

/// Turns successive observations of running projects into start and stop events for the history.
/// The first observation only primes it, so projects already running when Command Center opens aren't
/// reported as starting. A project must be missing from two observations in a row before it is reported as
/// no longer running, so a process briefly between states doesn't produce a stop and a start. An exit can't
/// be told apart from a crash, so neither is claimed.
#[derive(Default)]
pub struct ProjectLog {
    known: HashMap<String, ProjectSeen>,
    missing: HashMap<String, u8>,
    primed: bool,
}

impl ProjectLog {
    pub fn update(&mut self, now: &[ProjectSeen]) -> Vec<Insight> {
        let mut out = Vec::new();
        let primed = std::mem::replace(&mut self.primed, true);
        for p in now {
            self.missing.remove(&p.key);
            if self.known.insert(p.key.clone(), p.clone()).is_none() && primed {
                out.push(Insight {
                    id: format!("project-started:{}", p.key),
                    severity: Severity::Info,
                    text: format!("{} started running", p.name),
                    basis: Basis::Measured,
                    subject: Some(Subject {
                        kind: SubjectKind::Project,
                        key: p.key.clone(),
                    }),
                    evidence: vec![format!(
                        "First seen with: {}",
                        if p.services.is_empty() {
                            "its runtime"
                        } else {
                            &p.services
                        }
                    )],
                });
            }
        }
        let gone: Vec<String> = self
            .known
            .keys()
            .filter(|k| !now.iter().any(|p| &p.key == *k))
            .cloned()
            .collect();
        for key in gone {
            let n = self.missing.entry(key.clone()).or_insert(0);
            *n += 1;
            if *n >= 2 {
                self.missing.remove(&key);
                if let Some(p) = self.known.remove(&key) {
                    out.push(Insight {
                        id: format!("project-stopped:{}", p.key),
                        severity: Severity::Info,
                        text: format!("{} is no longer running", p.name),
                        basis: Basis::Measured,
                        subject: Some(Subject { kind: SubjectKind::Project, key: p.key.clone() }),
                        evidence: vec![
                            format!("Last seen with: {}", if p.services.is_empty() { "its runtime" } else { &p.services }),
                            "Its processes exited or no longer match the project. Whether it was stopped or crashed isn't known.".into(),
                        ],
                    });
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seen(key: &str) -> ProjectSeen {
        ProjectSeen {
            key: key.into(),
            name: key.into(),
            services: "Vite on port 5173".into(),
        }
    }

    #[test]
    fn project_log_primes_then_reports_starts_and_debounced_stops() {
        let mut log = ProjectLog::default();
        // Already running at the first look: not a start.
        assert!(log.update(&[seen("a")]).is_empty());
        let started = log.update(&[seen("a"), seen("b")]);
        assert_eq!(started.len(), 1);
        assert_eq!(started[0].id, "project-started:b");
        assert_eq!(started[0].severity, Severity::Info);
        // Missing once is not enough; back again resets it.
        assert!(log.update(&[seen("a")]).is_empty());
        assert!(log.update(&[seen("a"), seen("b")]).is_empty());
        // Missing twice in a row is a stop, reported once, without claiming a crash.
        assert!(log.update(&[seen("b")]).is_empty());
        let stopped = log.update(&[seen("b")]);
        assert_eq!(stopped.len(), 1);
        assert_eq!(stopped[0].text, "a is no longer running");
        assert!(stopped[0]
            .evidence
            .iter()
            .any(|e| e.contains("isn't known")));
        assert!(log.update(&[seen("b")]).is_empty());
    }

    fn fact(key: &str, name: &str, ram: u64, processes: usize) -> AppFact {
        AppFact {
            key: key.into(),
            name: name.into(),
            ram,
            processes,
            ..Default::default()
        }
    }

    fn input<'a>(
        memory: Option<&'a Memory>,
        volumes: &'a [Volume],
        apps: &'a [AppFact],
    ) -> Input<'a> {
        Input {
            memory,
            cpu_pct: None,
            disk_busy_pct: None,
            volumes,
            apps,
            projects: &[],
            dev: None,
            elapsed_seconds: 1.0,
        }
    }

    #[test]
    fn reports_a_large_app_with_its_real_total_and_subject() {
        let apps = [fact("path:chrome", "Google Chrome", (3.2 * GIB) as u64, 24)];
        let r = Engine::default().evaluate(&input(None, &[], &apps), &Thresholds::default());
        assert_eq!(
            r[0].text,
            "Google Chrome is using 3.2 GB of memory across 24 processes."
        );
        assert_eq!(r[0].basis, Basis::Derived);
        assert_eq!(r[0].subject.as_ref().unwrap().key, "path:chrome");
        assert!(!r[0].evidence.is_empty());
    }

    #[test]
    fn server_counts_read_naturally() {
        use crate::devenv::{Confidence, Server};
        use crate::sockets::BindScope;
        let server = |pid, service| Server {
            port: 9000 + pid as u16,
            binds: vec![],
            scope: BindScope::Loopback,
            pid,
            start: 1,
            process: "x.exe".into(),
            service,
            kind: Kind::Web,
            confidence: Confidence::High,
            project: None,
            cpu: None,
            ram: 0,
        };
        let dev = DevSnapshot {
            servers: vec![
                server(1, "Python static server"),
                server(2, "Python static server"),
                server(3, "Vite"),
            ],
            ..Default::default()
        };
        let mut i = input(None, &[], &[]);
        i.dev = Some(&dev);
        let texts: Vec<String> = Engine::default()
            .evaluate(&i, &Thresholds::default())
            .into_iter()
            .map(|x| x.text)
            .collect();
        assert_eq!(
            texts,
            vec![
                "2 Python static servers are active.",
                "1 Vite server is active."
            ]
        );
    }

    #[test]
    fn stays_quiet_below_thresholds() {
        let apps = [fact("k", "node", GIB as u64, 3)];
        let vols = [Volume {
            root: "C:\\".into(),
            filesystem: "NTFS".into(),
            total: 100,
            free: 50,
        }];
        assert!(Engine::default()
            .evaluate(&input(None, &vols, &apps), &Thresholds::default())
            .is_empty());
    }

    #[test]
    fn low_drive_space_uses_the_configured_limit() {
        let vols = [Volume {
            root: "C:\\".into(),
            filesystem: "NTFS".into(),
            total: (100.0 * GIB) as u64,
            free: (12.0 * GIB) as u64,
        }];
        let r = Engine::default().evaluate(&input(None, &vols, &[]), &Thresholds::default());
        assert_eq!(r[0].text, "Drive C: has only 12% free (12 GB).");
        assert_eq!(r[0].evidence, vec!["88 GB used of 100 GB; limit 15% free"]);
        let t = Thresholds {
            drive_free_pct: 10.0,
            ..Default::default()
        };
        assert!(Engine::default()
            .evaluate(&input(None, &vols, &[]), &t)
            .is_empty());
    }

    #[test]
    fn a_brief_spike_does_not_alert_but_a_sustained_one_does_and_names_the_top_apps() {
        let mut e = Engine::default();
        let t = Thresholds {
            sustain_seconds: 3.0,
            ..Default::default()
        };
        let mut busy = fact("k", "Builder", 0, 2);
        busy.cpu = Some(70.0);
        let apps = [busy];
        let step = |e: &mut Engine, cpu| {
            let mut i = input(None, &[], &apps);
            i.cpu_pct = Some(cpu);
            e.evaluate(&i, &t)
        };
        assert!(step(&mut e, 95.0).is_empty());
        assert!(step(&mut e, 95.0).is_empty());
        let r = step(&mut e, 95.0);
        assert_eq!(r.len(), 1);
        assert!(r[0].evidence[0].starts_with("CPU utility 95% at the latest check (limit 90%)"));
        assert_eq!(r[0].evidence[1], "Builder: 70% of total CPU now");
        assert!(
            step(&mut e, 20.0).is_empty(),
            "dropping below the limit resets the timer"
        );
        assert!(step(&mut e, 95.0).is_empty());
    }

    #[test]
    fn a_single_check_never_raises_a_sustained_finding() {
        let t = Thresholds {
            sustain_seconds: 3.0,
            ..Default::default()
        };
        let mut i = input(None, &[], &[]);
        i.cpu_pct = Some(99.0);
        i.elapsed_seconds = 60.0; // one long step still counts as one check
        let mut e = Engine::default();
        assert!(e.evaluate(&i, &t).is_empty());
        assert_eq!(e.evaluate(&i, &t).len(), 1, "a second check confirms it");
        // Unavailable readings are not zero and not over the limit: they reset the run.
        i.cpu_pct = None;
        assert!(e.evaluate(&i, &t).is_empty());
        i.cpu_pct = Some(99.0);
        assert!(e.evaluate(&i, &t).is_empty());
    }

    #[test]
    fn one_app_with_sustained_cpu_is_reported_after_the_sustain_time() {
        let mut e = Engine::default();
        let t = Thresholds {
            sustain_seconds: 2.0,
            ..Default::default()
        };
        let mut a = fact("k", "Encoder", 0, 1);
        a.cpu_sustained = Some(40.0);
        let apps = [a];
        assert!(e.evaluate(&input(None, &[], &apps), &t).is_empty());
        let r = e.evaluate(&input(None, &[], &apps), &t);
        assert_eq!(r[0].id, "app-cpu-k");
        assert_eq!(r[0].severity, Severity::Warning);
    }

    #[test]
    fn a_hung_window_must_persist_before_it_is_reported() {
        let mut e = Engine::default();
        let mut a = fact("k", "Editor", 0, 1);
        a.hung_windows = vec!["file.txt".into()];
        let apps = [a];
        assert!(e
            .evaluate(&input(None, &[], &apps), &Thresholds::default())
            .is_empty());
        let r = e.evaluate(&input(None, &[], &apps), &Thresholds::default());
        assert_eq!(r[0].text, "Editor is not responding.");
        assert_eq!(
            r[0].evidence,
            vec!["Window \"file.txt\" has stopped processing input"]
        );
        let clear = [fact("k", "Editor", 0, 1)];
        assert!(e
            .evaluate(&input(None, &[], &clear), &Thresholds::default())
            .is_empty());
    }

    #[test]
    fn project_findings_cover_storage_and_orphans() {
        let projects = [ProjectFact {
            key: "project:d:\\site".into(),
            name: "site".into(),
            storage_bytes: Some((6.0 * GIB) as u64),
            orphans: vec![("Vite".into(), 77)],
        }];
        let mut i = input(None, &[], &[]);
        i.projects = &projects;
        let r = Engine::default().evaluate(&i, &Thresholds::default());
        assert_eq!(r.len(), 2);
        assert_eq!(r[0].text, "site takes 6.0 GB on disk.");
        assert!(r[1].text.contains("process that started it has exited"));
    }

    #[test]
    fn old_saved_thresholds_load_with_new_defaults() {
        let t: Thresholds = serde_json::from_str(
            r#"{"app_memory_gb":3.0,"drive_free_pct":15.0,"cpu_pct":80.0,"memory_pct":90.0,"sustain_seconds":60.0}"#,
        )
        .unwrap();
        assert_eq!(
            (t.cpu_pct, t.app_cpu_pct, t.disk_busy_pct),
            (80.0, 25.0, 90.0)
        );
    }

    #[test]
    fn insights_never_tell_the_user_what_to_do() {
        let mut big = fact("k", "chrome", (9.0 * GIB) as u64, 3);
        big.hung_windows = vec!["x".into()];
        big.cpu_sustained = Some(99.0);
        let apps = [big];
        let vols = [Volume {
            root: "C:\\".into(),
            filesystem: "NTFS".into(),
            total: 100,
            free: 1,
        }];
        let mut e = Engine::default();
        let t = Thresholds {
            sustain_seconds: 1.0,
            ..Default::default()
        };
        for _ in 0..3 {
            for i in e.evaluate(&input(None, &vols, &apps), &t) {
                let lower = format!("{} {}", i.text, i.evidence.join(" ")).to_lowercase();
                for word in ["should", "close ", "delete", "consider", "recommend"] {
                    assert!(!lower.contains(word), "{}", i.text);
                }
            }
        }
    }
}
