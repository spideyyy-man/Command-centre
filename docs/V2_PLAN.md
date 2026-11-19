# Command Center v2: Findings and Plan

Companion to [ARCHITECTURE.md](ARCHITECTURE.md) (v1 design and measurements) and [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) (v1 results). This file holds the v2 baseline, the target design and the status of each v2 phase. Started 2026-11-10.

## Status

| Phase | Status |
|---|---|
| 0. Reconnaissance and baseline | Done |
| 1. Foundation, design system, navigation shell, 3D home | Done. 3D hall checked in the real app on this PC's GPU; 2D fallback checked where WebGL can't start |
| 2. Resource Manager (application identity) | Done. Grouping checked on real processes; close and force stop driven through the real window |
| 3. Dev Environment Manager | Done. Restart and stop driven through the real window on a throwaway project |
| 4. PC Overview | Done, on real data |
| 5. Preview engine and Storage Explorer | Done. Real thumbnail captured; iframe isolation tested in the real app |
| 6. Insights and History | Done. Schema v2 upgrade tested on a v1 database and run on this PC's real history |
| 7. Settings | Done. Every control is wired to backend or window behaviour |
| 8. Hardening and integration testing | Done for what this PC can show; see "Not verified" |

## 8. Real-app results (2026-11-10)

Run with `scripts/e2e.mjs`, `scripts/e2e-actions.mjs` and `scripts/measure.mjs` against the release build, with an isolated WebView2 profile.

- **All seven screens** rendered on live data with no JavaScript errors. Four running projects were found (command-center, project-os, @freellmapi/server, limra-school-website), with stacks taken from processes and manifests.
- **Actions, through the real window and its confirmations, on throwaway targets the test started:** graceful close of a test window ("Closed …", process gone); force stop of `ping` ("Ended 1 process"); restart of a test Node project (stopped with Ctrl+C, came back as a new process in a new terminal, port answering again); stop of the same project (port closed). Every action appeared in the audit log. The test acts only when the match is a single-process app it started.
- **Preview isolation:** a page in a preview iframe gets Tauri's helper object injected, but every call was refused by the permission check: `get_settings`, `open_folder` and a core command all returned "not allowed by ACL". The page couldn't read the app window either. Without the app manifest (finding D3) these calls would be allowed by default.
- **Thumbnails:** a real Vite site was captured in about 11 s with a throwaway Edge profile.
- **Own cost** (whole process tree including WebView2, 30 s each): 3D home 2.6% of total CPU and 239 MB private memory; PC overview 1.7% and 193 MB; Resource manager 1.6% and 202 MB. Backend 13 to 14 MB. v1 measured about 207 MB and 1.5 to 2.2%.

Fixed because real data showed them:
- Two Claude Code sessions showed as two apps because one ran from a file Claude Code's updater had renamed (`claude.exe.old.<stamp>`). Such files now count as the same program, so the sessions are two instances of one app.
- Same-named programs got identical hints; hints now grow until they differ.
- Windows tools were named by their shared product (mshta showed as "Internet Explorer"); in the Windows folders the file description is used.
- An HTML application's window was missed because it is owned by a hidden window; the window rule now matches the taskbar's.
- A tool server Claude Code started inside a project folder (Serena) was counted as that project's backend. A plain runtime now joins a project only when the script it runs lives in the project.
- Thumbnail captures shared one Edge profile, and a second capture failed while the first's helpers still held it. Each capture now gets its own profile.
- Searching by PID found nothing when the process belonged to a Windows program hidden by the view filter. A PID search now looks at every kind.
- Command Center now clears an inherited "ignore Ctrl+C" setting at start, so servers it restarts still respond to Ctrl+C in their window.

## 9. Not verified

- Docker, WSL and Spring Boot on real installs (none on this PC); detection is covered by command-line samples only.
- Sleep and resume, and network adapter changes, while v2 runs.
- A long stability run of v2 (v1 passed 75 minutes with the window open).
- A hung application window: the detection uses Windows' own `IsHungAppWindow` and is unit-tested for persistence, but no real hang was produced.
- Other hardware, other Windows builds, high-DPI and multi-monitor layouts.
- Code signing; the installer is unsigned.

## 10. Validation during the build

- Backend: 85 unit tests and 3 console tests pass, clippy with warnings denied is clean.
- App layer: 16 tests pass, including the v1 to v2 database upgrade with old data and old settings.
- Frontend: 18 tests pass (processes, gaps, treemap). Type check clean. Production build: main bundle 446 KB, the 3D hall a separate 579 KB chunk loaded only on the home screen.
- Application grouping on this PC (`probe --apps`): 490 processes formed 136 applications with private memory matching the process total exactly (5,507.3 MB both), so nothing is double counted. Chrome's 20 processes are one app; four different `claude.exe` programs are told apart by install path; 101 `svchost` processes, most of whose paths Windows hides, form one entry marked as matched by name.
- Ctrl+C to a console: a real program stopped within 5 s. When another program shares the console, nothing is sent and both keep running. Programs inherit "ignore Ctrl+C" from shells such as Git Bash; a server started that way doesn't stop on Ctrl+C, and the app reports it as still running and offers force stop.
- Found during the build and fixed: the gate hall rendered a white page when WebGL couldn't start (now falls back to the 2D grid); gate number keys only worked after a gate had focus; a nested paragraph in page headers.

## 1. Baseline (2026-11-10)

Commands, all run from the project root:

| Check | Command | Result |
|---|---|---|
| Frontend tests | `npm test` | 14 passed |
| Type check | `npx tsc --noEmit` | Clean |
| Backend tests | `cargo test -p telemetry` | 48 passed |
| App tests | `cargo test --release -p command-center --features tauri/custom-protocol` | 9 passed |
| Lint | `cargo clippy --workspace --all-targets -- -D warnings` | Clean at v1 |
| Release app | `npx tauri build --bundles nsis` | Builds; v1 installed for the current user |

The build shell needs `RUSTUP_HOME`, `CARGO_HOME` and `.account\tools\cargo\bin` on PATH (see IMPLEMENTATION_PLAN.md). Cargo runs with 2 jobs because the PC is short of memory.

## 2. What v1 has (kept)

| Area | v1 capability | Where |
|---|---|---|
| Telemetry | CPU (utility and time), per-core, memory, commit, GPU busiest engine, disk and network rates, thermal zones, volumes, with provenance on every value | `telemetry/src/{collector,pdh,system,gpu,thermal}.rs` |
| Processes | Handle-free snapshot of every process, per-process CPU, private memory, I/O, GPU, identity `(pid, create_time)` | `telemetry/src/process.rs` |
| Details | Image path, command line (redacted for display, never stored), working directory, project root | `telemetry/src/details.rs` |
| Ending a process | Identity re-check, protected names and PIDs, OS critical flag | `telemetry/src/control.rs` |
| Dev detection | Classification of Node, Python, Java, databases, Docker, WSL; ports; conflicts; duplicates; loopback probe | `telemetry/src/devenv.rs`, `sockets.rs` |
| Storage | Read-only scan of chosen folders, categories, largest folders and files, junctions not followed, cloud-only files not counted | `telemetry/src/storage.rs` |
| Rules | Sustained CPU and memory, low drive space, large apps, dev servers, factual text only | `telemetry/src/rules.rs` |
| History | SQLite, WAL, batched writes, 1-hour raw data plus 1-minute rollups, retention up to 90 days, alert log, settings | `src-tauri/src/history.rs` |
| Streaming | One collector thread, tiered sampling, Tauri Channel, process list and dev data only while a page needs them | `src-tauri/src/stream.rs` |
| UI | 8 pages, uPlot traces with a shared cursor, virtualised process table, mock data for browser-only layout work | `src/` |

## 3. Assessment

### Defects and debt found

| # | Finding | Effect | Fix in v2 |
|---|---|---|---|
| D1 | Apps are grouped by executable name | Four different `claude.exe` programs on this PC (Claude desktop, Claude Code CLI, the VS Code extension's binary, Claude desktop's embedded Claude Code) merge into one "app". Child helpers (cmd, node) appear as separate apps | Application identity layer (section 4) |
| D2 | `Server.start` and `Runtime.start` cross IPC as JSON numbers | FILETIME values lose precision in JavaScript. Harmless in v1 (no actions use them), fatal for v2 project actions | Send as text, as `ProcessRow.start` already does |
| D3 | Every custom command is callable from every webview | Harmless in v1, which loads only its own pages. An embedded dev-server preview could call `end_process` | Restrict commands with `AppManifest::commands` and grant them only to the main window's local origin, then test from an embedded page |
| D4 | History page offers at most 7 days although retention allows 90 | Stored data is unreachable | Range picker follows the retention setting |
| D5 | Refresh interval lives in browser storage, other settings in SQLite | Two sources of truth | All settings in one backend record |
| D6 | Insights carry text only | No link to the app or project concerned, no evidence | `subject` and `evidence` fields |
| D7 | The end-to-end and stability scripts lived in a temp folder that Windows cleaned | Not reproducible | Keep test harnesses in `scripts/` |
| D8 | Storage results are a flat one-off report | No folder hierarchy, nothing cached, no per-project view | Folder cache and hierarchical explorer |

### Performance risks for v2

- **3D home on integrated graphics.** Render only while Home is on screen, cap the frame rate, scale the pixel ratio, and stop when hidden. Measure GPU and CPU with the home open.
- **Live previews.** Each embedded page is a browser renderer (often 50–150 MB). Load on demand, cap simultaneous live previews, unload on leave.
- **Thumbnails.** Captured on demand by a short-lived headless Edge with an isolated profile (about 2–3 s and a brief memory spike), cached, never kept running.
- **Window enumeration and file metadata.** Windows are enumerated on the socket tier (every third sample). Version info is read once per executable path and cached.
- **Project storage.** Measured on demand or once per project, in the background, cached in SQLite.

## 4. Target design

### Information architecture

| v2 section | Built from v1 | New |
|---|---|---|
| Home (3D gate hub) | – | Six gates, camera transition, 2D fallback |
| PC Overview | Overview, Hardware, Network | Health summary, top applications, running projects, evidence-backed findings, quick actions. Hardware and connection details stay available as panels |
| Resource Manager | Processes | Applications and instances instead of executable names, sustained vs peak CPU, inspector with process tree and windows, graceful close then force stop. The v1 process table stays as the "All processes" view |
| Dev Environment Manager | Local servers | Project cards, components by role, previews, project actions. The v1 port table stays as the "Ports" view |
| Storage Explorer | Storage | Drive → folder → file navigation, cached folder sizes with scan time, treemap, per-project breakdown. The v1 scan report stays |
| Insights and History | History | Bottleneck summary, application history, events with evidence, ranges up to the retention limit |
| Settings | Settings | Eight categories, each control wired to behaviour, export, import and restore defaults |

### Application identity model

Each live process `(pid, create_time)` belongs to exactly one application, so totals never double count.

1. **Identity key:** the package family name when the process is packaged (confirmed), otherwise the full executable path, lowercased (confirmed).
2. **Display name:** the product name or file description from the executable's version information, then the file name. When two identities share a display name, a location hint is added from evidence, for example "Claude Code (VS Code extension)" from a `.vscode\extensions` path. Publisher comes from the file's version information and is labelled as file metadata, not a verified signature.
3. **Attribution of helpers:** shells, consoles and runtimes (cmd, PowerShell, conhost, OpenConsole, node, python, java, git and similar) have no identity of their own. Each is attributed to its nearest valid ancestor application, with confidence "inferred from parent process". A parent counts only if it started before the child, which guards against PID reuse.
4. **Development projects:** a runtime classified as a dev server, package-manager script or listening service, whose working directory resolves to a project root, is attributed with its descendants to that project, labelled "Project: name". MCP servers and other helpers that do not listen and are not dev tooling stay with the app that started them.
5. **Instances:** within an application, each top-most process of that identity starts an instance (for example each Claude Code session), labelled by window title or working-directory folder. Chrome and VS Code run one main process for many windows, so their windows are listed but memory can't be split per window, and the UI says so.
6. **Windows:** visible, unowned, uncloaked top-level windows from `EnumWindows`, with `IsHungAppWindow` for responsiveness. No browser tabs are claimed from process data.
7. **Totals:** application memory is the sum of private working sets (the v1 rule). CPU is the sum of process time shares. Sustained CPU is the mean over the last 60 seconds, peak is the maximum over the same window.

### Safe actions

| Action | Mechanism | Guard |
|---|---|---|
| Inspect | Read-only | – |
| Close gracefully | `WM_CLOSE` to the instance's visible top-level windows, then poll for exit up to the configured timeout | Identity of every target re-checked first. Reports "still running" honestly, for example when an app asks to save |
| Stop a console dev server | Ctrl+C delivered through the target's console, as if typed in its terminal | Only for verified project members. Serialised, because attaching to a console affects the whole app |
| Force stop | `TerminateProcess` on the verified members, children first | Separate confirmation, protected list (built-in plus user additions), OS critical flag, identity re-check, audit log |
| Restart a dev server | Read the live launcher's command line and folder at click time, stop it, start the same command in a new console window in the same folder | Confirmation shows the redacted command and folder. The command is never stored |
| Open folder, terminal, URL | `explorer`, Windows Terminal (fallback cmd), default browser | Absolute local directories only (no network paths). URLs only for loopback hosts and the allowed list |

### Preview engine

- **Thumbnails:** a headless Edge capture of the project's loopback URL with an isolated temporary profile, cached per project and port, refreshed on request or at the configured interval while Dev Environments is open. Off switch in Settings.
- **Interactive preview:** a sandboxed `<iframe>` restricted by CSP `frame-src` to loopback origins, loaded only when opened, with a cap on how many stay live. Embedded pages get no Tauri commands (finding D3). If a page refuses to be framed, or embedding is off, it opens in the default browser.
- **Backend-only services** show service status (probe result, port, framework), never a web view.

### Storage model

- **Folder cache (SQLite):** one row per measured folder with size, file and folder counts, newest modification time and scan time. Pruned to folders of at least 1 MB, or within two levels of a scan root, so it stays bounded.
- **Navigation** lists a folder's direct entries live (one directory read). Child folder sizes come from the cache with their scan time, or show as not measured, with a button to measure that subtree.
- **Project breakdown:** source, dependencies (`node_modules`, `.venv`, `venv`), build output (`dist`, `build`, `.next`, `out`, `target`), caches (`.cache`, `.turbo`, `.parcel-cache`, `__pycache__`, `.pytest_cache`, `.gradle`), logs (`logs` folders and `*.log` files). Cached with its time.
- **Visual:** a squarified treemap of the current folder's children. A 3D folder model was considered and rejected: occlusion and perspective make sizes hard to compare, which conflicts with accurate measurement.

### Database changes (schema version 2)

Backward compatible additions only, applied in one transaction with `user_version` 1 → 2, and tested on a v1 file:

- `app_minute`: new `cpu` column (NULL for v1 rows).
- `events`: new `subject` and `evidence` columns (NULL for v1 rows).
- New tables: `audit` (actions taken), `projects_seen` (for stopped projects), `folder_cache`, `project_storage`.
- Settings stay one JSON record. New fields have defaults, so a v1 record loads unchanged.

### IPC surface

All commands are restricted to the main window through the app manifest. Every input is validated in Rust: PIDs paired with start times, paths absolute, local and existing, URLs loopback-only, numbers clamped, list sizes capped.

## 5. Acceptance criteria per phase

The user's master prompt (section 14) is the acceptance list. For each phase, the items checked here are run on real data from this PC wherever possible. Fixture-only checks are labelled as such.

## 6. Decisions

- **three.js directly, not React Three Fiber.** One scene with six gates doesn't need a React reconciler. Fewer dependencies, and the scene can be fully disposed when Home closes.
- **Headless Edge for thumbnails.** It is already on Windows 11, needs no new runtime, and runs only when asked.
- **iframe for interactive previews, not a second native webview.** Tauri's multi-webview support is still marked unstable. The iframe is safe once commands are restricted, which is tested directly.
- **Treemap, not a 3D folder model** (see storage model).

## 11. Audit of 2026-11-19

A multi-agent audit fixed about 60 defects, including a GPU adapter mismatch that left every GPU value empty on this PC, PID-reuse windows in process termination and details, a UNC path bypass, and project storage ignoring the ignore list. See [IMPROVEMENT_AUDIT.md](IMPROVEMENT_AUDIT.md), [IMPROVEMENT_BACKLOG.md](IMPROVEMENT_BACKLOG.md) and [EXECUTION_REPORT.md](EXECUTION_REPORT.md). On 2026-11-20 the release build passed e2e, the action tests and the measurement run (see EXECUTION_REPORT.md), confirming the capability works without `core:default`. App history is now keyed by application identity (schema v3). The limitations in section 9 and CLAUDE.md section 13 are unchanged, except that project storage now applies the ignore list (fixture-tested only).
