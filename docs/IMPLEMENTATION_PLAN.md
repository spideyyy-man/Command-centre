# System Command Center: Phased Implementation Plan

Companion to [ARCHITECTURE.md](ARCHITECTURE.md). Each phase ends with: decisions explained, working functionality, a test against real data on this PC, limitations reported, and docs updated. A phase is not complete until its exit checks pass, and a failed check is reported rather than worked around.

| Phase | Status |
|---|---|
| 1. Windows inspection and architecture | Done, approved 2026-11-09 |
| 2. Telemetry backend | Automated checks pass. Task Manager comparison still needs the user |
| 3. Dashboard | Done and run on real data |
| 4. Process Explorer | Done and run on real data, except ending a process from the real window |
| 5. Local Servers | Done and run on real ports |
| 6. Storage | Done. A real scan matched Windows exactly |
| 7. History and alerts | Done and run on real data |
| 8. Hardening | Secrets scan, dependency audit and installer done. See below for the stability run |

### Status at 2026-11-09 (latest)

Automated checks: 48 telemetry, 9 app and 14 frontend tests pass. Clippy with warnings denied, TypeScript and formatting are clean.

Real-app checks passed:
- Local servers found real Vite, Python and MySQL services, flagged duplicate Vite servers, and showed them responding.
- A scan of `node_modules` matched Windows exactly (1,861 files, 102,373,010 bytes).
- Ended a throwaway process from the window through search, details and the confirmation dialog.
- History recorded and charted real data.
- One early test run found no process rows after visiting Storage. It did not recur in later full-sequence runs with error capture on and no JavaScript errors, so its cause is unknown.

Supply chain: gitleaks found nothing in project files (3 false positives in compiled third-party metadata under `target/`). `npm audit --omit=dev` found 0 vulnerabilities. `cargo audit` isn't installed, so Rust dependencies have not been audited, and no license audit has been run.

Measured on the real app (Phase 3 build): about 207 MB private memory including the window, 37 MB for the backend, 1.5% of total CPU on Overview and 2.2% on Processes, under heavy load from other programs.

Stability run, 2026-11-10, likely passed but not fully verified: a fifth attempt, run in a separate window, completed all 75 minutes with 0 JavaScript exceptions. The per-minute log was deleted from the temp folder before minute 74, along with the test script. The cause is unconfirmed, though Windows Storage Sense is set to delete temp files on this PC. Only the readings at minutes 1, 10, 20, 30, 40, 43, 50, 60, 64, 70, 74 and 75 survive. Between minutes 1 and 60, backend rose from 12.69 to 14.70 MB and JS heap from 3.28 to 4.51 MB while the one-hour buffer filled. After minute 60, JS heap stayed between 4.37 and 4.59 MB and backend between 14.41 and 14.70 MB, apart from a single 15.72 MB reading at minute 75. Total private memory moved between 200 and 225 MB throughout. CPU at the surviving readings was 1.56 to 2.19%, with no repeat of the 3.4% plateau. This is consistent with no leak, but it is a sampled check, not a full per-minute one. Earlier, four 75-minute attempts on 2026-11-09 and 2026-11-10 were stopped by Claude Code for low system memory, at about 10+, 54, 37 and 5 minutes. The fourth recorded 5 minutes, too short to show any trend; free memory was 0.52 GB when it stopped. The third, with more memory free at the start, showed no JavaScript exceptions; averages of minutes 2-11 against minutes 28-37 were total 200.8 to 205.8 MB, backend 13.24 to 13.85 MB, JS heap 3.87 to 4.39 MB. CPU held about 2.0% until minute 28, then stepped up to about 3.4% and stayed there until the run stopped; the same level appeared for the first 4 minutes of the second run and then went away. The cause is unknown. Claude Code's memory guard ends background jobs, so the next attempt should be started from a separate terminal. The second recorded 54 minutes with the window open, cycling all eight pages, with 0 JavaScript exceptions and about 1.9% of total CPU. Average of minutes 2-11 against minutes 45-54: total private memory 205.0 to 210.2 MB, backend 13.50 to 14.71 MB, JS heap 3.75 to 4.51 MB. Backend and JS heap were still rising slowly when it stopped. That is consistent with the one-hour history buffer filling, but the run ended before the buffer was full, so a leak isn't ruled out.

Open: the stability run above, the user's Task Manager comparison, code signing and testing on other hardware (both needed before selling it).

Rerun the stability test with memory free: launch the app with a remote-debugging port on WebView2, cycle all eight pages, sample private memory and JS heap each minute for at least 75 minutes. The pass condition is that backend and JS heap stop rising after minute 60, once the one-hour history buffer is full.

Phase 2 results: 10-minute run used 0.13% CPU with memory flat at 15 MB. Disk reading matched a known 419 MB write within 1%. Network matched a known 25.7 MB download within 2%. GPU held about 80% under a real encode and credited the right program. All 70 TCP listeners matched psutil.

The Phase 2 notes below are kept for the record; only item 4 (Task Manager comparison) is still open.

### Phase 2 progress (2026-11-09)

Done: MSVC Build Tools 17.14.44, Windows SDK 10.0.26100 and Rust 1.99.1 installed. Backend written in `telemetry/`. 16 unit tests pass, release build succeeds (`probe.exe`, 320 KB).

First live cross-check against psutil (12 s): 500 processes on both, RAM available 1.57 vs 1.56 GB, all 70 TCP listeners identical, virtual GPU adapter excluded, invalid thermal zones rejected, no self-check warnings.

Remaining, in order:
1. Fix the one clippy failure in `telemetry/src/process.rs` `image_name`: replace `chunks_exact(2)` with `as_chunks::<2>().0.iter()`, then `cargo clippy -p telemetry --all-targets -- -D warnings`.
2. Rerun the cross-check over 60 s with aligned windows. The 12 s run showed disk 19.15 vs 23.06 MB/s and CPU time 81.2 vs 84.8%, with windows misaligned by about 1 s under bursty load, so these are unresolved.
3. GPU under real load: run a `h264_qsv` ffmpeg encode with `probe --watch-name ffmpeg.exe`, and confirm it lands on the real adapter and the ffmpeg PID.
4. User compares CPU, RAM and GPU against Task Manager side by side (about 2 minutes).
5. 10-minute run at 1 s with `probe --count 600 --quiet`: under 1% total CPU, under 50 MB, no memory growth.
6. UDP endpoint count: 63 here vs 57 from psutil. Probably psutil collapsing identical endpoints; confirm in Phase 5.

Build shell needs `RUSTUP_HOME=D:\spideyy\.account\tools\rustup`, `CARGO_HOME=D:\spideyy\.account\tools\cargo` and `.account\tools\cargo\bin` on PATH. `spideyy.cmd` sets these for new sessions.

## Prerequisites before Phase 2 (need approval)

1. Install Visual Studio 2022 Build Tools with "Desktop development with C++". Machine-level, on C:, UAC prompt, several GB.
2. Install Rust `stable-msvc` with `RUSTUP_HOME` and `CARGO_HOME` under `D:\spideyy\.account\tools`.
3. Free memory before compiling: aim for at least 4 GB available (a planning estimate, to be adjusted after the first build).

## Phase 2: Telemetry backend and validation

**Goal:** a headless Rust binary that prints the real metrics. No UI and no Tauri yet, which also shortens first builds.

- Collectors: process snapshot, PDH set, memory, sockets, volumes, thermal.
- Provenance model, process identity, delta calculation, per-collector failure handling.
- Startup self-check for partly documented APIs.

**Exit checks**
- CPU, RAM, disk and network within agreed tolerance of Task Manager and Performance Monitor, recorded side by side.
- GPU compared with Task Manager **under real load**, with the virtual adapter excluded.
- 10-minute run at 1 s: backend under 1% total CPU and under 50 MB, with no memory growth.
- PID-reuse and exited-process cases covered by tests.
- Invalid thermal zones rejected.

## Phase 3: Dashboard shell

**Goal:** Tauri app, navigation for all 8 sections, live Overview and Hardware.

- Streaming over a Tauri Channel, external store with per-widget subscriptions, uPlot charts.
- 1, 5, 30 and 60-minute windows from the memory ring buffer. Refresh control.
- Design system: dark instrument look, resizable panels, provenance styling.
- Rendering stops while minimised.

**Exit checks**
- **WebView2 footprint measured first.** If it exceeds budget by a wide margin, stop and report before continuing.
- Playwright or manual visual check at desktop and narrow window widths.
- Unavailable sensors show a reason and never show as 0.
- React profiler: an update re-renders only the affected widgets.

## Phase 4: Process Explorer

**Goal:** the full process table, tree and grouping.

- Virtualised table, search, sort, application filter, parent-child tree, grouping by application, details panel.
- End process with confirmation, identity re-check and critical-process block.

**Exit checks**
- Smooth at 473 real processes and at a 5,000-row synthetic load.
- Tree handles orphans and reused parent PIDs.
- App group totals use private working set.
- Tests prove critical processes cannot be ended and a changed identity aborts. End-process is exercised only on a throwaway process started for the test.

## Phase 5: Local Servers and developer environments

**Goal:** the highest-priority feature: every listener mapped to process, service and project.

- Port table with host, port, bind scope, service, confidence, PID, live CPU and RAM, state, project directory.
- Detection for Node, npm, pnpm, yarn, Vite, Next.js, React dev servers, Python, Flask, Django, FastAPI, Java, Spring Boot, Docker, WSL and databases.
- Port conflicts, duplicate servers, optional loopback liveness check.

**Exit checks**
- Every listener on this PC has a row, and unknown services are labelled unknown.
- Real checks against running Node, Python, `javaw` and `mysqld`, plus Vite and a Python web server started for the test.
- Docker, WSL and Spring Boot verified with fixtures and reported as fixture-only.

## Phase 6: Storage Intelligence

**Goal:** volumes, activity and user-authorised scans.

- Drive and volume view, read/write activity.
- Folder picker and visible scan list, cancellable background scan, largest folders and files.
- Breakdown for Downloads, Desktop, Documents, projects, `node_modules`, Python environments, Docker data, temp.

**Exit checks**
- Totals compared with Windows folder properties on a test folder.
- Reparse points are not followed and cloud-only files are not downloaded.
- Confirmed by test that the feature has no delete path. Scan cost measured on real folders you select.

## Phase 7: History, alerts and analysis

**Goal:** bounded history and factual insights.

- SQLite writer with batching, 1-minute rollups, retention pruning.
- Rules engine with configurable thresholds. Messages state facts and label estimates.

**Exit checks**
- Database size stays bounded in an accelerated retention test.
- Each insight traces to a stored value.
- No recommendation text without measured support.

## Phase 8: Performance, hardening and packaging

**Goal:** prove the budgets and finish.

- Multi-hour soak test for leaks, sleep and resume, and adapter or Wi-Fi changes.
- Optional items: elevated mode with ETW per-process network and disk, Intel `ControlLib.dll` GPU temperature (only if the test passes).
- Installer build. Security review of Tauri capabilities and commands.

**Exit checks**
- Budgets from ARCHITECTURE.md section 4 met or reported with actual figures.
- No memory growth over the soak test.
- Elevated features verified not to activate without explicit consent.
