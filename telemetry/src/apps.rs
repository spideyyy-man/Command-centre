//! Application identity: which application or development project each process belongs to.
//!
//! Every live process is assigned to exactly one owner, so application totals never double count.
//! Identity comes from evidence in this order: package family (confirmed), executable path (confirmed),
//! process name when the path is unreadable. Shells, consoles and runtimes have no identity of their own
//! and are attributed to the nearest ancestor application (inferred). See docs/V2_PLAN.md section 4.

use crate::desktop::Window;
use crate::fileinfo::FileInfo;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};

/// How an owner was established for a process.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Basis {
    /// Confirmed: the process runs inside this app's package.
    Package,
    /// Confirmed: same executable file.
    Path,
    /// Weak: the path couldn't be read, so only the name matched.
    Name,
    /// Inferred: started, directly or through shells, by a process of this application.
    Parent,
    /// Inferred: a development server or script whose working folder is inside this project.
    Project,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AppKind {
    App,
    System,
    Project,
}

/// Programs that run on behalf of whoever started them.
const HELPERS: [&str; 28] = [
    "cmd.exe",
    "powershell.exe",
    "pwsh.exe",
    "conhost.exe",
    "openconsole.exe",
    "node.exe",
    "bun.exe",
    "deno.exe",
    "python.exe",
    "pythonw.exe",
    "py.exe",
    "java.exe",
    "javaw.exe",
    "git.exe",
    "git-remote-https.exe",
    "bash.exe",
    "sh.exe",
    "rg.exe",
    "esbuild.exe",
    "uv.exe",
    "cargo.exe",
    "rustc.exe",
    "dotnet.exe",
    "msedgewebview2.exe",
    "crashpad_handler.exe",
    "chrome_crashpad_handler.exe",
    "wsl.exe",
    "wslhost.exe",
];

/// System launchers start other programs for the user but don't own them.
const LAUNCHERS: [&str; 11] = [
    "explorer.exe",
    "svchost.exe",
    "services.exe",
    "sihost.exe",
    "winlogon.exe",
    "wininit.exe",
    "smss.exe",
    "userinit.exe",
    "runtimebroker.exe",
    "taskhostw.exe",
    "dllhost.exe",
];

pub fn is_helper(name: &str) -> bool {
    HELPERS.contains(&name.to_ascii_lowercase().as_str())
}

fn is_launcher(name: &str) -> bool {
    LAUNCHERS.contains(&name.to_ascii_lowercase().as_str())
}

/// One process as the grouping needs it.
#[derive(Clone, Debug)]
pub struct Proc<'a> {
    pub pid: u64,
    pub start: i64,
    /// Already validated: None when the parent exited or its PID was reused.
    pub parent: Option<u64>,
    pub name: &'a str,
    pub path: Option<&'a str>,
    pub package: Option<&'a str>,
    /// Set when this process is itself a dev server or project script for this project root.
    pub project: Option<&'a str>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Assignment {
    pub key: String,
    pub basis: Basis,
    /// Index of the top-most process of the same owner above this one: the instance it belongs to.
    pub instance_root: usize,
}

pub fn project_key(root: &str) -> String {
    format!("project:{}", root.to_ascii_lowercase())
}

/// The process's own identity, ignoring who started it.
pub fn identity_of(p: &Proc) -> (String, Basis) {
    if let Some(family) = p.package {
        return (
            format!("pkg:{}", family.to_ascii_lowercase()),
            Basis::Package,
        );
    }
    match p.path {
        Some(path) if !path.is_empty() => (format!("path:{}", program_path(path)), Basis::Path),
        _ => (format!("name:{}", p.name.to_ascii_lowercase()), Basis::Name),
    }
}

/// The program file a path stands for, lowercased. Self-updating programs (Claude Code, for one) rename
/// the running file to `name.exe.old.<stamp>` while installing the new one, so a session started before
/// the update runs from that renamed file. It is still the same program in the same place.
fn program_path(path: &str) -> String {
    let lower = path.to_ascii_lowercase();
    match lower.find(".exe.old") {
        Some(i) => lower[..i + 4].to_string(),
        None => lower,
    }
}

/// Assigns every process to one owner. With `group_helpers` off, helpers keep their own identity.
pub fn assign(procs: &[Proc], group_helpers: bool) -> Vec<Assignment> {
    let by_pid: HashMap<u64, usize> = procs.iter().enumerate().map(|(i, p)| (p.pid, i)).collect();
    let parent_of = |i: usize| procs[i].parent.and_then(|pp| by_pid.get(&pp).copied());

    // Owners that come from the process itself.
    let own: Vec<Option<(String, Basis)>> = procs
        .iter()
        .map(|p| {
            if let Some(root) = p.project {
                Some((project_key(root), Basis::Project))
            } else if group_helpers && is_helper(p.name) {
                None
            } else {
                Some(identity_of(p))
            }
        })
        .collect();

    let mut owner: Vec<(String, Basis)> = Vec::with_capacity(procs.len());
    for (i, p) in procs.iter().enumerate() {
        if let Some(o) = &own[i] {
            owner.push(o.clone());
            continue;
        }
        // A helper: walk up to the nearest process that owns its children.
        let mut found = None;
        let mut cursor = parent_of(i);
        for _ in 0..64 {
            let Some(j) = cursor else { break };
            if let Some((key, basis)) = &own[j] {
                if *basis == Basis::Project {
                    found = Some((key.clone(), Basis::Project));
                } else if !is_launcher(procs[j].name) {
                    found = Some((key.clone(), Basis::Parent));
                }
                break;
            }
            cursor = parent_of(j);
        }
        owner.push(found.unwrap_or_else(|| identity_of(p)));
    }

    merge_name_only(procs, &mut owner);

    // Instance root: the top-most ancestor with the same owner.
    let mut root: Vec<Option<usize>> = vec![None; procs.len()];
    for i in 0..procs.len() {
        let mut chain = vec![i];
        let mut top = i;
        while let Some(j) = parent_of(top) {
            if owner[j].0 != owner[i].0 || chain.len() > 64 {
                break;
            }
            if let Some(r) = root[j] {
                top = r;
                break;
            }
            chain.push(j);
            top = j;
        }
        let top = root[top].unwrap_or(top);
        for c in chain {
            root[c] = Some(top);
        }
    }

    owner
        .into_iter()
        .zip(root)
        .map(|((key, basis), r)| Assignment {
            key,
            basis,
            instance_root: r.unwrap_or(0),
        })
        .collect()
}

/// Processes whose path Windows won't reveal (other accounts' services, for example) join the one readable
/// identity with the same file name, keeping `Basis::Name` so the UI shows they matched by name only.
/// When no readable identity, or more than one, has that file name, they stay on their own.
fn merge_name_only(procs: &[Proc], owner: &mut [(String, Basis)]) {
    let mut by_file: HashMap<String, Option<String>> = HashMap::new();
    for (key, _) in owner.iter().filter(|(k, _)| k.starts_with("path:")) {
        let file = key.rsplit('\\').next().unwrap_or(key).to_string();
        by_file
            .entry(file)
            .and_modify(|existing| {
                if existing.as_deref() != Some(key.as_str()) {
                    *existing = None;
                }
            })
            .or_insert_with(|| Some(key.clone()));
    }
    for (i, (key, basis)) in owner.iter_mut().enumerate() {
        if *basis != Basis::Name {
            continue;
        }
        let file = procs[i].name.to_ascii_lowercase();
        if let Some(Some(target)) = by_file.get(&file) {
            *key = target.clone();
        }
    }
}

/// Path rules for programs that share one executable name but are different products.
/// Each rule is evidence from the install location, so names derived from it are shown as inferred.
const KNOWN_PATHS: [(&str, &str); 3] = [
    (
        r"\.vscode\extensions\anthropic.claude-code",
        "Claude Code (VS Code extension)",
    ),
    (
        r"\appdata\roaming\claude\claude-code\",
        "Claude Code (Claude desktop)",
    ),
    (r"\.local\bin\claude.exe", "Claude Code"),
];

/// The product name a path rule gives, if any. Names from these rules are shown as inferred.
pub fn known_path_name(path: &str) -> Option<&'static str> {
    let lower = path.to_ascii_lowercase();
    KNOWN_PATHS
        .iter()
        .find(|(p, _)| lower.contains(p))
        .map(|(_, n)| *n)
}

fn usable_product(s: &str) -> bool {
    !s.to_ascii_lowercase().contains("operating system")
}

/// A readable name from file metadata, falling back to the file name.
pub fn display_name(path: Option<&str>, info: &FileInfo, process_name: &str) -> String {
    if let Some(name) = path.and_then(known_path_name) {
        return name.to_string();
    }
    // Windows' own tools carry a shared product name ("Internet Explorer" for mshta, for example), so in the
    // Windows folders the file description says more about what the program is.
    let in_windows = path.is_some_and(|p| {
        let p = p.to_ascii_lowercase();
        p.contains(r"\windows\system32\") || p.contains(r"\windows\syswow64\")
    });
    let product = info.product.as_deref().filter(|p| usable_product(p));
    let description = info.description.as_deref();
    let preferred = if in_windows {
        description.or(product)
    } else {
        product.or(description)
    };
    preferred.map(str::to_string).unwrap_or_else(|| {
        process_name
            .strip_suffix(".exe")
            .or_else(|| process_name.strip_suffix(".EXE"))
            .unwrap_or(process_name)
            .to_string()
    })
}

/// Hints that tell apart programs sharing one display name: for each, the shortest end of its folder path
/// that differs from all the others (one folder, then two, and so on). Packaged apps are called Store apps.
/// Folder names like `bin` or a version number say little on their own, so the hint starts one level up.
pub fn distinguishing_hints(items: &[(Option<&str>, Option<&str>)]) -> Vec<Option<String>> {
    let dirs: Vec<Option<Vec<&str>>> = items
        .iter()
        .map(|(path, _)| {
            path.map(|p| {
                let mut parts: Vec<&str> = p.split('\\').filter(|s| !s.is_empty()).collect();
                parts.pop();
                parts
            })
        })
        .collect();
    let generic = |d: &str| {
        matches!(
            d.to_ascii_lowercase().as_str(),
            "bin" | "app" | "application"
        ) || d.chars().next().is_some_and(|c| c.is_ascii_digit())
    };
    let hint = |i: usize, depth: usize| -> Option<String> {
        if items[i].1.is_some() {
            return Some("Store app".into());
        }
        let d = dirs[i].as_ref()?;
        let mut take = depth.min(d.len());
        if take == 1 && d.last().is_some_and(|x| generic(x)) {
            take = 2.min(d.len());
        }
        Some(d[d.len() - take..].join("\\"))
    };
    let longest = dirs
        .iter()
        .flatten()
        .map(Vec::len)
        .max()
        .unwrap_or(1)
        .max(1);
    for depth in 1..=longest {
        let hints: Vec<Option<String>> = (0..items.len()).map(|i| hint(i, depth)).collect();
        let mut seen = std::collections::HashSet::new();
        if hints
            .iter()
            .flatten()
            .all(|h| seen.insert(h.to_ascii_lowercase()))
        {
            return hints;
        }
    }
    (0..items.len()).map(|i| hint(i, longest)).collect()
}

pub fn kind_of(key: &str, path: Option<&str>, system_root: &str) -> AppKind {
    if key.starts_with("project:") {
        return AppKind::Project;
    }
    let root = system_root.trim_end_matches('\\').to_ascii_lowercase();
    match path {
        Some(p) => {
            let p = p.to_ascii_lowercase();
            let system = ["system32", "syswow64", "winsxs", "systemapps", "servicing"]
                .iter()
                .any(|d| p.starts_with(&format!("{root}\\{d}\\")));
            if system {
                AppKind::System
            } else {
                AppKind::App
            }
        }
        // Unreadable paths belong to protected or other users' processes, which are system in practice.
        None => AppKind::System,
    }
}

/// Sustained and peak CPU per application over a sliding window.
pub struct CpuHistory {
    window_secs: f64,
    samples: HashMap<String, VecDeque<(f64, f64)>>,
}

impl Default for CpuHistory {
    fn default() -> Self {
        Self {
            window_secs: 60.0,
            samples: HashMap::new(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct CpuStats {
    /// Mean over the window. None until at least half the window has been observed.
    pub sustained: Option<f64>,
    pub peak: Option<f64>,
    pub seconds: f64,
}

impl CpuHistory {
    /// Records one reading per owner at time `t` (seconds) and forgets owners that have gone.
    pub fn update(&mut self, t: f64, readings: &[(String, f64)]) {
        let live: std::collections::HashSet<&str> =
            readings.iter().map(|(k, _)| k.as_str()).collect();
        self.samples.retain(|k, _| live.contains(k.as_str()));
        for (key, cpu) in readings {
            let q = self.samples.entry(key.clone()).or_default();
            q.push_back((t, *cpu));
            while q.front().is_some_and(|(s, _)| t - s > self.window_secs) {
                q.pop_front();
            }
        }
    }

    pub fn stats(&self, key: &str) -> CpuStats {
        let Some(q) = self.samples.get(key).filter(|q| !q.is_empty()) else {
            return CpuStats::default();
        };
        let seconds = q.back().unwrap().0 - q.front().unwrap().0;
        let peak = q.iter().map(|(_, c)| *c).fold(f64::MIN, f64::max);
        // Each reading is the average over the time since the previous one, so weight it by that time:
        // ticks come at different spacings (slower while hidden, or after the interval setting changes).
        let weighted: f64 = q
            .iter()
            .zip(q.iter().skip(1))
            .map(|((t0, _), (t1, c))| c * (t1 - t0))
            .sum();
        CpuStats {
            sustained: (seconds >= self.window_secs / 2.0).then(|| weighted / seconds),
            peak: Some(peak),
            seconds,
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Member {
    pub pid: u64,
    /// Text, because FILETIME values exceed what a JavaScript number holds exactly.
    pub start: String,
    pub basis: Basis,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Instance {
    pub id: String,
    pub label: Option<String>,
    pub ram: u64,
    pub cpu: Option<f64>,
    pub members: Vec<Member>,
    pub windows: Vec<Window>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct App {
    pub key: String,
    pub name: String,
    pub kind: AppKind,
    /// How the application itself was identified (package, path or name only).
    pub basis: Basis,
    /// True when the name comes from a path rule or location hint rather than the file's own metadata.
    pub name_inferred: bool,
    pub path: Option<String>,
    /// From the executable's version information. Not signature-verified.
    pub publisher: Option<String>,
    pub package: Option<String>,
    pub project: Option<String>,
    /// Sum of private working sets of the members. Shared memory is not included.
    pub ram: u64,
    pub cpu: Option<f64>,
    pub cpu_sustained: Option<f64>,
    pub cpu_peak: Option<f64>,
    pub process_count: usize,
    /// Members attributed through their parent process rather than their own identity.
    pub inferred_members: usize,
    pub hung: bool,
    /// Listed in Settings as excluded: kept out of rankings and findings, still shown on request.
    pub excluded: bool,
    pub instances: Vec<Instance>,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p<'a>(pid: u64, parent: Option<u64>, name: &'a str, path: Option<&'a str>) -> Proc<'a> {
        Proc {
            pid,
            start: pid as i64,
            parent,
            name,
            path,
            package: None,
            project: None,
        }
    }

    const CHROME: &str = r"C:\Program Files\Google\Chrome\Application\chrome.exe";
    const CODE: &str = r"C:\Users\u\AppData\Local\Programs\Microsoft VS Code\Code.exe";
    const CLI: &str = r"C:\Users\u\.local\bin\claude.exe";
    const EXT: &str = r"c:\Users\u\.vscode\extensions\anthropic.claude-code-2.1.319-win32-x64\resources\native-binary\claude.exe";

    #[test]
    fn processes_of_one_executable_form_one_app_and_one_instance() {
        let procs = [
            p(1, None, "explorer.exe", Some(r"C:\Windows\explorer.exe")),
            p(10, Some(1), "chrome.exe", Some(CHROME)),
            p(11, Some(10), "chrome.exe", Some(CHROME)),
            p(12, Some(10), "chrome.exe", Some(CHROME)),
        ];
        let a = assign(&procs, true);
        assert_eq!(a[1].key, a[3].key);
        assert_eq!(a[1].basis, Basis::Path);
        assert!(
            a[1..].iter().all(|x| x.instance_root == 1),
            "one instance rooted at the main process"
        );
    }

    #[test]
    fn same_name_different_programs_stay_apart() {
        let procs = [
            p(20, None, "claude.exe", Some(CLI)),
            p(21, None, "claude.exe", Some(EXT)),
        ];
        let a = assign(&procs, true);
        assert_ne!(a[0].key, a[1].key);
        assert_eq!(
            display_name(Some(CLI), &FileInfo::default(), "claude.exe"),
            "Claude Code"
        );
        assert_eq!(
            display_name(Some(EXT), &FileInfo::default(), "claude.exe"),
            "Claude Code (VS Code extension)"
        );
    }

    #[test]
    fn helpers_belong_to_the_app_that_started_them_through_shells() {
        let procs = [
            p(20, None, "claude.exe", Some(CLI)),
            p(
                30,
                Some(20),
                "cmd.exe",
                Some(r"C:\Windows\System32\cmd.exe"),
            ),
            p(
                31,
                Some(30),
                "node.exe",
                Some(r"C:\Program Files\nodejs\node.exe"),
            ),
            p(
                32,
                Some(31),
                "conhost.exe",
                Some(r"C:\Windows\System32\conhost.exe"),
            ),
        ];
        let a = assign(&procs, true);
        for (i, x) in a.iter().enumerate().skip(1) {
            assert_eq!(x.key, a[0].key, "process {i}");
            assert_eq!(x.basis, Basis::Parent);
            assert_eq!(x.instance_root, 0);
        }
    }

    #[test]
    fn a_helper_started_by_the_shell_or_a_service_is_its_own_app() {
        let procs = [
            p(1, None, "explorer.exe", Some(r"C:\Windows\explorer.exe")),
            p(2, Some(1), "cmd.exe", Some(r"C:\Windows\System32\cmd.exe")),
            p(
                3,
                None,
                "node.exe",
                Some(r"C:\Program Files\nodejs\node.exe"),
            ),
        ];
        let a = assign(&procs, true);
        assert!(a[1].key.ends_with(r"\system32\cmd.exe"));
        assert_eq!(a[1].basis, Basis::Path);
        assert_eq!(
            a[2].basis,
            Basis::Path,
            "an orphaned helper keeps its own identity"
        );
    }

    #[test]
    fn dev_servers_and_their_children_belong_to_the_project() {
        let root = r"D:\work\site";
        let mut procs = vec![
            p(40, None, "Code.exe", Some(CODE)),
            p(
                41,
                Some(40),
                "cmd.exe",
                Some(r"C:\Windows\System32\cmd.exe"),
            ),
            p(42, Some(41), "node.exe", Some(r"C:\nodejs\node.exe")),
            p(43, Some(42), "node.exe", Some(r"C:\nodejs\node.exe")),
            p(
                44,
                Some(43),
                "esbuild.exe",
                Some(r"D:\work\site\node_modules\esbuild.exe"),
            ),
            // An MCP-style helper in the same folder that isn't a dev server stays with the editor.
            p(45, Some(40), "node.exe", Some(r"C:\nodejs\node.exe")),
        ];
        procs[2].project = Some(root);
        procs[3].project = Some(root);
        let a = assign(&procs, true);
        let project = project_key(root);
        assert_eq!(a[1].key, a[0].key, "the shell belongs to the editor");
        assert_eq!(a[1].basis, Basis::Parent);
        for (i, x) in a.iter().enumerate().take(5).skip(2) {
            assert_eq!(x.key, project, "process {i}");
            assert_eq!(x.basis, Basis::Project);
            assert_eq!(x.instance_root, 2, "rooted at the npm launcher");
        }
        assert_eq!(a[5].key, a[0].key);
    }

    #[test]
    fn separate_sessions_are_separate_instances() {
        let procs = [
            p(
                50,
                None,
                "WindowsTerminal.exe",
                Some(r"C:\WT\WindowsTerminal.exe"),
            ),
            p(51, Some(50), "cmd.exe", None),
            p(52, Some(51), "claude.exe", Some(CLI)),
            p(53, Some(50), "cmd.exe", None),
            p(54, Some(53), "claude.exe", Some(CLI)),
        ];
        let a = assign(&procs, true);
        assert_eq!(a[2].key, a[4].key);
        assert_ne!(a[2].instance_root, a[4].instance_root);
        assert_eq!(a[1].key, a[0].key, "shells belong to the terminal");
    }

    #[test]
    fn a_session_running_from_an_updaters_renamed_file_is_the_same_program() {
        let old = r"C:\Users\u\.local\bin\claude.exe.old.1794287019205.5636";
        let procs = [
            p(1, None, "claude.exe", Some(CLI)),
            p(2, None, "claude.exe", Some(old)),
        ];
        let a = assign(&procs, true);
        assert_eq!(a[0].key, a[1].key);
        assert_ne!(a[0].instance_root, a[1].instance_root, "still two sessions");
    }

    #[test]
    fn a_reused_parent_pid_is_not_followed() {
        // The process tracker already drops a parent that started after the child, leaving None.
        let procs = [
            p(20, None, "claude.exe", Some(CLI)),
            p(60, None, "node.exe", Some(r"C:\n\node.exe")),
        ];
        let a = assign(&procs, true);
        assert_ne!(a[1].key, a[0].key);
    }

    #[test]
    fn unreadable_paths_join_the_one_readable_program_with_that_file_name() {
        let svchost = r"C:\Windows\System32\svchost.exe";
        let procs = [
            p(1, None, "svchost.exe", Some(svchost)),
            p(2, None, "svchost.exe", None),
            p(3, None, "MsMpEng.exe", None),
        ];
        let a = assign(&procs, true);
        assert_eq!(a[1].key, a[0].key);
        assert_eq!(a[1].basis, Basis::Name, "still marked as matched by name");
        assert_eq!(
            a[2].key, "name:msmpeng.exe",
            "no readable twin, so it stays apart"
        );
        // Two different readable programs with the same file name: don't guess between them.
        let two = [
            p(1, None, "claude.exe", Some(CLI)),
            p(2, None, "claude.exe", Some(EXT)),
            p(3, None, "claude.exe", None),
        ];
        assert_eq!(assign(&two, true)[2].key, "name:claude.exe");
    }

    #[test]
    fn without_grouping_helpers_keep_their_own_identity() {
        let procs = [
            p(20, None, "claude.exe", Some(CLI)),
            p(
                30,
                Some(20),
                "cmd.exe",
                Some(r"C:\Windows\System32\cmd.exe"),
            ),
        ];
        let a = assign(&procs, false);
        assert_ne!(a[1].key, a[0].key);
        assert_eq!(a[1].basis, Basis::Path);
    }

    #[test]
    fn packages_win_over_paths_and_unreadable_paths_fall_back_to_names() {
        let mut x = p(
            1,
            None,
            "claude.exe",
            Some(r"C:\Program Files\WindowsApps\Claude_1\app\claude.exe"),
        );
        x.package = Some("Claude_pzs8sxrjxfjjc");
        assert_eq!(
            identity_of(&x),
            ("pkg:claude_pzs8sxrjxfjjc".into(), Basis::Package)
        );
        let y = p(2, None, "MsMpEng.exe", None);
        assert_eq!(identity_of(&y), ("name:msmpeng.exe".into(), Basis::Name));
    }

    #[test]
    fn names_prefer_product_then_description_then_file_name() {
        let info = FileInfo {
            product: Some("Microsoft® Windows® Operating System".into()),
            description: Some("Host Process for Windows Services".into()),
            company: Some("Microsoft Corporation".into()),
        };
        assert_eq!(
            display_name(None, &info, "svchost.exe"),
            "Host Process for Windows Services"
        );
        let chrome = FileInfo {
            product: Some("Google Chrome".into()),
            ..Default::default()
        };
        assert_eq!(
            display_name(Some(CHROME), &chrome, "chrome.exe"),
            "Google Chrome"
        );
        assert_eq!(display_name(None, &FileInfo::default(), "tool.exe"), "tool");
        let mshta = FileInfo {
            product: Some("Internet Explorer".into()),
            description: Some("Microsoft (R) HTML Application host".into()),
            company: Some("Microsoft Corporation".into()),
        };
        assert_eq!(
            display_name(Some(r"C:\Windows\System32\mshta.exe"), &mshta, "mshta.exe"),
            "Microsoft (R) HTML Application host",
            "Windows tools are named by what the file is, not the shared product"
        );
    }

    #[test]
    fn hints_grow_until_same_named_programs_differ() {
        let a = r"C:\Users\me\.local\bin\claude.exe";
        let b = r"D:\work\.account\.local\bin\claude.exe";
        let h = distinguishing_hints(&[(Some(a), None), (Some(b), None)]);
        assert_eq!(
            h,
            vec![
                Some(r"me\.local\bin".into()),
                Some(r".account\.local\bin".into())
            ]
        );
        let h = distinguishing_hints(&[(Some(CODE), None), (Some(CLI), None)]);
        assert_eq!(
            h,
            vec![Some("Microsoft VS Code".into()), Some(r".local\bin".into())],
            "generic folder names start one level up"
        );
        let h = distinguishing_hints(&[(Some(CODE), Some("pkg")), (Some(CODE), None)]);
        assert_eq!(h[0].as_deref(), Some("Store app"));
    }

    #[test]
    fn system_kind_comes_from_the_windows_folder() {
        let root = r"C:\Windows";
        assert_eq!(
            kind_of("path:x", Some(r"C:\Windows\System32\svchost.exe"), root),
            AppKind::System
        );
        assert_eq!(
            kind_of("path:x", Some(r"C:\Windows\explorer.exe"), root),
            AppKind::App
        );
        assert_eq!(kind_of("path:x", Some(CHROME), root), AppKind::App);
        assert_eq!(kind_of("name:x", None, root), AppKind::System);
        assert_eq!(kind_of("project:d:\\a", None, root), AppKind::Project);
    }

    #[test]
    fn sustained_cpu_weights_readings_by_the_time_they_cover() {
        let mut h = CpuHistory::default();
        // 100% for the 10 s up to t=10, then 0% for the 30 s up to t=40: 25% over 40 s, not the 33% a plain mean gives.
        for (t, c) in [(0.0, 0.0), (10.0, 100.0), (40.0, 0.0)] {
            h.update(t, &[("a".into(), c)]);
        }
        assert_eq!(h.stats("a").sustained, Some(25.0));
    }

    #[test]
    fn sustained_cpu_needs_half_the_window_and_peaks_are_kept() {
        let mut h = CpuHistory::default();
        h.update(0.0, &[("a".into(), 10.0)]);
        h.update(10.0, &[("a".into(), 50.0)]);
        let s = h.stats("a");
        assert_eq!(s.sustained, None, "only 10 s observed");
        assert_eq!(s.peak, Some(50.0));
        for t in 2..=8 {
            h.update(t as f64 * 10.0, &[("a".into(), 10.0)]);
        }
        let s = h.stats("a");
        assert!(s.sustained.is_some());
        assert_eq!(s.peak, Some(10.0), "the 50% reading left the 60 s window");
        h.update(90.0, &[]);
        assert_eq!(
            h.stats("a"),
            CpuStats::default(),
            "gone owners are forgotten"
        );
    }
}
