# Improvement audit (2026-11-19)

Multi-agent audit of the v3 tree at `f0262dd` on branch `v2-command-center`. Six specialist agents each owned a disjoint set of files. The lead owned the shared contracts (`model.rs`, `stream.rs`, `types.ts`, `store.ts`) and integrated their proposals. Baseline before any change: 44 vitest, `tsc` clean, 89 + 3 telemetry tests.

Verification key: **U** unit-tested, **F** fixture-tested (temp folders, throwaway processes), **R** observed on this PC's real Windows, **T** typecheck only, **N** not verified.

| ID | Finding | Agent | Priority | Status | Test |
|---|---|---|---|---|---|
| A1-1 | GPU adapter filter compared PDH's upper-case hex LUID with a lower-case key, so every GPU value (load, memory, per-process) was empty or 0 on this PC | A1 | P0 | Fixed | U, R (probe 13.7–17.0 % vs Get-Counter 15.3 %) |
| A1-1b | Empty adapter-memory set reported as Measured `-0.0` | A1 | P1 | Fixed: Unavailable | U |
| A1-1c | GPU engines on different physical nodes merged | A1 | P2 | Fixed | U |
| A1-2 | CPU utility Measured 0 when `_Total` instance missing | A1 | P1 | Fixed: Unavailable | U |
| A1-3 | Failed PDH collect re-served previous values as Measured | A1 | P1 | Fixed | U (helpers) |
| A1-4 | After sleep or a stall, rates averaged over the whole gap | A1 | P1 | Fixed: one tick Unavailable ("sample gap") | U; real sleep N |
| A1-5 | Network total summed virtual adapters (Hyper-V, ISATAP, Teredo, loopback), double counting VM traffic | A1 | P1 | Fixed | U |
| A1-6 | Thermal read failures swallowed | A1 | P2 | Fixed: warnings | U |
| A1-7 | PDH errors shown as raw hex | A1 | P2 | Fixed | U |
| A1-8 | One check could raise a "sustained" finding at small `sustain_seconds` | A1 | P1 | Fixed: needs 2 consecutive checks; unavailable resets | U |
| A1-9 | Findings evidence lacked measured value and limit | A1 | P2 | Fixed | U |
| L-1 | Rules timers added the configured interval × 3, not measured time; a sleep gap would count as sustained time | Lead | P1 | Fixed (`stream.rs::rules_elapsed`) | U |
| A2-1 / A4-15 | `process_details` read path, command line and cwd by PID alone; a reused PID showed another program's data | A2, A4 | P1 | Fixed: takes `start`, checks `details::same_process` | U (same_process), T (UI) |
| A2-1b | `Model::refresh` cached image path and package for a PID that could be reused after the snapshot | A2 | P2 | Fixed: identity checked before lookup | T |
| A2-2 | `redact` leaked Bearer headers, connection-string passwords, quoted values with spaces, `&token=`, AWS keys, URL user-info tokens | A2 | P1 | Fixed | U |
| A2-3 | Group totals turned unavailable CPU, I/O and GPU into 0 | A2 | P2 | Fixed | U |
| A2-4 | "Other desktop A/B" labels flipped with window order | A2 | P2 | Fixed | U |
| A2-5 | Sustained CPU was an unweighted mean, biased by uneven tick spacing | A2 | P2 | Fixed: time-weighted | U |
| A2-6 | Parent check allowed equal start times (possible cycle) | A2 | P3 | Fixed | U |
| A2-7 | Two cross-process COM calls per window before the empty-title check | A2 | P3 | Fixed | U |
| A3-1 | Framework names matched as substrings of the whole command line: Turbopack workers labelled "Webpack dev server", `vitest` as Vite, `invite` as Vite, `flask-env` as Flask | A3 | P1 | Fixed: whole-word match on arguments | U, R (forge-ai workers) |
| A3-2 | Any path containing `pnpm` or `yarn` made a dev server a package-manager tool | A3 | P1 | Fixed | F |
| A3-3 | `python -m pip install flask` classed as a Flask server | A3 | P1 | Fixed | F |
| A3-4 | Drive-root cwd resolved relative to Command Center's folder; home, drive-root and system folders could become projects; monorepo packages split from their workspace | A3 | P1 | Fixed | F |
| A3-5 | Next.js internal Turbopack ports offered as previewable pages | A3 | P1 | Fixed | U |
| A3-6 | `--require X script.js` made X the script | A3 | P2 | Fixed | U |
| A3-7 | Plain `vmmem` labelled WSL at High confidence | A3 | P2 | Fixed: Medium, "WSL or Hyper-V" | U |
| A3-8 | `::ffff:127.0.0.1` classed as a specific address, not loopback | A3 | P2 | Fixed | U |
| A3-9 | Thumbnail capture leaked headless Edge (13 helpers for about 8 s) and its profile on timeout or error paths | A3 + Lead | P1 | Fixed: drop guard. Lead replaced `taskkill /T /F` by PID with handle-verified `control::end_process` and a whole-name profile match | U, R (leak observed) |
| A4-1 | "End process" bypassed typed-name confirmation and the force-stop setting | A4 | P1 | Fixed | T |
| A4-2 | Project storage showed cancelled or denied scans as complete; unreadable entries not shown | A4 | P1 | Fixed | U |
| A4-3 | Storage listing race: a slow answer for a folder already left replaced the current one | A4 | P1 | Fixed | T |
| A4-4 | "Not running" projects list read only at mount | A4 | P1 | Fixed | T |
| A4-5 | Project force stop ignored typed confirmation; hover timers leaked | A4 | P1 | Fixed | T |
| A4-6..14 | Unread values shown as 0 (connections, ports, peaks); sparkline gap threshold fixed at 5 s; scan error left page stuck; per-app CPU chart flat; unstable sort ties; accessibility (gate names, keyboard rows, overlay focus); helix rendered behind opaque overlay | A4 | P2 | Fixed | T |
| A5-1 | Scan root itself not checked for junction, symlink or cloud placeholder | A5 | P1 | Fixed | F (`mklink /J`) |
| A5-2 | UNC and mapped network roots accepted | A5, A6 | P1 | Fixed in `storage.rs` and `stream.rs::start_scan` (`validate_dir`) | F |
| A5-3 | Every reparse point skipped as a link, so hydrated OneDrive and dedup files were excluded | A5 | P1 | Fixed: only name-surrogate links and cloud placeholders skipped. Nothing is followed or opened | U |
| A5-4 | `read_dir` iteration errors silently dropped | A5 | P1 | Fixed: counted as denied | U |
| A5-5 | Cancel checked only per folder | A5 | P1 | Fixed | U |
| A5-6 | About 600 B per entry held per folder (about 600 MB for 1M entries) | A5 | P1 | Fixed: streamed | N (no huge folder) |
| A5-7 | Project breakdown ignored the Storage ignore list (CLAUDE.md known gap) | A5 + Lead | P1 | Fixed: `project_breakdown_ignoring`, wired in `spawn_measure`, shown in UI | F |
| A5-8..10 | `target` beside nested Cargo.toml; silent 20,000-entry listing cap; no depth cap | A5 + Lead | P2 | Fixed (`Listing.truncated` shown) | F |
| H1 | SQLite `busy_timeout` set after the WAL pragma, so a concurrent open could fail with "database is locked" | A5 + Lead | P1 | Fixed | U (existing suite) |
| A6-1 | `end_process` verified identity on the snapshot, then opened by PID; a PID reused in between could be terminated. Other-session processes not refused | A6 | P0 | Fixed: identity read from the opened handle; session check | F (throwaway ping) |
| A6-2 | `\/server/share` and `/\server` (UNC) passed path validation: SMB credential leak via `open_folder` and `app_icons` | A6 | P0 | Fixed: `actions::local_path` | U |
| A6-3 | Command Center's own WebView2 processes could be force-stopped | A6 | P1 | Fixed | U |
| A6-4 | svchost, dwm, lsaiso, Secure System, fontdrvhost not hard-protected | A6 | P1 | Fixed | U |
| A6-5 | Restart ran `cmd /k "<line>"`; cmd metacharacters could change the command | A6 | P1 | Fixed: such lines refused | U |
| A6-6 | `wt -d` splits at `;`; `,` allowed in `open_url` | A6 | P2 | Fixed | U |
| A6-7 | Double-click on restart could start the server twice | A6 | P1 | Fixed: per-key busy guard | U |
| A6-8 | `project_command` read the command line by PID from a stale snapshot | A6 | P2 | Fixed | U |
| A6-9 | Audit write failures ignored | A6 | P2 | Fixed: stderr | N |
| A6-10 | Capability granted `core:default` though the UI uses only `invoke` and `Channel`; CSP lacked `object-src`/`base-uri` | A6 | P2 | Fixed | Must be confirmed by e2e |

Not fixed items are in [IMPROVEMENT_BACKLOG.md](IMPROVEMENT_BACKLOG.md). Test runs and measurements are in [EXECUTION_REPORT.md](EXECUTION_REPORT.md).

## Decisions taken by the lead

- **Reparse points (A5-3).** CLAUDE.md says not to follow reparse points. Links (symlinks, junctions, mount points) and cloud placeholders are still never followed or counted. Other reparse tags (hydrated OneDrive files, CompactOS, dedup) are local content and are now measured from directory metadata only; no file is opened. Before, those files were silently missing from totals.
- **Integrated GPU memory (A4-14).** The UI used to show "None (integrated graphics)" whenever dedicated memory in use read 0. A hybrid laptop's idle discrete GPU also reads 0, so that label was a guess. The panel now shows the measured value as "Dedicated memory in use". A real "has no dedicated memory" label needs an adapter flag from the backend (backlog).
- **Preview cleanup (A3-9).** Killing our own headless Edge helpers is required by CLAUDE.md section 8. It now goes through the same handle-verified termination path as user actions, never `taskkill /T` on a PID read from a snapshot.
