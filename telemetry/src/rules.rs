//! Turns readings into plain statements of fact. It reports what is happening and never advises what to close.

use crate::devenv::{DevSnapshot, Kind};
use crate::system::{Memory, Volume};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
const WATCHED_PORTS: [u16; 8] = [3000, 3001, 4200, 5000, 5173, 5174, 8000, 8080];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Thresholds {
    pub app_memory_gb: f64,
    pub drive_free_pct: f64,
    pub cpu_pct: f64,
    pub memory_pct: f64,
    pub sustain_seconds: f64,
}

impl Default for Thresholds {
    fn default() -> Self {
        Self {
            app_memory_gb: 2.0,
            drive_free_pct: 15.0,
            cpu_pct: 90.0,
            memory_pct: 90.0,
            sustain_seconds: 60.0,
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

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Insight {
    pub id: String,
    pub severity: Severity,
    pub text: String,
    pub basis: Basis,
}

pub struct Input<'a> {
    pub memory: Option<&'a Memory>,
    pub cpu_pct: Option<f64>,
    pub volumes: &'a [Volume],
    /// Application name, private memory in bytes, process count.
    pub apps: &'a [(String, u64, usize)],
    pub dev: Option<&'a DevSnapshot>,
    pub elapsed_seconds: f64,
}

/// Remembers how long a limit has been exceeded, so a brief spike doesn't raise an alert.
#[derive(Default)]
pub struct Engine {
    cpu_over: f64,
    memory_over: f64,
}

fn display(name: &str) -> &str {
    name.strip_suffix(".exe").unwrap_or(name)
}

fn plural(n: usize, word: &str) -> String {
    let suffix = match (n, word.ends_with('s')) {
        (1, _) => "",
        (_, true) => "es",
        (_, false) => "s",
    };
    format!("{n} {word}{suffix}")
}

impl Engine {
    pub fn evaluate(&mut self, i: &Input, t: &Thresholds) -> Vec<Insight> {
        let mut out = Vec::new();
        let mut push = |id: String, severity, text: String, basis| {
            out.push(Insight {
                id,
                severity,
                text,
                basis,
            })
        };

        let track = |over: &mut f64, value: Option<f64>, limit: f64, elapsed: f64| {
            if value.is_some_and(|v| v >= limit) {
                *over += elapsed;
            } else {
                *over = 0.0;
            }
            *over >= t.sustain_seconds
        };
        if track(&mut self.cpu_over, i.cpu_pct, t.cpu_pct, i.elapsed_seconds) {
            push(
                "cpu-high".into(),
                Severity::Warning,
                format!(
                    "CPU has been above {:.0}% for at least {:.0} seconds.",
                    t.cpu_pct, t.sustain_seconds
                ),
                Basis::Measured,
            );
        }
        let memory_pct = i.memory.map(|m| m.used as f64 / m.total as f64 * 100.0);
        if track(
            &mut self.memory_over,
            memory_pct,
            t.memory_pct,
            i.elapsed_seconds,
        ) {
            push(
                "memory-high".into(),
                Severity::Warning,
                format!(
                    "Memory has been above {:.0}% for at least {:.0} seconds.",
                    t.memory_pct, t.sustain_seconds
                ),
                Basis::Measured,
            );
        }
        for v in i.volumes {
            let free = v.free as f64 / v.total as f64 * 100.0;
            if free < t.drive_free_pct {
                push(
                    format!("drive-{}", v.root),
                    Severity::Warning,
                    format!(
                        "Drive {} has only {free:.0}% free ({:.0} GB).",
                        v.root.trim_end_matches('\\'),
                        v.free as f64 / GIB
                    ),
                    Basis::Measured,
                );
            }
        }
        for (name, bytes, count) in i.apps {
            if *bytes as f64 >= t.app_memory_gb * GIB {
                push(
                    format!("app-{name}"),
                    Severity::Info,
                    format!(
                        "{} is using {:.1} GB of memory across {}.",
                        display(name),
                        *bytes as f64 / GIB,
                        plural(*count, "process")
                    ),
                    Basis::Derived,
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
                        display(&s.process),
                        s.pid
                    ),
                    Basis::Measured,
                );
            }
            for c in &dev.conflicts {
                push(
                    format!("conflict-{}", c.port),
                    Severity::Warning,
                    format!("Port {} is held by more than one process.", c.port),
                    Basis::Measured,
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
                );
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input<'a>(
        memory: Option<&'a Memory>,
        volumes: &'a [Volume],
        apps: &'a [(String, u64, usize)],
    ) -> Input<'a> {
        Input {
            memory,
            cpu_pct: None,
            volumes,
            apps,
            dev: None,
            elapsed_seconds: 1.0,
        }
    }

    #[test]
    fn reports_a_large_app_with_its_real_total() {
        let apps = [("chrome.exe".to_string(), (3.2 * GIB) as u64, 24)];
        let r = Engine::default().evaluate(&input(None, &[], &apps), &Thresholds::default());
        assert_eq!(
            r[0].text,
            "chrome is using 3.2 GB of memory across 24 processes."
        );
        assert_eq!(r[0].basis, Basis::Derived);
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
        let apps = [("node.exe".to_string(), GIB as u64, 3)];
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
        let t = Thresholds {
            drive_free_pct: 10.0,
            ..Default::default()
        };
        assert!(Engine::default()
            .evaluate(&input(None, &vols, &[]), &t)
            .is_empty());
    }

    #[test]
    fn a_brief_spike_does_not_alert_but_a_sustained_one_does() {
        let mut e = Engine::default();
        let t = Thresholds {
            sustain_seconds: 3.0,
            ..Default::default()
        };
        let step = |e: &mut Engine, cpu| {
            e.evaluate(
                &Input {
                    memory: None,
                    cpu_pct: Some(cpu),
                    volumes: &[],
                    apps: &[],
                    dev: None,
                    elapsed_seconds: 1.0,
                },
                &t,
            )
        };
        assert!(step(&mut e, 95.0).is_empty());
        assert!(step(&mut e, 95.0).is_empty());
        assert_eq!(step(&mut e, 95.0).len(), 1);
        assert!(
            step(&mut e, 20.0).is_empty(),
            "dropping below the limit resets the timer"
        );
        assert!(step(&mut e, 95.0).is_empty());
    }

    #[test]
    fn insights_never_tell_the_user_what_to_do() {
        let apps = [("chrome.exe".to_string(), (9.0 * GIB) as u64, 3)];
        let vols = [Volume {
            root: "C:\\".into(),
            filesystem: "NTFS".into(),
            total: 100,
            free: 1,
        }];
        for i in Engine::default().evaluate(&input(None, &vols, &apps), &Thresholds::default()) {
            let lower = i.text.to_lowercase();
            for word in ["should", "close ", "delete", "consider", "recommend"] {
                assert!(!lower.contains(word), "{}", i.text);
            }
        }
    }
}
