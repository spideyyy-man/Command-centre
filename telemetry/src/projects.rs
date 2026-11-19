//! Development projects: the running dev servers, scripts and services grouped by the project folder they
//! work in. Membership comes from `devenv` (process, command line, working folder, ports) and totals come
//! from the application grouping, so a project's memory matches what the Resource Manager shows for it.

use crate::apps::{project_key, App};
use crate::devenv::{as_text, Confidence, DevSnapshot, Kind, Runtime};
use crate::sockets::BindScope;
use serde::Serialize;
use std::path::Path;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Frontend,
    Backend,
    Database,
    Tooling,
    Runtime,
}

/// Services with a page a person can look at in a browser.
const FRONTEND: [&str; 13] = [
    "Vite",
    "React dev server",
    "Next.js",
    "Nuxt",
    "Astro",
    "Webpack dev server",
    "Storybook",
    "Expo",
    "Node static server",
    "Python static server",
    "Streamlit",
    "Gradio",
    "Jupyter",
];

pub fn role_of(kind: Kind, service: &str, listening: bool) -> Role {
    match kind {
        Kind::Database => Role::Database,
        Kind::Tool => Role::Tooling,
        Kind::Web if FRONTEND.contains(&service) => Role::Frontend,
        Kind::Web => Role::Backend,
        _ if listening => Role::Backend,
        _ => Role::Runtime,
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Component {
    pub role: Role,
    pub service: String,
    pub pid: u64,
    #[serde(serialize_with = "as_text")]
    pub start: i64,
    pub ports: Vec<u16>,
    pub cpu: Option<f64>,
    pub ram: u64,
    pub orphan: bool,
    /// Identified from the command line (high) or from the program name only (medium or low).
    pub confident: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Endpoint {
    pub port: u16,
    pub url: String,
    pub service: String,
    /// A page to preview, as opposed to an API or other service.
    pub previewable: bool,
    /// Reachable from other computers, not just this one.
    pub exposed: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Running,
    /// Some members could only be identified by name, so the picture may be incomplete.
    Partial,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Project {
    pub key: String,
    pub root: String,
    pub name: String,
    /// Running services first, then frameworks the manifest lists.
    pub frameworks: Vec<String>,
    pub status: Status,
    pub components: Vec<Component>,
    pub endpoints: Vec<Endpoint>,
    /// From the application grouping: every process attributed to the project, children included.
    pub ram: u64,
    pub cpu: Option<f64>,
    pub process_count: usize,
    /// Top-most processes of the project (usually the `npm run` or server launcher). Restart targets these.
    pub launchers: Vec<(u64, String)>,
    pub duplicate_services: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Manifest {
    pub name: Option<String>,
    pub uses: Vec<&'static str>,
}

const PACKAGE_DEPS: [(&str, &str); 14] = [
    ("react", "React"),
    ("vue", "Vue"),
    ("svelte", "Svelte"),
    ("@angular/core", "Angular"),
    ("next", "Next.js"),
    ("nuxt", "Nuxt"),
    ("vite", "Vite"),
    ("astro", "Astro"),
    ("express", "Express"),
    ("fastify", "Fastify"),
    ("@nestjs/core", "NestJS"),
    ("@tauri-apps/api", "Tauri"),
    ("electron", "Electron"),
    ("typescript", "TypeScript"),
];

const PYTHON_DEPS: [(&str, &str); 5] = [
    ("django", "Django"),
    ("flask", "Flask"),
    ("fastapi", "FastAPI"),
    ("streamlit", "Streamlit"),
    ("gradio", "Gradio"),
];

const MAX_MANIFEST: u64 = 512 * 1024;

fn read_small(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    (meta.is_file() && meta.len() <= MAX_MANIFEST).then(|| std::fs::read_to_string(path).ok())?
}

/// Reads the project's own name and declared frameworks from package.json or pyproject.toml.
pub fn read_manifest(root: &Path) -> Manifest {
    let mut m = Manifest::default();
    if let Some(text) = read_small(&root.join("package.json")) {
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) {
            m.name = json["name"].as_str().map(str::to_string);
            for section in ["dependencies", "devDependencies"] {
                if let Some(deps) = json[section].as_object() {
                    for (dep, label) in PACKAGE_DEPS {
                        if deps.contains_key(dep) && !m.uses.contains(&label) {
                            m.uses.push(label);
                        }
                    }
                }
            }
        }
    }
    if let Some(text) = read_small(&root.join("pyproject.toml")) {
        let lower = text.to_ascii_lowercase();
        if m.name.is_none() {
            m.name = text
                .lines()
                .map(str::trim)
                .find(|l| l.starts_with("name") && l.contains('='))
                .and_then(|l| {
                    l.split_once('=')
                        .map(|(_, v)| v.trim().trim_matches('"').to_string())
                });
        }
        for (dep, label) in PYTHON_DEPS {
            if lower.contains(&format!("\"{dep}")) && !m.uses.contains(&label) {
                m.uses.push(label);
            }
        }
    }
    m
}

/// A dev server often listens on one port for the page and on OS-assigned ones (49152 and up) for its own
/// internal channels (Next.js with Turbopack does). When it has both, only the former is offered as a page.
fn is_page_port(port: u16, all: &[u16]) -> bool {
    port < 49152 || all.iter().all(|p| *p >= 49152)
}

fn folder_name(root: &str) -> String {
    Path::new(root)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| root.to_string())
}

/// Builds one project per root with at least one member process. `manifest` is called once per root.
pub fn build(
    dev: &DevSnapshot,
    members: &[&Runtime],
    apps: &[App],
    manifest: &mut dyn FnMut(&str) -> Manifest,
) -> Vec<Project> {
    let mut roots: Vec<&str> = members
        .iter()
        .filter_map(|r| r.project.as_deref())
        .collect();
    roots.sort_unstable_by_key(|r| r.to_ascii_lowercase());
    roots.dedup_by_key(|r| r.to_ascii_lowercase());

    let mut out = Vec::new();
    for root in roots {
        let key = project_key(root);
        let mine: Vec<&&Runtime> = members
            .iter()
            .filter(|r| {
                r.project
                    .as_deref()
                    .is_some_and(|p| p.eq_ignore_ascii_case(root))
            })
            .collect();
        let mut components: Vec<Component> = mine
            .iter()
            .map(|r| Component {
                role: role_of(r.kind, r.service, !r.ports.is_empty()),
                service: r.service.to_string(),
                pid: r.pid,
                start: r.start,
                ports: r.ports.clone(),
                cpu: r.cpu,
                ram: r.ram,
                orphan: r.orphan,
                // Only a process identified by its name alone is uncertain; a read command line is evidence.
                confident: r.confidence != Confidence::Low,
            })
            .collect();
        components.sort_by_key(|c| (c.role as u8, std::cmp::Reverse(c.ram)));

        let mut endpoints = Vec::new();
        for c in &components {
            for port in &c.ports {
                let scope = dev
                    .servers
                    .iter()
                    .find(|s| s.pid == c.pid && s.port == *port)
                    .map(|s| s.scope);
                if scope == Some(BindScope::SpecificAddress)
                    || endpoints.iter().any(|e: &Endpoint| e.port == *port)
                {
                    continue;
                }
                endpoints.push(Endpoint {
                    port: *port,
                    url: format!("http://localhost:{port}/"),
                    service: c.service.clone(),
                    previewable: c.role == Role::Frontend && is_page_port(*port, &c.ports),
                    exposed: scope == Some(BindScope::AllInterfaces),
                });
            }
        }
        endpoints.sort_by_key(|e| (!e.previewable, e.port));

        let m = manifest(root);
        let mut frameworks: Vec<String> = Vec::new();
        for c in &components {
            if c.role != Role::Runtime && !frameworks.contains(&c.service) {
                frameworks.push(c.service.clone());
            }
        }
        for label in m.uses {
            if !frameworks.iter().any(|f| f == label) {
                frameworks.push(label.to_string());
            }
        }
        let app = apps.iter().find(|a| a.key == key);
        let launchers = app
            .map(|a| {
                a.instances
                    .iter()
                    .filter_map(|i| i.members.first().map(|m| (m.pid, m.start.clone())))
                    .collect()
            })
            .unwrap_or_default();
        let duplicate_services = dev
            .duplicates
            .iter()
            .filter(|d| d.project.eq_ignore_ascii_case(root))
            .map(|d| d.service.to_string())
            .collect();
        out.push(Project {
            key,
            root: root.to_string(),
            name: m
                .name
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| folder_name(root)),
            frameworks,
            status: if components.iter().all(|c| c.confident) {
                Status::Running
            } else {
                Status::Partial
            },
            ram: app
                .map(|a| a.ram)
                .unwrap_or_else(|| components.iter().map(|c| c.ram).sum()),
            cpu: app.and_then(|a| a.cpu),
            process_count: app.map(|a| a.process_count).unwrap_or(components.len()),
            components,
            endpoints,
            launchers,
            duplicate_services,
        });
    }
    out.sort_by_key(|p| std::cmp::Reverse(p.ram));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::devenv::{Duplicate, Server};

    fn runtime(
        pid: u64,
        service: &'static str,
        kind: Kind,
        project: &str,
        ports: Vec<u16>,
    ) -> Runtime {
        Runtime {
            pid,
            start: 1_000 + pid as i64,
            process: "node.exe".into(),
            service,
            kind,
            confidence: Confidence::High,
            project: Some(project.into()),
            ports,
            cpu: Some(1.0),
            ram: 100,
            orphan: false,
            local_script: true,
        }
    }

    fn server(pid: u64, port: u16, scope: BindScope) -> Server {
        Server {
            port,
            binds: vec![],
            scope,
            pid,
            start: 1,
            process: "node.exe".into(),
            service: "Vite",
            kind: Kind::Web,
            confidence: Confidence::High,
            project: None,
            cpu: None,
            ram: 0,
        }
    }

    #[test]
    fn roles_separate_pages_from_apis_and_tools() {
        assert_eq!(role_of(Kind::Web, "Vite", true), Role::Frontend);
        assert_eq!(role_of(Kind::Web, "FastAPI", true), Role::Backend);
        assert_eq!(role_of(Kind::Runtime, "Node.js", true), Role::Backend);
        assert_eq!(role_of(Kind::Runtime, "Node.js", false), Role::Runtime);
        assert_eq!(role_of(Kind::Tool, "npm", false), Role::Tooling);
        assert_eq!(role_of(Kind::Database, "MySQL", true), Role::Database);
    }

    #[test]
    fn only_project_members_are_counted() {
        let mut helper = runtime(9, "Node.js", Kind::Runtime, r"D:\a", vec![]);
        assert!(
            !helper.is_project_member(),
            "a quiet runtime is a tool's helper"
        );
        helper.ports = vec![4000];
        helper.local_script = false;
        assert!(
            !helper.is_project_member(),
            "listening alone isn't enough: a tool server can sit in a project folder"
        );
        helper.local_script = true;
        assert!(
            helper.is_project_member(),
            "listening and running the project's own script makes it part of the environment"
        );
        assert!(runtime(1, "npm", Kind::Tool, r"D:\a", vec![]).is_project_member());
        let mut nowhere = runtime(2, "Vite", Kind::Web, r"D:\a", vec![5173]);
        nowhere.project = None;
        assert!(!nowhere.is_project_member(), "no folder, no project");
    }

    #[test]
    fn a_project_groups_its_services_and_only_frontends_are_previewable() {
        let a = runtime(1, "npm", Kind::Tool, r"D:\site", vec![]);
        let b = runtime(2, "Vite", Kind::Web, r"D:\site", vec![5173]);
        let c = runtime(3, "Node.js", Kind::Runtime, r"D:\site", vec![3001]);
        let other = runtime(4, "Vite", Kind::Web, r"D:\other", vec![5174]);
        let dev = DevSnapshot {
            servers: vec![
                server(2, 5173, BindScope::Loopback),
                server(3, 3001, BindScope::AllInterfaces),
            ],
            duplicates: vec![Duplicate {
                service: "Vite",
                project: r"d:\SITE".into(),
                ports: vec![5173],
            }],
            ..Default::default()
        };
        let members = [&a, &b, &c, &other];
        let projects = build(&dev, &members, &[], &mut |_| Manifest {
            name: Some("my-site".into()),
            uses: vec!["React", "Vite"],
        });
        assert_eq!(projects.len(), 2);
        let site = projects.iter().find(|p| p.root == r"D:\site").unwrap();
        assert_eq!(site.name, "my-site");
        assert_eq!(site.components.len(), 3);
        assert_eq!(site.endpoints[0].port, 5173);
        assert!(site.endpoints[0].previewable);
        assert!(
            !site.endpoints[1].previewable,
            "an API isn't shown as a website"
        );
        assert!(site.endpoints[1].exposed);
        assert_eq!(site.frameworks, vec!["Vite", "Node.js", "npm", "React"]);
        assert_eq!(site.duplicate_services, vec!["Vite"]);
        assert_eq!(
            site.ram, 300,
            "falls back to member totals without grouping data"
        );
    }

    #[test]
    fn a_dev_servers_internal_ports_are_not_offered_as_pages() {
        let next = runtime(
            1,
            "Next.js",
            Kind::Web,
            r"D:\site",
            vec![3000, 53007, 53009],
        );
        let dev = DevSnapshot::default();
        let p = &build(&dev, &[&next], &[], &mut |_| Manifest::default())[0];
        let page: Vec<u16> = p
            .endpoints
            .iter()
            .filter(|e| e.previewable)
            .map(|e| e.port)
            .collect();
        assert_eq!(page, vec![3000]);
        assert_eq!(p.endpoints.len(), 3, "the other ports stay visible");
        assert!(
            is_page_port(50000, &[50000]),
            "a lone high port is still the page"
        );
    }

    #[test]
    fn a_member_identified_by_name_only_marks_the_project_partial() {
        let mut a = runtime(1, "Node.js", Kind::Runtime, r"D:\x", vec![8080]);
        a.confidence = Confidence::Low;
        let projects = build(&DevSnapshot::default(), &[&a], &[], &mut |_| {
            Manifest::default()
        });
        assert_eq!(projects[0].status, Status::Partial);
        assert_eq!(
            projects[0].name, "x",
            "folder name when the manifest has none"
        );
    }

    #[test]
    fn reads_this_repository_manifest() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let m = read_manifest(root);
        assert_eq!(m.name.as_deref(), Some("command-center"));
        assert!(m.uses.contains(&"React") && m.uses.contains(&"Tauri"));
    }
}
