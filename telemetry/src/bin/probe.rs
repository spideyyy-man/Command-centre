//! Headless runner for validating telemetry: `probe [--interval-ms N] [--count N] [--json] [--watch-name exe]`.
//! Prints only metrics and process names, never paths or command lines.

use std::{env, thread, time::Duration, time::Instant};
use telemetry::{
    collector::{Collector, Frame},
    metric::Metric,
    system,
};

/// `probe --apps`: the application grouping on this PC. Names, counts and memory only, never paths.
fn print_apps() {
    use std::collections::HashMap;
    use telemetry::{apps, desktop, details, fileinfo, process};
    let rows = process::Reader::default()
        .snapshot()
        .expect("process snapshot");
    let all = process::Tracker::default().update(&rows, None, 1);
    let samples: Vec<&process::ProcessSample> = all.iter().filter(|s| s.pid != 0).collect();
    let idents: Vec<(Option<String>, Option<String>)> = samples
        .iter()
        .map(|s| {
            (
                details::image_path(s.pid as u32),
                fileinfo::package_family(s.pid as u32),
            )
        })
        .collect();
    let procs: Vec<apps::Proc> = samples
        .iter()
        .zip(&idents)
        .map(|(s, (path, pkg))| apps::Proc {
            pid: s.pid,
            start: s.create_time,
            parent: s.parent_pid,
            name: &s.name,
            path: path.as_deref(),
            package: pkg.as_deref(),
            project: None,
        })
        .collect();
    let assigned = apps::assign(&procs, true);
    let windows = desktop::visible_windows();
    let mut groups: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, a) in assigned.iter().enumerate() {
        groups.entry(a.key.as_str()).or_default().push(i);
    }
    let root = env::var("SystemRoot").unwrap_or_default();
    let mut rows_out: Vec<(u64, String)> = groups
        .iter()
        .map(|(key, idx)| {
            let rep = *idx
                .iter()
                .find(|&&i| apps::identity_of(&procs[i]).0 == *key)
                .unwrap_or(&idx[0]);
            let info = procs[rep].path.map(fileinfo::version_info).unwrap_or_default();
            let name = apps::display_name(procs[rep].path, &info, procs[rep].name);
            let ram: u64 = idx.iter().map(|&i| samples[i].private_ws).sum();
            let instances = idx
                .iter()
                .map(|&i| assigned[i].instance_root)
                .collect::<std::collections::HashSet<_>>()
                .len();
            let inferred = idx
                .iter()
                .filter(|&&i| assigned[i].basis == apps::Basis::Parent)
                .count();
            let wins = idx
                .iter()
                .filter(|&&i| windows.iter().any(|w| w.pid == procs[i].pid))
                .count();
            let kind = apps::kind_of(key, procs[rep].path, &root);
            (
                ram,
                format!(
                    "{:>8.1} MB  {:<46} {:>3} procs ({inferred} via parent)  {instances} inst  {wins} win  {:?}/{:?}",
                    ram as f64 / 1048576.0,
                    name.chars().take(46).collect::<String>(),
                    idx.len(),
                    kind,
                    apps::identity_of(&procs[rep]).1
                ),
            )
        })
        .collect();
    rows_out.sort_by_key(|r| std::cmp::Reverse(r.0));
    let total: u64 = samples.iter().map(|s| s.private_ws).sum();
    let grouped: u64 = rows_out.iter().map(|r| r.0).sum();
    println!(
        "{} processes -> {} applications; private memory {:.1} MB grouped of {:.1} MB total",
        procs.len(),
        rows_out.len(),
        grouped as f64 / 1048576.0,
        total as f64 / 1048576.0
    );
    for (_, line) in rows_out.iter().take(30) {
        println!("{line}");
    }
}

fn arg(name: &str) -> Option<String> {
    let args: Vec<String> = env::args().collect();
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1).cloned())
}

fn show(m: &Metric<f64>, scale: f64, unit: &str) -> String {
    m.value
        .map(|v| format!("{:.1}{unit}", v / scale))
        .unwrap_or_else(|| format!("n/a ({:?})", m.provenance))
}

fn summary(f: &Frame, watch: Option<&str>) {
    let mem = f.memory.value.as_ref().map(|m| {
        format!(
            "{:.2}/{:.2} GB ({:.2} free)",
            m.used as f64 / 1e9,
            m.total as f64 / 1e9,
            m.available as f64 / 1e9
        )
    });
    println!(
        "cpu util {} time {} | ram {} commit {} | gpu {} [{}] shared {} | disk r {} w {} | net rx {} tx {} | procs {} | pdh {:.1}ms proc {:.1}ms",
        show(&f.cpu.utility_pct, 1.0, "%"),
        show(&f.cpu.time_pct, 1.0, "%"),
        mem.unwrap_or_else(|| "n/a".into()),
        show(&f.commit_bytes, 1e9, "GB"),
        show(&f.gpu.total_pct, 1.0, "%"),
        f.gpu.busiest_engine.as_deref().unwrap_or("-"),
        show(&f.gpu.shared_bytes, 1e6, "MB"),
        show(&f.disk_read_bps, 1e6, "MB/s"),
        show(&f.disk_write_bps, 1e6, "MB/s"),
        show(&f.net_recv_bps, 1e3, "kB/s"),
        show(&f.net_sent_bps, 1e3, "kB/s"),
        f.processes.len(),
        f.timings.pdh_ms,
        f.timings.process_ms,
    );
    if let Some(name) = watch {
        for p in f
            .processes
            .iter()
            .filter(|p| p.name.eq_ignore_ascii_case(name))
        {
            println!(
                "  watch {} pid {} cpu {} gpu {}",
                p.name,
                p.pid,
                show(&p.cpu_pct, 1.0, "%"),
                show(&p.gpu_pct, 1.0, "%")
            );
        }
    }
}

fn main() {
    if env::args().any(|a| a == "--apps") {
        print_apps();
        return;
    }
    // Test hook for the console Ctrl+C path, which can't run inside the test harness's own console.
    if let Some(pid) = arg("--interrupt").and_then(|v| v.parse::<u32>().ok()) {
        // `--only-target` refuses when anything else shares the console, to test that guard.
        let only = env::args().any(|a| a == "--only-target");
        let allowed = move |p: u32| {
            if only && p != pid {
                Err(format!("PID {p} shares the console"))
            } else {
                Ok(())
            }
        };
        std::process::exit(match telemetry::actions::interrupt(pid, &allowed) {
            Ok(()) => 0,
            Err(_) => 2,
        });
    }
    let interval_ms: u64 = arg("--interval-ms")
        .and_then(|v| v.parse().ok())
        .unwrap_or(1000);
    let count: u64 = arg("--count").and_then(|v| v.parse().ok()).unwrap_or(5);
    let json = env::args().any(|a| a == "--json");
    let quiet = env::args().any(|a| a == "--quiet");
    let watch = arg("--watch-name");

    let mut collector = Collector::new(interval_ms as f64 / 1000.0);
    let interval = Duration::from_millis(interval_ms);
    let (start, cpu_start) = (Instant::now(), system::own_cpu_seconds());
    let mut last = None;
    let mut first_ws = 0;
    for i in 0..count {
        thread::sleep(interval);
        let frame = collector.sample();
        for w in &frame.warnings {
            eprintln!("warning: {w}");
        }
        if json {
            println!(
                "{}",
                serde_json::to_string(&frame).expect("frame serialises")
            );
        } else if !quiet {
            summary(&frame, watch.as_deref());
        }
        if i == count / 10 {
            first_ws = system::own_working_set();
        }
        last = Some(frame);
    }
    let elapsed = start.elapsed().as_secs_f64();
    let used = system::own_cpu_seconds() - cpu_start;
    let cpus = thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);
    eprintln!(
        "self: {:.3}% of total CPU over {elapsed:.0}s, working set {:.1} MB (was {:.1} MB near start)",
        used / elapsed / cpus as f64 * 100.0,
        system::own_working_set() as f64 / 1e6,
        first_ws as f64 / 1e6
    );
    if let Some(f) = last {
        if let Some(s) = &f.sockets {
            eprintln!(
                "sockets: {} listeners, {} udp",
                s.listeners.len(),
                s.udp_endpoints
            );
        }
    }
}
