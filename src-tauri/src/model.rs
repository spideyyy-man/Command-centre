//! Builds applications and projects from each sample. Lookups that need a process handle or file access
//! (path, package, version info, working folder, manifests) are cached so each happens once.

use crate::history::Settings;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::{Duration, Instant};
use telemetry::apps::{self, App, AppKind, Basis, CpuHistory, Instance, Member, Proc};
use telemetry::desktop::Window;
use telemetry::details;
use telemetry::devenv::{DevSnapshot, Family, Runtime};
use telemetry::fileinfo::{self, FileInfo};
use telemetry::process::ProcessSample;
use telemetry::projects::{self, Manifest, Project};

const MANIFEST_TTL: Duration = Duration::from_secs(300);
const MAX_INFOS: usize = 4000;

struct Ident {
    path: Option<String>,
    package: Option<String>,
}

pub struct Model {
    idents: HashMap<(u64, i64), Ident>,
    infos: HashMap<String, FileInfo>,
    cwds: HashMap<(u64, i64), Option<String>>,
    manifests: HashMap<String, (Instant, Manifest)>,
    cpu: CpuHistory,
    sent_paths: HashSet<(u64, i64)>,
    system_root: String,
}

impl Default for Model {
    fn default() -> Self {
        Self {
            idents: HashMap::new(),
            infos: HashMap::new(),
            cwds: HashMap::new(),
            manifests: HashMap::new(),
            cpu: CpuHistory::default(),
            sent_paths: HashSet::new(),
            system_root: std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into()),
        }
    }
}

/// Dev processes that count as project members under the current settings.
pub fn members<'a>(dev: &'a DevSnapshot, s: &Settings) -> Vec<&'a Runtime> {
    dev.runtimes
        .iter()
        .filter(|r| r.is_project_member())
        .filter(|r| match r.family() {
            Family::Node => s.dev.detect_node,
            Family::Python => s.dev.detect_python,
            Family::Java => s.dev.detect_java,
            Family::Databases => s.dev.detect_databases,
            Family::Containers => s.dev.detect_containers,
        })
        .filter(|r| {
            let root = r.project.as_deref().unwrap_or("");
            !s.dev
                .excluded_projects
                .iter()
                .any(|x| x.trim_end_matches('\\').eq_ignore_ascii_case(root))
        })
        .collect()
}

fn folder_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string())
}

fn manifest_cached(cache: &mut HashMap<String, (Instant, Manifest)>, root: &str) -> Manifest {
    let key = root.to_ascii_lowercase();
    if let Some((at, m)) = cache.get(&key) {
        if at.elapsed() < MANIFEST_TTL {
            return m.clone();
        }
    }
    let m = projects::read_manifest(Path::new(root));
    cache.insert(key, (Instant::now(), m.clone()));
    m
}

impl Model {
    /// Looks up each new process once and forgets processes that have exited.
    pub fn refresh(&mut self, rows: &[ProcessSample]) {
        let live: HashSet<(u64, i64)> = rows.iter().map(|r| (r.pid, r.create_time)).collect();
        self.idents.retain(|k, _| live.contains(k));
        self.cwds.retain(|k, _| live.contains(k));
        self.sent_paths.retain(|k| live.contains(k));
        if self.infos.len() > MAX_INFOS {
            self.infos.clear();
        }
        for r in rows {
            self.idents
                .entry((r.pid, r.create_time))
                .or_insert_with(|| {
                    let pid = r.pid as u32;
                    // The lookups open the PID after the snapshot; if it now names another process, learn nothing.
                    if !details::same_process(pid, r.create_time) {
                        return Ident {
                            path: None,
                            package: None,
                        };
                    }
                    Ident {
                        path: details::image_path(pid),
                        package: fileinfo::package_family(pid),
                    }
                });
        }
    }

    /// Paths not yet sent to the window. An empty path means Windows denied access.
    pub fn new_paths(&mut self, rows: &[ProcessSample]) -> Vec<(u64, String, String)> {
        let mut out = Vec::new();
        for r in rows {
            let key = (r.pid, r.create_time);
            if self.sent_paths.insert(key) {
                let path = self
                    .idents
                    .get(&key)
                    .and_then(|i| i.path.clone())
                    .unwrap_or_default();
                out.push((r.pid, r.create_time.to_string(), path));
            }
        }
        out
    }

    fn info(&mut self, path: &str) -> FileInfo {
        self.infos
            .entry(path.to_ascii_lowercase())
            .or_insert_with(|| fileinfo::version_info(path))
            .clone()
    }

    fn cwd_label(&mut self, pid: u64, start: i64) -> Option<String> {
        self.cwds
            .entry((pid, start))
            .or_insert_with(|| details::working_dir(pid as u32))
            .as_deref()
            .map(folder_name)
    }

    pub fn apps(
        &mut self,
        rows: &[ProcessSample],
        windows: &[Window],
        dev: Option<&DevSnapshot>,
        s: &Settings,
        t_secs: f64,
    ) -> Vec<App> {
        let dev_members = dev.map(|d| members(d, s)).unwrap_or_default();
        let project_of: HashMap<(u64, i64), &str> = dev_members
            .iter()
            .filter_map(|r| r.project.as_deref().map(|p| ((r.pid, r.start), p)))
            .collect();
        let roots: HashMap<String, &str> = project_of
            .values()
            .map(|p| (apps::project_key(p), *p))
            .collect();

        let live: Vec<&ProcessSample> = rows.iter().filter(|r| r.pid != 0).collect();
        // Owned copies, so the cache can be updated below while the grouping borrows these.
        let owned: Vec<(Option<String>, Option<String>)> = live
            .iter()
            .map(|r| {
                self.idents
                    .get(&(r.pid, r.create_time))
                    .map(|i| (i.path.clone(), i.package.clone()))
                    .unwrap_or_default()
            })
            .collect();
        let procs: Vec<Proc> = live
            .iter()
            .zip(&owned)
            .map(|(r, (path, package))| Proc {
                pid: r.pid,
                start: r.create_time,
                parent: r.parent_pid,
                name: &r.name,
                path: path.as_deref(),
                package: package.as_deref(),
                project: project_of.get(&(r.pid, r.create_time)).copied(),
            })
            .collect();
        let assigned = apps::assign(&procs, s.apps.group_helpers);

        let mut order: Vec<&str> = Vec::new();
        let mut groups: HashMap<&str, Vec<usize>> = HashMap::new();
        for (i, a) in assigned.iter().enumerate() {
            groups
                .entry(a.key.as_str())
                .or_insert_with(|| {
                    order.push(a.key.as_str());
                    Vec::new()
                })
                .push(i);
        }
        let mut by_pid: HashMap<u64, Vec<&Window>> = HashMap::new();
        for w in windows {
            by_pid.entry(w.pid).or_default().push(w);
        }

        let mut out: Vec<App> = Vec::with_capacity(order.len());
        let mut readings = Vec::with_capacity(order.len());
        for key in order {
            let idx = &groups[key];
            let rep = *idx
                .iter()
                .find(|&&i| apps::identity_of(&procs[i]).0 == key)
                .unwrap_or(&idx[0]);
            let path = procs[rep].path.map(str::to_string);
            let package = procs[rep].package.map(str::to_string);
            let project_root = roots.get(key).map(|r| r.to_string());
            let kind = apps::kind_of(key, path.as_deref(), &self.system_root);
            let (name, publisher, basis, name_inferred) = match &project_root {
                Some(root) => {
                    let m = manifest_cached(&mut self.manifests, root);
                    let name = m
                        .name
                        .filter(|n| !n.is_empty())
                        .unwrap_or_else(|| folder_name(root));
                    (format!("Project: {name}"), None, Basis::Project, false)
                }
                None => {
                    let info = path.as_deref().map(|p| self.info(p)).unwrap_or_default();
                    let name = apps::display_name(path.as_deref(), &info, procs[rep].name);
                    let inferred = path.as_deref().and_then(apps::known_path_name).is_some();
                    (
                        name,
                        info.company,
                        apps::identity_of(&procs[rep]).1,
                        inferred,
                    )
                }
            };

            let mut instance_order: Vec<usize> = Vec::new();
            let mut instances: HashMap<usize, Vec<usize>> = HashMap::new();
            for &i in idx {
                let root = assigned[i].instance_root;
                instances
                    .entry(root)
                    .or_insert_with(|| {
                        instance_order.push(root);
                        Vec::new()
                    })
                    .push(i);
            }
            let mut built: Vec<Instance> = Vec::with_capacity(instances.len());
            let mut hung = false;
            for root in instance_order {
                let mut list = instances.remove(&root).unwrap_or_default();
                list.sort_by_key(|&i| std::cmp::Reverse(live[i].private_ws));
                // The root first, so the first member is always the instance's top-most process.
                if let Some(pos) = list.iter().position(|&i| i == root) {
                    let r = list.remove(pos);
                    list.insert(0, r);
                }
                let wins: Vec<Window> = list
                    .iter()
                    .flat_map(|&i| by_pid.get(&live[i].pid).into_iter().flatten())
                    .map(|w| (*w).clone())
                    .collect();
                hung |= wins.iter().any(|w| w.hung);
                let mut label = wins.first().map(|w| w.title.clone());
                if label.is_none() && kind == AppKind::App {
                    let r = live[list[0]];
                    label = self
                        .cwd_label(r.pid, r.create_time)
                        .map(|f| format!("in {f}"));
                }
                let cpu_values: Vec<f64> =
                    list.iter().filter_map(|&i| live[i].cpu_pct.value).collect();
                built.push(Instance {
                    id: format!("{}:{}", live[list[0]].pid, live[list[0]].create_time),
                    label,
                    ram: list.iter().map(|&i| live[i].private_ws).sum(),
                    cpu: (!cpu_values.is_empty()).then(|| cpu_values.iter().sum()),
                    members: list
                        .iter()
                        .map(|&i| Member {
                            pid: live[i].pid,
                            start: live[i].create_time.to_string(),
                            basis: assigned[i].basis,
                        })
                        .collect(),
                    windows: wins,
                });
            }
            built.sort_by_key(|i| std::cmp::Reverse(i.ram));

            let cpu_values: Vec<f64> = idx.iter().filter_map(|&i| live[i].cpu_pct.value).collect();
            let cpu = (!cpu_values.is_empty()).then(|| cpu_values.iter().sum::<f64>());
            if let Some(c) = cpu {
                readings.push((key.to_string(), c));
            }
            out.push(App {
                key: key.to_string(),
                excluded: s
                    .apps
                    .excluded
                    .iter()
                    .any(|x| x.eq_ignore_ascii_case(&name)),
                name,
                kind,
                basis,
                name_inferred,
                path,
                publisher,
                package,
                project: project_root,
                ram: idx.iter().map(|&i| live[i].private_ws).sum(),
                cpu,
                cpu_sustained: None,
                cpu_peak: None,
                process_count: idx.len(),
                inferred_members: idx
                    .iter()
                    .filter(|&&i| assigned[i].basis == Basis::Parent)
                    .count(),
                hung,
                instances: built,
            });
        }

        self.cpu.update(t_secs, &readings);
        for a in &mut out {
            let stats = self.cpu.stats(&a.key);
            a.cpu_sustained = stats.sustained;
            a.cpu_peak = stats.peak;
        }

        // Different programs with one display name get the shortest location hint that tells them apart.
        let mut same: HashMap<String, Vec<usize>> = HashMap::new();
        for (i, a) in out
            .iter()
            .enumerate()
            .filter(|(_, a)| a.kind != AppKind::Project)
        {
            same.entry(a.name.to_ascii_lowercase()).or_default().push(i);
        }
        for group in same.values().filter(|g| g.len() > 1) {
            let items: Vec<(Option<&str>, Option<&str>)> = group
                .iter()
                .map(|&i| (out[i].path.as_deref(), out[i].package.as_deref()))
                .collect();
            let hints: Vec<Option<String>> = apps::distinguishing_hints(&items);
            for (&i, hint) in group.iter().zip(hints) {
                if let Some(hint) = hint {
                    out[i].name = format!("{} ({hint})", out[i].name);
                    out[i].name_inferred = true;
                }
            }
        }
        out.sort_by_key(|a| std::cmp::Reverse(a.ram));
        out
    }

    pub fn projects(&mut self, dev: &DevSnapshot, apps: &[App], s: &Settings) -> Vec<Project> {
        let list = members(dev, s);
        let manifests = &mut self.manifests;
        projects::build(dev, &list, apps, &mut |root| {
            manifest_cached(manifests, root)
        })
    }
}
