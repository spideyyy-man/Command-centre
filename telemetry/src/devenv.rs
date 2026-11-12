//! Maps listening ports and developer runtimes to services and projects.
//! A port with no recognised signature stays "Unknown service": nothing here guesses from the port number.

use crate::details;
use crate::process::ProcessSample;
use crate::sockets::{BindScope, SocketTable};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::path::Path;
use std::time::{Duration, Instant};

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Web,
    Database,
    Runtime,
    Container,
    System,
    Tool,
    Unknown,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Confidence {
    High,
    Medium,
    Low,
    None,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Class {
    pub service: &'static str,
    pub kind: Kind,
    pub confidence: Confidence,
}

const fn class(service: &'static str, kind: Kind, confidence: Confidence) -> Class {
    Class {
        service,
        kind,
        confidence,
    }
}

const NODE_RULES: [(&str, &str); 14] = [
    ("vite", "Vite"),
    ("react-scripts", "React dev server"),
    ("next dev", "Next.js"),
    ("next start", "Next.js"),
    ("next-server", "Next.js"),
    ("next\\dist", "Next.js"),
    ("next/dist", "Next.js"),
    ("nuxt", "Nuxt"),
    ("astro", "Astro"),
    ("webpack", "Webpack dev server"),
    ("storybook", "Storybook"),
    ("nest", "NestJS"),
    ("http-server", "Node static server"),
    ("expo", "Expo"),
];

const PYTHON_RULES: [(&str, &str); 10] = [
    ("fastapi", "FastAPI"),
    ("flask", "Flask"),
    ("manage.py runserver", "Django"),
    ("django", "Django"),
    ("uvicorn", "Uvicorn"),
    ("gunicorn", "Gunicorn"),
    ("streamlit", "Streamlit"),
    ("gradio", "Gradio"),
    ("jupyter", "Jupyter"),
    ("http.server", "Python static server"),
];

const JAVA_RULES: [(&str, &str); 6] = [
    ("spring-boot", "Spring Boot"),
    ("org.springframework", "Spring Boot"),
    ("springframework.boot", "Spring Boot"),
    ("catalina", "Apache Tomcat"),
    ("tomcat", "Apache Tomcat"),
    ("kafka", "Apache Kafka"),
];

const DATABASES: [(&str, &str); 11] = [
    ("mysqld.exe", "MySQL"),
    ("mariadbd.exe", "MariaDB"),
    ("postgres.exe", "PostgreSQL"),
    ("mongod.exe", "MongoDB"),
    ("redis-server.exe", "Redis"),
    ("memurai.exe", "Memurai (Redis)"),
    ("sqlservr.exe", "SQL Server"),
    ("influxd.exe", "InfluxDB"),
    ("clickhouse.exe", "ClickHouse"),
    ("cockroach.exe", "CockroachDB"),
    ("oracle.exe", "Oracle Database"),
];

const WINDOWS_SERVICES: [(&str, &str); 7] = [
    ("system", "Windows networking (kernel)"),
    ("svchost.exe", "Windows service"),
    ("lsass.exe", "Windows security service"),
    ("services.exe", "Windows service manager"),
    ("wininit.exe", "Windows startup service"),
    ("spoolsv.exe", "Print spooler"),
    ("mqsvc.exe", "Message Queuing"),
];

/// Classifies from the process name and command line only.
pub fn classify(name: &str, command: Option<&str>) -> Class {
    let name = name.to_ascii_lowercase();
    let cmd = command.unwrap_or("").to_ascii_lowercase();
    let in_cmd = |rules: &[(&str, &'static str)]| {
        rules
            .iter()
            .find(|(needle, _)| cmd.contains(needle))
            .map(|(_, s)| *s)
    };

    if let Some((_, service)) = DATABASES.iter().find(|(n, _)| *n == name) {
        return class(service, Kind::Database, Confidence::High);
    }
    if let Some((_, service)) = WINDOWS_SERVICES.iter().find(|(n, _)| *n == name) {
        return class(service, Kind::System, Confidence::High);
    }
    if name.starts_with("com.docker") || name.starts_with("docker") {
        return class("Docker", Kind::Container, Confidence::High);
    }
    if name.starts_with("wsl") || name.starts_with("vmmem") {
        return class("WSL", Kind::Container, Confidence::High);
    }
    match name.as_str() {
        "node.exe" | "bun.exe" | "deno.exe" => {
            if cmd.contains("npm-cli.js") {
                return class("npm", Kind::Tool, Confidence::High);
            }
            if cmd.contains("pnpm") {
                return class("pnpm", Kind::Tool, Confidence::High);
            }
            if cmd.contains("yarn") {
                return class("Yarn", Kind::Tool, Confidence::High);
            }
            if let Some(s) = in_cmd(&NODE_RULES) {
                return class(s, Kind::Web, Confidence::High);
            }
            let runtime = match name.as_str() {
                "bun.exe" => "Bun",
                "deno.exe" => "Deno",
                _ => "Node.js",
            };
            class(runtime, Kind::Runtime, confidence_of(command))
        }
        "python.exe" | "pythonw.exe" | "py.exe" => match in_cmd(&PYTHON_RULES) {
            Some(s) => class(s, Kind::Web, Confidence::High),
            None => class("Python", Kind::Runtime, confidence_of(command)),
        },
        "java.exe" | "javaw.exe" => match in_cmd(&JAVA_RULES) {
            Some(s) => class(s, Kind::Web, Confidence::High),
            None => class("Java application", Kind::Runtime, confidence_of(command)),
        },
        "code.exe" => class("VS Code", Kind::Tool, Confidence::High),
        _ => class("Unknown service", Kind::Unknown, Confidence::None),
    }
}

fn confidence_of(command: Option<&str>) -> Confidence {
    if command.is_some() {
        Confidence::Medium
    } else {
        Confidence::Low
    }
}

/// Runtimes shown even when they are not listening on anything.
pub fn is_dev_process(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    matches!(
        n.as_str(),
        "node.exe"
            | "bun.exe"
            | "deno.exe"
            | "python.exe"
            | "pythonw.exe"
            | "py.exe"
            | "java.exe"
            | "javaw.exe"
    ) || DATABASES.iter().any(|(d, _)| *d == n)
        || n.starts_with("com.docker")
        || n.starts_with("docker")
        || n.starts_with("wsl")
        || n.starts_with("vmmem")
}

#[derive(Clone)]
struct Info {
    class: Class,
    project: Option<String>,
    local_script: bool,
}

/// Splits a Windows command line into arguments, keeping quoted sections together.
fn arguments(command: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    for c in command.chars() {
        match c {
            '"' => quoted = !quoted,
            c if c.is_whitespace() && !quoted => {
                if !current.is_empty() {
                    out.push(std::mem::take(&mut current));
                }
            }
            c => current.push(c),
        }
    }
    if !current.is_empty() {
        out.push(current);
    }
    out
}

/// Whether the program the runtime runs lives in the project: the first argument after the interpreter
/// that isn't an option is a relative path (resolved from the working folder) or a path under `root`.
/// `python -m module` and `-c code` run nothing from the project folder, so they don't count.
pub fn script_in(command: &str, root: &Path) -> bool {
    let root = root
        .to_string_lossy()
        .trim_end_matches('\\')
        .to_ascii_lowercase();
    for arg in arguments(command).iter().skip(1) {
        if arg == "-m" || arg == "-c" || arg == "-e" || arg == "--eval" {
            return false;
        }
        if arg.starts_with('-') {
            continue;
        }
        let p = Path::new(arg);
        if p.is_relative() && !arg.starts_with('\\') {
            return true;
        }
        let lower = arg.to_ascii_lowercase();
        return lower == root || lower.starts_with(&format!("{root}\\"));
    }
    false
}

/// FILETIME start times exceed what a JavaScript number holds exactly, so they cross to the UI as text.
pub fn as_text<S: serde::Serializer>(v: &i64, s: S) -> Result<S::Ok, S::Error> {
    s.serialize_str(&v.to_string())
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Server {
    pub port: u16,
    pub binds: Vec<String>,
    pub scope: BindScope,
    pub pid: u64,
    #[serde(serialize_with = "as_text")]
    pub start: i64,
    pub process: String,
    pub service: &'static str,
    pub kind: Kind,
    pub confidence: Confidence,
    pub project: Option<String>,
    pub cpu: Option<f64>,
    pub ram: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Runtime {
    pub pid: u64,
    #[serde(serialize_with = "as_text")]
    pub start: i64,
    pub process: String,
    pub service: &'static str,
    pub kind: Kind,
    pub confidence: Confidence,
    pub project: Option<String>,
    pub ports: Vec<u16>,
    pub cpu: Option<f64>,
    pub ram: u64,
    /// The process that started it has exited.
    pub orphan: bool,
    /// The script it runs is inside its project folder (see `script_in`).
    pub local_script: bool,
}

impl Runtime {
    /// Whether this process is part of a project's development environment rather than a tool's helper.
    /// Dev servers, package-manager scripts and databases count. A plain runtime counts only when it listens
    /// and runs a script from the project folder: an agent's or editor's tool server can sit in a project
    /// folder and listen without being part of the project.
    pub fn is_project_member(&self) -> bool {
        self.project.is_some()
            && (matches!(self.kind, Kind::Web | Kind::Tool | Kind::Database)
                || (!self.ports.is_empty() && self.local_script))
    }

    pub fn family(&self) -> Family {
        let n = self.process.to_ascii_lowercase();
        match self.kind {
            Kind::Database => Family::Databases,
            Kind::Container => Family::Containers,
            _ if n.starts_with("python") || n == "py.exe" => Family::Python,
            _ if n.starts_with("java") => Family::Java,
            _ => Family::Node,
        }
    }
}

/// Groups of runtimes the user can switch detection off for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Family {
    Node,
    Python,
    Java,
    Databases,
    Containers,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Conflict {
    pub port: u16,
    pub pids: Vec<u64>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Duplicate {
    pub service: &'static str,
    pub project: String,
    pub ports: Vec<u16>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct DevSnapshot {
    pub servers: Vec<Server>,
    pub runtimes: Vec<Runtime>,
    pub conflicts: Vec<Conflict>,
    pub duplicates: Vec<Duplicate>,
}

fn overlap(a: IpAddr, b: IpAddr) -> bool {
    a.is_ipv4() == b.is_ipv4() && (a == b || a.is_unspecified() || b.is_unspecified())
}

/// Two different processes on one port only conflict when their addresses overlap.
pub fn find_conflicts(binds: &[(IpAddr, u16, u64)]) -> Vec<Conflict> {
    let mut by_port: HashMap<u16, Vec<(IpAddr, u64)>> = HashMap::new();
    for (ip, port, pid) in binds {
        by_port.entry(*port).or_default().push((*ip, *pid));
    }
    let mut out = Vec::new();
    for (port, list) in by_port {
        let mut pids = HashSet::new();
        for (i, (ip_a, pid_a)) in list.iter().enumerate() {
            for (ip_b, pid_b) in &list[i + 1..] {
                if pid_a != pid_b && overlap(*ip_a, *ip_b) {
                    pids.insert(*pid_a);
                    pids.insert(*pid_b);
                }
            }
        }
        if !pids.is_empty() {
            let mut pids: Vec<u64> = pids.into_iter().collect();
            pids.sort_unstable();
            out.push(Conflict { port, pids });
        }
    }
    out.sort_by_key(|c| c.port);
    out
}

/// The same kind of web server running more than once for one project.
pub fn find_duplicates(servers: &[Server]) -> Vec<Duplicate> {
    type Instances = (HashSet<u64>, Vec<u16>);
    let mut groups: HashMap<(&'static str, &str), Instances> = HashMap::new();
    for s in servers.iter().filter(|s| s.kind == Kind::Web) {
        if let Some(project) = &s.project {
            let g = groups.entry((s.service, project)).or_default();
            g.0.insert(s.pid);
            g.1.push(s.port);
        }
    }
    let mut out: Vec<Duplicate> = groups
        .into_iter()
        .filter(|(_, (pids, _))| pids.len() > 1)
        .map(|((service, project), (_, mut ports))| {
            ports.sort_unstable();
            ports.dedup();
            Duplicate {
                service,
                project: project.to_string(),
                ports,
            }
        })
        .collect();
    out.sort_by(|a, b| a.project.cmp(&b.project));
    out
}

/// Looks each process up once. Raw command lines are dropped straight after classifying.
#[derive(Default)]
pub struct Tracker {
    cache: HashMap<(u64, i64), Info>,
}

impl Tracker {
    fn info(&mut self, p: &ProcessSample) -> Info {
        self.cache
            .entry((p.pid, p.create_time))
            .or_insert_with(|| {
                let pid = p.pid as u32;
                let command = details::command_line(pid);
                let class = classify(&p.name, command.as_deref());
                let root = details::working_dir(pid)
                    .and_then(|cwd| details::project_root(Path::new(&cwd)));
                let local_script = match (&command, &root) {
                    (Some(c), Some(r)) => script_in(c, r),
                    _ => false,
                };
                let project = root.map(|r| r.to_string_lossy().into_owned());
                Info {
                    class,
                    project,
                    local_script,
                }
            })
            .clone()
    }

    pub fn snapshot(&mut self, table: &SocketTable, rows: &[ProcessSample]) -> DevSnapshot {
        let live: HashSet<(u64, i64)> = rows.iter().map(|r| (r.pid, r.create_time)).collect();
        self.cache.retain(|k, _| live.contains(k));
        let by_pid: HashMap<u64, &ProcessSample> = rows.iter().map(|r| (r.pid, r)).collect();

        let mut grouped: HashMap<(u64, u16), Vec<&crate::sockets::Listener>> = HashMap::new();
        for l in &table.listeners {
            grouped.entry((l.pid as u64, l.port)).or_default().push(l);
        }
        let mut ports_of: HashMap<u64, Vec<u16>> = HashMap::new();
        let mut servers = Vec::with_capacity(grouped.len());
        for ((pid, port), listeners) in grouped {
            ports_of.entry(pid).or_default().push(port);
            let Some(p) = by_pid.get(&pid) else { continue };
            let info = self.info(p);
            let scope = if listeners
                .iter()
                .any(|l| l.scope == BindScope::AllInterfaces)
            {
                BindScope::AllInterfaces
            } else if listeners
                .iter()
                .any(|l| l.scope == BindScope::SpecificAddress)
            {
                BindScope::SpecificAddress
            } else {
                BindScope::Loopback
            };
            servers.push(Server {
                port,
                binds: listeners.iter().map(|l| l.ip.to_string()).collect(),
                scope,
                pid,
                start: p.create_time,
                process: p.name.clone(),
                service: info.class.service,
                kind: info.class.kind,
                confidence: info.class.confidence,
                project: info.project,
                cpu: p.cpu_pct.value,
                ram: p.private_ws,
            });
        }
        servers.sort_by_key(|s| (s.port, s.pid));

        let mut runtimes = Vec::new();
        for p in rows.iter().filter(|p| is_dev_process(&p.name)) {
            let info = self.info(p);
            let mut ports = ports_of.get(&p.pid).cloned().unwrap_or_default();
            ports.sort_unstable();
            runtimes.push(Runtime {
                pid: p.pid,
                start: p.create_time,
                process: p.name.clone(),
                service: info.class.service,
                kind: info.class.kind,
                confidence: info.class.confidence,
                project: info.project,
                ports,
                cpu: p.cpu_pct.value,
                ram: p.private_ws,
                orphan: p.parent_pid.is_none(),
                local_script: info.local_script,
            });
        }
        runtimes.sort_by_key(|r| std::cmp::Reverse(r.ram));

        let binds: Vec<(IpAddr, u16, u64)> = table
            .listeners
            .iter()
            .map(|l| (l.ip, l.port, l.pid as u64))
            .collect();
        let conflicts = find_conflicts(&binds);
        let duplicates = find_duplicates(&servers);
        DevSnapshot {
            servers,
            runtimes,
            conflicts,
            duplicates,
        }
    }
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ProbeState {
    Responding,
    Accepting,
    NoConnection,
    NoHttpResponse,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ProbeResult {
    pub port: u16,
    pub state: ProbeState,
    pub ms: u32,
}

const CONNECT_TIMEOUT: Duration = Duration::from_millis(800);
const READ_TIMEOUT: Duration = Duration::from_millis(1500);

/// Checks one port on this computer only. Web servers also get an HTTP HEAD request.
pub fn probe_loopback(port: u16, http: bool) -> ProbeResult {
    let started = Instant::now();
    let done = |state| ProbeResult {
        port,
        state,
        ms: started.elapsed().as_millis() as u32,
    };
    let v4 = SocketAddr::from(([127, 0, 0, 1], port));
    let v6 = SocketAddr::from(([0u16, 0, 0, 0, 0, 0, 0, 1], port));
    let stream = TcpStream::connect_timeout(&v4, CONNECT_TIMEOUT)
        .or_else(|_| TcpStream::connect_timeout(&v6, CONNECT_TIMEOUT));
    let Ok(mut stream) = stream else {
        return done(ProbeState::NoConnection);
    };
    if !http {
        return done(ProbeState::Accepting);
    }
    let _ = stream.set_read_timeout(Some(READ_TIMEOUT));
    let _ = stream.set_write_timeout(Some(READ_TIMEOUT));
    if stream
        .write_all(b"HEAD / HTTP/1.0\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        .is_err()
    {
        return done(ProbeState::NoHttpResponse);
    }
    let mut first = [0u8; 5];
    match stream.read_exact(&mut first) {
        Ok(()) if &first == b"HTTP/" => done(ProbeState::Responding),
        _ => done(ProbeState::NoHttpResponse),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn service(name: &str, cmd: &str) -> &'static str {
        classify(name, Some(cmd)).service
    }

    #[test]
    fn recognises_node_frameworks() {
        assert_eq!(
            service(
                "node.exe",
                r"node C:\a\node_modules\vite\bin\vite.js --port 5173"
            ),
            "Vite"
        );
        assert_eq!(
            service("node.exe", r"node node_modules\next\dist\bin\next dev"),
            "Next.js"
        );
        assert_eq!(
            service(
                "node.exe",
                r"node node_modules\react-scripts\scripts\start.js"
            ),
            "React dev server"
        );
    }

    #[test]
    fn package_managers_are_tools_even_when_running_a_framework_script() {
        let c = classify("node.exe", Some(r"node C:\n\npm-cli.js run vite"));
        assert_eq!((c.service, c.kind), ("npm", Kind::Tool));
    }

    #[test]
    fn recognises_python_and_java_frameworks() {
        assert_eq!(
            service("python.exe", "python manage.py runserver"),
            "Django"
        );
        assert_eq!(service("python.exe", "python -m flask run"), "Flask");
        assert_eq!(service("python.exe", "uvicorn fastapi_app:app"), "FastAPI");
        assert_eq!(
            service(
                "java.exe",
                "java -jar app.jar org.springframework.boot.loader.JarLauncher"
            ),
            "Spring Boot"
        );
    }

    #[test]
    fn databases_and_windows_services_come_from_the_name() {
        assert_eq!(service("mysqld.exe", ""), "MySQL");
        assert_eq!(classify("svchost.exe", None).kind, Kind::System);
        assert_eq!(service("com.docker.backend.exe", ""), "Docker");
    }

    #[test]
    fn plain_runtime_without_a_known_framework_is_not_called_a_web_server() {
        assert_eq!(
            classify("node.exe", Some("node script.js")).kind,
            Kind::Runtime
        );
        assert_eq!(classify("python.exe", None).confidence, Confidence::Low);
    }

    #[test]
    fn a_script_counts_as_local_only_from_the_project_folder() {
        let root = Path::new(r"D:\work\site");
        assert!(script_in("node server.js", root));
        assert!(script_in(
            r#""C:\nodejs\node.exe" --inspect D:\work\site\src\api.js"#,
            root
        ));
        assert!(script_in(r"python manage.py runserver", root));
        assert!(
            !script_in(r"python -m serena start-mcp-server", root),
            "a module from elsewhere"
        );
        assert!(!script_in(
            r"C:\uv\python.exe C:\Users\me\AppData\Local\uv\tools\serena\server.py",
            root
        ));
        assert!(
            !script_in(r"node D:\work\site-other\x.js", root),
            "a sibling folder with a shared prefix"
        );
        assert!(!script_in("node", root), "no script at all");
    }

    #[test]
    fn unknown_programs_stay_unknown() {
        let c = classify("AnyDesk.exe", Some("anydesk --service"));
        assert_eq!(
            (c.service, c.kind, c.confidence),
            ("Unknown service", Kind::Unknown, Confidence::None)
        );
    }

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn conflicts_need_overlapping_addresses_and_different_processes() {
        assert_eq!(
            find_conflicts(&[(ip("0.0.0.0"), 3000, 1), (ip("127.0.0.1"), 3000, 2)]),
            vec![Conflict {
                port: 3000,
                pids: vec![1, 2]
            }]
        );
        assert!(
            find_conflicts(&[(ip("127.0.0.1"), 3000, 1), (ip("192.168.1.5"), 3000, 2)]).is_empty()
        );
        assert!(
            find_conflicts(&[(ip("0.0.0.0"), 3000, 1), (ip("::"), 3000, 1)]).is_empty(),
            "dual-stack in one process is normal"
        );
        assert!(
            find_conflicts(&[(ip("0.0.0.0"), 3000, 1), (ip("::"), 3000, 2)]).is_empty(),
            "IPv4 and IPv6 do not collide"
        );
    }

    fn server(
        port: u16,
        pid: u64,
        service: &'static str,
        kind: Kind,
        project: Option<&str>,
    ) -> Server {
        Server {
            port,
            binds: vec![],
            scope: BindScope::Loopback,
            pid,
            start: 1,
            process: "node.exe".into(),
            service,
            kind,
            confidence: Confidence::High,
            project: project.map(Into::into),
            cpu: None,
            ram: 0,
        }
    }

    #[test]
    fn duplicates_are_same_service_same_project_different_process() {
        let d = find_duplicates(&[
            server(5173, 1, "Vite", Kind::Web, Some("C:/a")),
            server(5174, 2, "Vite", Kind::Web, Some("C:/a")),
        ]);
        assert_eq!(d[0].ports, vec![5173, 5174]);
        assert!(find_duplicates(&[
            server(5173, 1, "Vite", Kind::Web, Some("C:/a")),
            server(5174, 2, "Vite", Kind::Web, Some("C:/b"))
        ])
        .is_empty());
        assert!(find_duplicates(&[
            server(5173, 1, "Vite", Kind::Web, Some("C:/a")),
            server(5174, 1, "Vite", Kind::Web, Some("C:/a"))
        ])
        .is_empty());
        assert!(find_duplicates(&[
            server(3306, 1, "MySQL", Kind::Database, Some("C:/a")),
            server(3307, 2, "MySQL", Kind::Database, Some("C:/a"))
        ])
        .is_empty());
    }

    #[test]
    fn probe_reports_each_state() {
        let closed = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        assert_eq!(
            probe_loopback(closed, false).state,
            ProbeState::NoConnection
        );

        let silent = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = silent.local_addr().unwrap().port();
        assert_eq!(probe_loopback(port, false).state, ProbeState::Accepting);
        assert_eq!(probe_loopback(port, true).state, ProbeState::NoHttpResponse);

        let web = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = web.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let (mut s, _) = web.accept().unwrap();
            let mut buf = [0u8; 256];
            let _ = s.read(&mut buf);
            let _ = s.write_all(b"HTTP/1.0 200 OK\r\n\r\n");
        });
        assert_eq!(probe_loopback(port, true).state, ProbeState::Responding);
    }
}
