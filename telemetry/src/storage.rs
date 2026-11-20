//! Folder size scanning, only ever for folders the user chose. Reads names and sizes, never file contents,
//! and has no code path that changes anything on disk.

use serde::Serialize;
use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::fs;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const FILE_ATTRIBUTE_OFFLINE: u32 = 0x1000;
const FILE_ATTRIBUTE_RECALL_ON_OPEN: u32 = 0x40000;
const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x400000;
const CLOUD_ONLY: u32 =
    FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_OPEN | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS;
const CLUSTER: u64 = 4096;
const TOP_N: usize = 40;
/// Folders nested deeper than this are counted as unreadable rather than risking the scan thread's stack.
const MAX_DEPTH: u32 = 2000;
const PROGRESS_EVERY: Duration = Duration::from_millis(250);

#[derive(Serialize, Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Entry {
    pub bytes: u64,
    pub path: String,
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct Report {
    pub roots: Vec<Entry>,
    pub bytes: u64,
    /// Estimated: sizes rounded up to the 4 KB cluster size. Compression isn't accounted for.
    pub on_disk_estimate: u64,
    pub files: u64,
    pub folders: u64,
    /// Entries that couldn't be read, including ones that vanished mid-scan. Any value means the totals are incomplete.
    pub denied: u64,
    /// Symlinks, junctions and mount points, never followed.
    pub links_skipped: u64,
    pub cloud_only_files: u64,
    pub cloud_only_bytes: u64,
    /// These overlap: node_modules inside a project counts toward both.
    pub categories: Vec<Entry>,
    pub largest_folders: Vec<Entry>,
    pub largest_files: Vec<Entry>,
    pub elapsed_ms: u64,
    pub cancelled: bool,
    pub invalid_roots: Vec<String>,
    /// Folders skipped because their name is on the ignore list in Settings.
    pub ignored: u64,
    /// Per-folder totals for the size cache. Kept out of the UI message; it can be large.
    #[serde(skip)]
    pub records: Vec<FolderRecord>,
}

/// A measured folder, totals including everything below it.
#[derive(Clone, Debug, PartialEq)]
pub struct FolderRecord {
    pub path: String,
    pub bytes: u64,
    pub files: u64,
    pub folders: u64,
    /// Newest modification time in the subtree, as Unix seconds.
    pub newest: i64,
    pub depth: u32,
}

/// Folders are cached when they're big enough to matter or close to the scan root.
const RECORD_MIN_BYTES: u64 = 1024 * 1024;
const RECORD_MAX_DEPTH: u32 = 2;
const MAX_RECORDS: usize = 200_000;

#[derive(Default, Clone, Copy)]
struct Sub {
    bytes: u64,
    files: u64,
    folders: u64,
    newest: i64,
}

fn unix_secs(t: std::io::Result<std::time::SystemTime>) -> i64 {
    t.ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Why an entry is left out of the totals.
enum Skip {
    /// Symlink, junction or mount point: its target is counted where it really lives.
    Link,
    /// Online-only placeholder: its content isn't on this disk and reading it would download it.
    Cloud,
}

/// Decided from the directory listing's own attributes. Other reparse points (hydrated cloud files, compressed
/// system files) hold real local data and are measured like ordinary entries.
fn skip_of(meta: &fs::Metadata) -> Option<Skip> {
    if meta.file_attributes() & CLOUD_ONLY != 0 {
        Some(Skip::Cloud)
    } else if meta.file_type().is_symlink() {
        Some(Skip::Link)
    } else {
        None
    }
}

/// A root must be a local folder that is neither a link nor a cloud placeholder. Network locations are refused
/// because walking them is slow and may fetch content.
fn root_problem(root: &Path) -> bool {
    use std::path::{Component, Prefix};
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    const DRIVE_REMOTE: u32 = 4;
    if !root.is_absolute() {
        return true;
    }
    if let Some(Component::Prefix(p)) = root.components().next() {
        match p.kind() {
            Prefix::UNC(..) | Prefix::VerbatimUNC(..) => return true,
            Prefix::Disk(d) | Prefix::VerbatimDisk(d) => {
                let w = [d as u16, b':' as u16, b'\\' as u16, 0];
                // SAFETY: `w` is a NUL-terminated wide string that outlives the call.
                if unsafe { GetDriveTypeW(w.as_ptr()) } == DRIVE_REMOTE {
                    return true;
                }
            }
            _ => {}
        }
    }
    match fs::symlink_metadata(root) {
        Ok(m) => !m.is_dir() || skip_of(&m).is_some(),
        Err(_) => true,
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Category {
    Projects,
    NodeModules,
    Python,
    Temp,
    Docker,
}

const CATEGORIES: [(Category, &str); 5] = [
    (Category::Projects, "Development projects"),
    (Category::NodeModules, "node_modules"),
    (Category::Python, "Python environments"),
    (Category::Temp, "Temporary files"),
    (Category::Docker, "Docker data"),
];

const PROJECT_MARKERS: [&str; 7] = [
    ".git",
    "package.json",
    "pyproject.toml",
    "Cargo.toml",
    "pom.xml",
    "build.gradle",
    "manage.py",
];

/// Windows locations with a fixed meaning. Passed in so tests stay independent of this PC.
#[derive(Default, Clone)]
pub struct KnownPlaces {
    pub temp: Vec<PathBuf>,
    pub docker: Vec<PathBuf>,
    /// Folder names the user chose to skip (compared without case).
    pub ignore: Vec<String>,
}

impl KnownPlaces {
    pub fn from_environment() -> Self {
        let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
        let mut temp: Vec<PathBuf> = env("TEMP").into_iter().collect();
        temp.extend(env("SystemRoot").map(|p| p.join("Temp")));
        let mut docker: Vec<PathBuf> = env("LOCALAPPDATA")
            .map(|p| p.join("Docker"))
            .into_iter()
            .collect();
        docker.extend(env("ProgramData").map(|p| p.join("DockerDesktop")));
        Self {
            temp,
            docker,
            ignore: Vec::new(),
        }
    }
}

fn same_path(a: &Path, b: &Path) -> bool {
    a.as_os_str().eq_ignore_ascii_case(b.as_os_str())
}

struct Top(BinaryHeap<Reverse<Entry>>);

impl Top {
    fn add(&mut self, bytes: u64, path: impl FnOnce() -> String) {
        if self.0.len() < TOP_N {
            self.0.push(Reverse(Entry {
                bytes,
                path: path(),
            }));
        } else if self.0.peek().is_some_and(|m| bytes > m.0.bytes) {
            self.0.pop();
            self.0.push(Reverse(Entry {
                bytes,
                path: path(),
            }));
        }
    }
    fn sorted(self) -> Vec<Entry> {
        let mut v: Vec<Entry> = self.0.into_iter().map(|r| r.0).collect();
        v.sort_by_key(|e| Reverse(e.bytes));
        v
    }
}

struct Scan<'a> {
    report: Report,
    folders: Top,
    files: Top,
    totals: [u64; CATEGORIES.len()],
    places: &'a KnownPlaces,
    cancel: &'a AtomicBool,
    last_progress: Instant,
    progress: &'a mut dyn FnMut(u64, u64, &Path),
}

fn index_of(c: Category) -> usize {
    CATEGORIES.iter().position(|(k, _)| *k == c).unwrap()
}

/// Which categories this folder starts, given the categories it is already inside.
fn starts(
    dir: &Path,
    has_venv_cfg: bool,
    has_marker: bool,
    places: &KnownPlaces,
    within: &[Category],
) -> Vec<Category> {
    let name = dir
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let mut found = Vec::new();
    let mut add = |c: Category| {
        if !within.contains(&c) {
            found.push(c);
        }
    };
    if name == "node_modules" {
        add(Category::NodeModules);
    }
    if name == "site-packages" || has_venv_cfg {
        add(Category::Python);
    }
    if places.temp.iter().any(|p| same_path(p, dir)) {
        add(Category::Temp);
    }
    if places.docker.iter().any(|p| same_path(p, dir)) {
        add(Category::Docker);
    }
    if has_marker {
        add(Category::Projects);
    }
    found
}

impl Scan<'_> {
    /// Returns the subtree's totals: logical bytes, files, folders and newest modification time.
    fn visit(&mut self, dir: &Path, within: &[Category], depth: u32) -> Sub {
        if self.cancel.load(Ordering::Relaxed) {
            self.report.cancelled = true;
            return Sub::default();
        }
        if depth >= MAX_DEPTH {
            self.report.denied += 1;
            return Sub::default();
        }
        let Ok(reader) = fs::read_dir(dir) else {
            self.report.denied += 1;
            return Sub::default();
        };
        self.report.folders += 1;
        let mut sub = Sub {
            folders: 1,
            ..Sub::default()
        };
        let mut total = 0u64;
        let (mut has_venv_cfg, mut has_marker) = (false, false);
        // Only subfolder names are kept, so a folder with millions of files stays cheap.
        let mut subdirs: Vec<std::ffi::OsString> = Vec::new();
        for entry in reader {
            if self.cancel.load(Ordering::Relaxed) {
                self.report.cancelled = true;
                break;
            }
            let Ok(entry) = entry else {
                self.report.denied += 1;
                break;
            };
            let name = entry.file_name();
            let lossy = name.to_string_lossy();
            has_venv_cfg |= lossy.eq_ignore_ascii_case("pyvenv.cfg");
            has_marker |= PROJECT_MARKERS
                .iter()
                .any(|m| lossy.eq_ignore_ascii_case(m));
            let Ok(meta) = entry.metadata() else {
                self.report.denied += 1;
                continue;
            };
            match skip_of(&meta) {
                Some(Skip::Cloud) if !meta.is_dir() => {
                    sub.newest = sub.newest.max(unix_secs(meta.modified()));
                    self.report.cloud_only_files += 1;
                    self.report.cloud_only_bytes += meta.len();
                    continue;
                }
                Some(_) => {
                    self.report.links_skipped += 1;
                    continue;
                }
                None => {}
            }
            if meta.is_dir() {
                if self
                    .places
                    .ignore
                    .iter()
                    .any(|n| lossy.eq_ignore_ascii_case(n))
                {
                    self.report.ignored += 1;
                } else {
                    subdirs.push(name.clone());
                }
                continue;
            }
            sub.newest = sub.newest.max(unix_secs(meta.modified()));
            // shortcut: hard links count once per name (spotting them needs a file handle per file), so heavily linked trees such as WinSxS overcount.
            let size = meta.len();
            total += size;
            sub.files += 1;
            self.report.files += 1;
            self.report.bytes += size;
            self.report.on_disk_estimate += size.div_ceil(CLUSTER) * CLUSTER;
            self.files
                .add(size, || dir.join(&name).to_string_lossy().into_owned());
        }
        let new = starts(dir, has_venv_cfg, has_marker, self.places, within);
        let mut inside = within.to_vec();
        inside.extend(&new);
        for name in subdirs {
            if self.cancel.load(Ordering::Relaxed) {
                self.report.cancelled = true;
                break;
            }
            let child = self.visit(&dir.join(name), &inside, depth + 1);
            total += child.bytes;
            sub.files += child.files;
            sub.folders += child.folders;
            sub.newest = sub.newest.max(child.newest);
        }
        sub.bytes = total;
        for c in new {
            self.totals[index_of(c)] += total;
        }
        self.folders
            .add(total, || dir.to_string_lossy().into_owned());
        if (total >= RECORD_MIN_BYTES || depth <= RECORD_MAX_DEPTH)
            && self.report.records.len() < MAX_RECORDS
            && !self.report.cancelled
        {
            self.report.records.push(FolderRecord {
                path: dir.to_string_lossy().into_owned(),
                bytes: total,
                files: sub.files,
                folders: sub.folders,
                newest: sub.newest,
                depth,
            });
        }
        if self.last_progress.elapsed() >= PROGRESS_EVERY {
            self.last_progress = Instant::now();
            (self.progress)(self.report.files, self.report.bytes, dir);
        }
        sub
    }
}

/// Drops roots that sit inside another chosen root, so nothing is counted twice.
fn distinct(roots: &[PathBuf]) -> Vec<PathBuf> {
    roots
        .iter()
        .filter(|r| {
            !roots.iter().any(|other| {
                !same_path(other, r)
                    && r.to_string_lossy()
                        .to_ascii_lowercase()
                        .starts_with(&format!(
                            "{}\\",
                            other
                                .to_string_lossy()
                                .trim_end_matches('\\')
                                .to_ascii_lowercase()
                        ))
            })
        })
        .cloned()
        .collect()
}

pub fn scan(
    roots: &[PathBuf],
    places: &KnownPlaces,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(u64, u64, &Path),
) -> Report {
    let started = Instant::now();
    let mut s = Scan {
        report: Report::default(),
        folders: Top(BinaryHeap::new()),
        files: Top(BinaryHeap::new()),
        totals: [0; CATEGORIES.len()],
        places,
        cancel,
        last_progress: Instant::now(),
        progress,
    };
    for root in distinct(roots) {
        if root_problem(&root) {
            s.report
                .invalid_roots
                .push(root.to_string_lossy().into_owned());
            continue;
        }
        let bytes = s.visit(&root, &[], 0).bytes;
        s.report.roots.push(Entry {
            bytes,
            path: root.to_string_lossy().into_owned(),
        });
    }
    let mut report = s.report;
    report.largest_folders = s.folders.sorted();
    report.largest_files = s.files.sorted();
    report.categories = CATEGORIES
        .iter()
        .zip(s.totals)
        .filter(|(_, bytes)| *bytes > 0)
        .map(|((_, name), bytes)| Entry {
            bytes,
            path: (*name).to_string(),
        })
        .collect();
    report.categories.sort_by_key(|e| Reverse(e.bytes));
    report.elapsed_ms = started.elapsed().as_millis() as u64;
    report
}

/// One entry of a folder listing. Folder sizes are not measured here; the caller fills them from the cache.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Item {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    /// File size. None for folders, links and cloud-only files.
    pub bytes: Option<u64>,
    pub modified: i64,
    pub link: bool,
    pub cloud_only: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct Listing {
    pub path: String,
    pub parent: Option<String>,
    pub items: Vec<Item>,
    pub denied: bool,
    /// Entries that couldn't be read individually.
    pub unreadable: u64,
    /// The folder has more entries than are listed here.
    pub truncated: bool,
}

const MAX_LISTING: usize = 20_000;

/// Reads one folder's direct entries: names, sizes and dates only. Never opens a file.
pub fn list_folder(dir: &Path) -> Listing {
    let mut listing = Listing {
        path: dir.to_string_lossy().into_owned(),
        parent: dir.parent().map(|p| p.to_string_lossy().into_owned()),
        ..Listing::default()
    };
    let Ok(mut reader) = fs::read_dir(dir) else {
        listing.denied = true;
        return listing;
    };
    for entry in reader.by_ref().take(MAX_LISTING) {
        let Ok(entry) = entry else {
            listing.unreadable += 1;
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            listing.unreadable += 1;
            continue;
        };
        let skip = skip_of(&meta);
        let cloud_only = matches!(skip, Some(Skip::Cloud));
        let link = matches!(skip, Some(Skip::Link));
        listing.items.push(Item {
            name: entry.file_name().to_string_lossy().into_owned(),
            path: entry.path().to_string_lossy().into_owned(),
            is_dir: meta.is_dir(),
            bytes: (!meta.is_dir() && !link && !cloud_only).then_some(meta.len()),
            modified: unix_secs(meta.modified()),
            link,
            cloud_only,
        });
    }
    listing.truncated = reader.next().is_some();
    listing
}

/// One name that matched a folder search. Only names and metadata are read, never file contents.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Found {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    /// File size. None for folders, links and cloud-only files.
    pub bytes: Option<u64>,
    pub modified: i64,
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct Search {
    pub root: String,
    pub query: String,
    pub found: Vec<Found>,
    /// Folders whose names were read.
    pub folders: u64,
    /// Folders Windows didn't allow reading: matches inside them can be missing.
    pub denied: u64,
    /// Folders skipped because their name is on the ignore list in Settings.
    pub ignored: u64,
    /// Links and online-only folders not entered.
    pub links_skipped: u64,
    /// More matches exist than were kept.
    pub truncated: bool,
    /// Stopped early, by the time limit or because a newer search replaced it.
    pub stopped: bool,
}

/// Every word of `query` must appear in the name, ignoring case.
fn name_matches(name: &str, words: &[String]) -> bool {
    let lower = name.to_lowercase();
    words.iter().all(|w| lower.contains(w.as_str()))
}

/// Finds files and folders under `root` whose names contain every word of `query`. Walks depth-first without
/// following links or entering online-only folders, skips ignored folder names, keeps at most `cap` matches,
/// and stops when `budget` runs out or `stop` says so. Only directory listings are read.
pub fn search_names(
    root: &Path,
    query: &str,
    ignore: &[String],
    cap: usize,
    budget: Duration,
    stop: &dyn Fn() -> bool,
) -> Search {
    let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    let mut out = Search {
        root: root.to_string_lossy().into_owned(),
        query: query.to_string(),
        ..Search::default()
    };
    if words.is_empty() {
        return out;
    }
    let deadline = Instant::now() + budget;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if out.folders.is_multiple_of(64) && (Instant::now() > deadline || stop()) {
            out.stopped = true;
            break;
        }
        let Ok(reader) = fs::read_dir(&dir) else {
            out.denied += 1;
            continue;
        };
        out.folders += 1;
        for entry in reader.flatten() {
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let name = entry.file_name().to_string_lossy().into_owned();
            let skip = skip_of(&meta);
            if name_matches(&name, &words) {
                if out.found.len() < cap {
                    out.found.push(Found {
                        path: entry.path().to_string_lossy().into_owned(),
                        is_dir: meta.is_dir(),
                        bytes: (!meta.is_dir() && skip.is_none()).then_some(meta.len()),
                        modified: unix_secs(meta.modified()),
                        name: name.clone(),
                    });
                } else {
                    out.truncated = true;
                }
            }
            if !meta.is_dir() {
                continue;
            }
            if skip.is_some() {
                out.links_skipped += 1;
            } else if ignore.iter().any(|n| name.eq_ignore_ascii_case(n)) {
                out.ignored += 1;
            } else {
                stack.push(entry.path());
            }
        }
    }
    out.found.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.path.len().cmp(&b.path.len()))
    });
    out
}

/// What a project's disk space is made of. Each byte is counted in exactly one part.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum Part {
    Source,
    Dependencies,
    Build,
    Cache,
    Logs,
    VersionControl,
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct Breakdown {
    pub root: String,
    pub bytes: u64,
    pub files: u64,
    pub parts: Vec<(Part, u64)>,
    /// The largest folders inside each non-source part, for drilling down.
    pub largest: Vec<Entry>,
    /// Entries that couldn't be read. Any value means the totals are incomplete.
    pub denied: u64,
    /// Folders skipped because their name is on the ignore list in Settings.
    pub ignored: u64,
    pub links_skipped: u64,
    pub elapsed_ms: u64,
    pub cancelled: bool,
}

const DEPENDENCY_DIRS: [&str; 4] = ["node_modules", ".venv", "venv", "vendor"];
const BUILD_DIRS: [&str; 7] = [
    "dist",
    "build",
    ".next",
    "out",
    ".nuxt",
    ".output",
    ".svelte-kit",
];
const CACHE_DIRS: [&str; 8] = [
    ".cache",
    ".turbo",
    ".parcel-cache",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".gradle",
    ".vite",
];

fn part_of_dir(name: &str, depth: u32, dir: &Path) -> Option<Part> {
    let n = name.to_ascii_lowercase();
    if DEPENDENCY_DIRS.contains(&n.as_str()) {
        return Some(Part::Dependencies);
    }
    if n == ".git" {
        return Some(Part::VersionControl);
    }
    if CACHE_DIRS.contains(&n.as_str()) {
        return Some(Part::Cache);
    }
    // Build folders only count at the project's top level, so a source folder called "build" stays source.
    // "target" is build output wherever a Cargo or Maven manifest sits beside it (e.g. src-tauri/target).
    if (depth == 0 && BUILD_DIRS.contains(&n.as_str()))
        || (n == "target" && (dir.join("Cargo.toml").is_file() || dir.join("pom.xml").is_file()))
    {
        return Some(Part::Build);
    }
    if n == "logs" || n == "log" {
        return Some(Part::Logs);
    }
    None
}

struct ProjectScan<'a> {
    totals: std::collections::HashMap<Part, u64>,
    largest: Top,
    b: Breakdown,
    cancel: &'a AtomicBool,
    ignore: &'a [String],
}

impl ProjectScan<'_> {
    fn visit(&mut self, dir: &Path, part: Part, depth: u32) -> u64 {
        if self.cancel.load(Ordering::Relaxed) {
            self.b.cancelled = true;
            return 0;
        }
        if depth >= MAX_DEPTH {
            self.b.denied += 1;
            return 0;
        }
        let Ok(reader) = fs::read_dir(dir) else {
            self.b.denied += 1;
            return 0;
        };
        let mut total = 0;
        for entry in reader {
            if self.cancel.load(Ordering::Relaxed) {
                self.b.cancelled = true;
                break;
            }
            let Ok(entry) = entry else {
                self.b.denied += 1;
                break;
            };
            let Ok(meta) = entry.metadata() else {
                self.b.denied += 1;
                continue;
            };
            if skip_of(&meta).is_some() {
                self.b.links_skipped += 1;
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if meta.is_dir() {
                if self.ignore.iter().any(|n| name.eq_ignore_ascii_case(n)) {
                    self.b.ignored += 1;
                    continue;
                }
                let child_part = if part == Part::Source {
                    part_of_dir(&name, depth, dir).unwrap_or(Part::Source)
                } else {
                    part
                };
                let bytes = self.visit(&entry.path(), child_part, depth + 1);
                if child_part != Part::Source && part == Part::Source {
                    self.largest
                        .add(bytes, || entry.path().to_string_lossy().into_owned());
                }
                total += bytes;
                continue;
            }
            let size = meta.len();
            let file_part = if part == Part::Source && name.to_ascii_lowercase().ends_with(".log") {
                Part::Logs
            } else {
                part
            };
            *self.totals.entry(file_part).or_default() += size;
            self.b.files += 1;
            total += size;
        }
        total
    }
}

/// Measures a project folder by part (logical file sizes). Reads names and sizes only, and follows no links.
pub fn project_breakdown(root: &Path, cancel: &AtomicBool) -> Breakdown {
    project_breakdown_ignoring(root, &[], cancel)
}

/// Same, skipping folders whose name is in `ignore` (compared without case), as the general scan does.
pub fn project_breakdown_ignoring(
    root: &Path,
    ignore: &[String],
    cancel: &AtomicBool,
) -> Breakdown {
    let started = Instant::now();
    let mut s = ProjectScan {
        totals: Default::default(),
        largest: Top(BinaryHeap::new()),
        b: Breakdown {
            root: root.to_string_lossy().into_owned(),
            ..Default::default()
        },
        cancel,
        ignore,
    };
    if root_problem(root) {
        // Nothing was measured, so say it is incomplete.
        s.b.denied = 1;
    } else {
        s.b.bytes = s.visit(root, Part::Source, 0);
    }
    let mut parts: Vec<(Part, u64)> = s.totals.into_iter().filter(|(_, b)| *b > 0).collect();
    parts.sort_by_key(|(_, b)| Reverse(*b));
    s.b.parts = parts;
    s.b.largest = s.largest.sorted().into_iter().take(12).collect();
    s.b.elapsed_ms = started.elapsed().as_millis() as u64;
    s.b
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use std::sync::atomic::AtomicU32;

    static NEXT: AtomicU32 = AtomicU32::new(0);

    struct Tree(PathBuf);
    impl Tree {
        fn new() -> Self {
            let n = NEXT.fetch_add(1, Ordering::SeqCst);
            let p = std::env::temp_dir().join(format!("cc-scan-test-{}-{n}", std::process::id()));
            fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        fn file(&self, rel: &str, size: usize) {
            let p = self.0.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, vec![0u8; size]).unwrap();
        }
    }
    impl Drop for Tree {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn run(t: &Tree) -> Report {
        scan(
            std::slice::from_ref(&t.0),
            &KnownPlaces::default(),
            &AtomicBool::new(false),
            &mut |_, _, _| {},
        )
    }

    fn category(r: &Report, name: &str) -> Option<u64> {
        r.categories
            .iter()
            .find(|e| e.path == name)
            .map(|e| e.bytes)
    }

    #[test]
    fn totals_match_the_files_created() {
        let t = Tree::new();
        t.file("a.bin", 1000);
        t.file("sub/deep/b.bin", 5000);
        let r = run(&t);
        assert_eq!((r.bytes, r.files, r.folders), (6000, 2, 3));
        assert_eq!(r.roots[0].bytes, 6000);
        assert_eq!(r.on_disk_estimate, 4096 + 8192);
        assert_eq!(r.largest_files[0].bytes, 5000);
        assert_eq!(r.largest_folders[0].bytes, 6000);
    }

    #[test]
    fn categories_overlap_but_never_double_count_themselves() {
        let t = Tree::new();
        t.file("app/package.json", 10);
        t.file("app/node_modules/x/index.js", 100);
        t.file("app/node_modules/x/node_modules/y/index.js", 200);
        t.file("env/pyvenv.cfg", 5);
        t.file("env/lib/mod.py", 50);
        let r = run(&t);
        assert_eq!(category(&r, "node_modules"), Some(300));
        assert_eq!(category(&r, "Development projects"), Some(310));
        assert_eq!(category(&r, "Python environments"), Some(55));
    }

    #[test]
    fn junctions_are_not_followed() {
        let t = Tree::new();
        t.file("real/big.bin", 9000);
        let status = Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(t.0.join("link"))
            .arg(t.0.join("real"))
            .stdout(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "junction created");
        let r = run(&t);
        assert_eq!(r.bytes, 9000, "the junction must not add a second copy");
        assert_eq!(r.links_skipped, 1);
    }

    fn junction(link: &Path, target: &Path) {
        let status = Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .stdout(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "junction created");
    }

    #[test]
    fn a_junction_or_network_path_is_refused_as_a_root() {
        let t = Tree::new();
        t.file("real/big.bin", 9000);
        junction(&t.0.join("link"), &t.0.join("real"));
        let roots = [t.0.join("link"), PathBuf::from(r"\\server\share\x")];
        let r = scan(
            &roots,
            &KnownPlaces::default(),
            &AtomicBool::new(false),
            &mut |_, _, _| {},
        );
        assert_eq!((r.bytes, r.roots.len(), r.invalid_roots.len()), (0, 0, 2));
        let b = project_breakdown(&t.0.join("link"), &AtomicBool::new(false));
        assert_eq!((b.bytes, b.denied), (0, 1), "unmeasured means incomplete");
    }

    #[test]
    fn paths_longer_than_max_path_are_measured() {
        let t = Tree::new();
        let deep = (0..14)
            .map(|i| format!("long-folder-name-{i:02}"))
            .collect::<Vec<_>>();
        let rel = format!("{}/leaf.bin", deep.join("/"));
        assert!(t.0.join(&rel).to_string_lossy().len() > 260);
        t.file(&rel, 123);
        let r = run(&t);
        assert_eq!((r.bytes, r.files, r.denied), (123, 1, 0));
    }

    #[test]
    fn search_finds_names_at_any_depth_and_skips_ignored_folders() {
        let dir = std::env::temp_dir().join(format!("cc-search-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("a").join("deep").join("Report Final")).unwrap();
        fs::create_dir_all(dir.join("node_modules").join("report-lib")).unwrap();
        fs::write(dir.join("a").join("deep").join("final-report.txt"), "x").unwrap();
        fs::write(dir.join("other.txt"), "x").unwrap();
        let ignore = vec!["node_modules".to_string()];
        let r = search_names(
            &dir,
            "REPORT final",
            &ignore,
            50,
            Duration::from_secs(10),
            &|| false,
        );
        let names: Vec<_> = r.found.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["Report Final", "final-report.txt"]);
        assert_eq!(r.found[1].bytes, Some(1));
        assert_eq!(r.ignored, 1);
        assert!(!r.truncated && !r.stopped);
        // The cap keeps the first matches and says more exist; a stop request ends the walk.
        let capped = search_names(&dir, "report", &[], 1, Duration::from_secs(10), &|| false);
        assert!(capped.truncated && capped.found.len() == 1);
        assert!(search_names(&dir, "report", &[], 50, Duration::from_secs(10), &|| true).stopped);
        assert!(
            search_names(&dir, "   ", &[], 50, Duration::from_secs(10), &|| false)
                .found
                .is_empty()
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn project_breakdown_honours_the_ignore_list_and_finds_nested_cargo_targets() {
        let t = Tree::new();
        t.file("app/src/main.rs", 10);
        t.file("app/Cargo.toml", 5);
        t.file("app/target/debug/x.bin", 700);
        t.file("node_modules/x.js", 300);
        t.file("keep.txt", 1);
        let ignore = vec!["NODE_MODULES".to_string()];
        let b = project_breakdown_ignoring(&t.0, &ignore, &AtomicBool::new(false));
        let get = |p: Part| b.parts.iter().find(|(x, _)| *x == p).map(|(_, v)| *v);
        assert_eq!(b.ignored, 1);
        assert_eq!(
            get(Part::Dependencies),
            None,
            "ignored folders are not measured"
        );
        assert_eq!(
            get(Part::Build),
            Some(700),
            "target beside a Cargo.toml is build output"
        );
        assert_eq!(get(Part::Source), Some(16));
        assert_eq!(b.bytes, 716);
    }

    #[test]
    fn known_places_are_categorised() {
        let t = Tree::new();
        t.file("cache/x.tmp", 70);
        let places = KnownPlaces {
            temp: vec![t.0.join("CACHE")],
            ..Default::default()
        };
        let r = scan(
            std::slice::from_ref(&t.0),
            &places,
            &AtomicBool::new(false),
            &mut |_, _, _| {},
        );
        assert_eq!(category(&r, "Temporary files"), Some(70));
    }

    #[test]
    fn nested_roots_are_counted_once_and_invalid_roots_reported() {
        let t = Tree::new();
        t.file("sub/a.bin", 100);
        let roots = [
            t.0.clone(),
            t.0.join("sub"),
            PathBuf::from(r"Z:\does\not\exist"),
            PathBuf::from("relative"),
        ];
        let r = scan(
            &roots,
            &KnownPlaces::default(),
            &AtomicBool::new(false),
            &mut |_, _, _| {},
        );
        assert_eq!(r.bytes, 100);
        assert_eq!(r.roots.len(), 1);
        assert_eq!(r.invalid_roots.len(), 2);
    }

    #[test]
    fn cancelling_stops_and_says_so() {
        let t = Tree::new();
        t.file("a.bin", 10);
        let r = scan(
            std::slice::from_ref(&t.0),
            &KnownPlaces::default(),
            &AtomicBool::new(true),
            &mut |_, _, _| {},
        );
        assert!(r.cancelled);
        assert_eq!(r.bytes, 0);
    }

    #[test]
    fn folder_records_hold_subtree_totals_and_nested_sizes_are_not_double_counted() {
        let t = Tree::new();
        t.file("a/x.bin", 100);
        t.file("a/b/y.bin", 200);
        t.file("c/z.bin", 50);
        let r = run(&t);
        let rec = |rel: &str| {
            let p =
                t.0.join(rel.replace('/', "\\"))
                    .to_string_lossy()
                    .into_owned();
            r.records.iter().find(|x| x.path == p).cloned().unwrap()
        };
        let root = r.records.iter().find(|x| x.depth == 0).unwrap();
        assert_eq!((root.bytes, root.files, root.folders), (350, 3, 4));
        assert_eq!(
            (rec("a").bytes, rec("a").files, rec("a").folders),
            (300, 2, 2)
        );
        assert_eq!(rec("a/b").bytes, 200);
        assert!(rec("a").newest > 0);
        assert_eq!(
            rec("a").bytes + rec("c").bytes,
            root.bytes,
            "children sum to the parent"
        );
    }

    #[test]
    fn ignored_folder_names_are_skipped_and_counted() {
        let t = Tree::new();
        t.file("keep/a.bin", 10);
        t.file(".git/objects/b.bin", 1000);
        let places = KnownPlaces {
            ignore: vec![".GIT".into()],
            ..Default::default()
        };
        let r = scan(
            std::slice::from_ref(&t.0),
            &places,
            &AtomicBool::new(false),
            &mut |_, _, _| {},
        );
        assert_eq!((r.bytes, r.ignored), (10, 1));
    }

    #[test]
    fn a_listing_shows_direct_entries_without_measuring_folders() {
        let t = Tree::new();
        t.file("f.txt", 12);
        t.file("sub/deep.bin", 999);
        let l = list_folder(&t.0);
        assert!(!l.denied);
        let f = l.items.iter().find(|i| i.name == "f.txt").unwrap();
        assert_eq!((f.is_dir, f.bytes), (false, Some(12)));
        let d = l.items.iter().find(|i| i.name == "sub").unwrap();
        assert_eq!((d.is_dir, d.bytes), (true, None));
        assert_eq!(l.items.len(), 2);
        assert!(list_folder(Path::new(r"Z:\missing")).denied);
    }

    #[test]
    fn project_breakdown_puts_each_byte_in_one_part() {
        let t = Tree::new();
        t.file("package.json", 10);
        t.file("src/app.ts", 90);
        t.file("src/build/helper.ts", 5);
        t.file("node_modules/x/index.js", 300);
        t.file("node_modules/x/.cache/c.bin", 7);
        t.file("dist/app.js", 40);
        t.file(".git/HEAD", 20);
        t.file(".turbo/cache.bin", 15);
        t.file("debug.log", 3);
        let b = project_breakdown(&t.0, &AtomicBool::new(false));
        let get = |p: Part| b.parts.iter().find(|(x, _)| *x == p).map(|(_, v)| *v);
        assert_eq!(
            get(Part::Source),
            Some(105),
            "a nested folder called build stays source"
        );
        assert_eq!(
            get(Part::Dependencies),
            Some(307),
            "caches inside dependencies stay dependencies"
        );
        assert_eq!(get(Part::Build), Some(40));
        assert_eq!(get(Part::VersionControl), Some(20));
        assert_eq!(get(Part::Cache), Some(15));
        assert_eq!(get(Part::Logs), Some(3));
        assert_eq!(b.bytes, b.parts.iter().map(|(_, v)| v).sum::<u64>());
        assert_eq!(b.files, 9);
    }

    #[test]
    fn scanning_changes_nothing() {
        let t = Tree::new();
        t.file("a.bin", 42);
        t.file("node_modules/b.js", 7);
        let before: Vec<_> = fs::read_dir(&t.0)
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        run(&t);
        let after: Vec<_> = fs::read_dir(&t.0)
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        assert_eq!(before.len(), after.len());
        assert_eq!(fs::read(t.0.join("a.bin")).unwrap().len(), 42);
    }
}
