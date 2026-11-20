# Execution report (2026-11-19)

Findings and fixes: [IMPROVEMENT_AUDIT.md](IMPROVEMENT_AUDIT.md). Deferred work: [IMPROVEMENT_BACKLOG.md](IMPROVEMENT_BACKLOG.md).

## Team

| Agent | Files owned | Model | Result |
|---|---|---|---|
| A1 Telemetry | pdh, system, gpu, thermal, collector, rules, metric | Sonnet 5.5 / high | 9 findings fixed, incl. P0 GPU adapter mismatch |
| A2 Process intelligence | process, apps, details, desktop, fileinfo, icon, processes.ts, resources.ts | Sonnet 5.5 / high | 7 findings fixed; `same_process` added |
| A3 Dev environment | devenv, projects, sockets, preview.rs | Sonnet 5.5 / high | 9 findings fixed |
| A4 Frontend | pages, views, components, three, app.css, pure UI libs | Sonnet 5.5 / high | 14 findings fixed |
| A5 Storage & performance | storage.rs, history.rs | Sonnet 5.5 / high | 10 storage findings fixed; history.rs audited only |
| A6 QA & security | actions, control, commands.rs, capabilities, tauri.conf.json | Opus 5.5 / high | 10 findings fixed, incl. 2 P0 |
| Lead | model.rs, stream.rs, types.ts, store.ts, docs | Opus 5.5 / high | Integrated proposals, L-1, H1, reviewed A3/A5/A6 risk points |

All five Sonnet/Opus agents except A4 hit the account's 5-hour usage limit mid-edit and were resumed after the reset with a "finish and report" scope, so A5 did not fix history.rs.

## Test runs (actual results)

| Check | Result |
|---|---|
| `npx tsc --noEmit` | Clean |
| `npx vitest run` | 47 tests (baseline 44). Warm runs: 47 pass. The first run after an edit fails `gaps.test.ts` "builds 5,000 rows quickly" at about 170 ms vs 100 ms; the unmodified `processes.ts` fails the same way cold (172 ms), so it's a pre-existing timing flake (B-20) |
| `cargo test -p telemetry` | 114 unit + 3 console tests pass (baseline 89 + 3) |
| `cargo test -p command-center` (debug) | 22 pass. This run may have started before the lead's last `preview.rs` edit (handle-verified cleanup and `names_profile` test), so that edit is **not yet compiled or tested** |
| `cargo clippy --workspace --all-targets -- -D warnings` | **Not completed.** Claude Code stopped the run because the PC was critically low on memory. Agents A1 and A6 each ran `cargo clippy -p telemetry --all-targets -- -D warnings` clean on their final trees |
| `npm run build` | Not run |
| `cargo test --release -p command-center --features tauri/custom-protocol` | Not run (release build; machine memory) |
| `scripts/e2e.mjs`, `scripts/e2e-actions.mjs`, `scripts/measure.mjs` | Not run: they need a fresh release build |

### Rerun on 2026-11-20

| Check | Result |
|---|---|
| `cargo test -p command-center` (debug) | 22 pass, including the lead's `profile_match_needs_the_whole_folder_name` and `rules_time_is_measured_and_gaps_are_not_counted` |
| `cargo clippy --workspace --all-targets -- -D warnings` | Clean (1 min 11 s) |
| `npm run build` | Passes. Main bundle 1,106 kB (see backlog B-22; predates this audit) |
| `cargo build --release -p command-center --features tauri/custom-protocol` | Passes (12 min 24 s), `target\release\command-center.exe` |
| Release exe start | Starts, window "Command Center" responds, WebView2 runs |
| `scripts/e2e.mjs` | **Blocked**: "The app's page never appeared on the debugging port". WebView2 157.0.4341.60 received the `WEBVIEW2_USER_DATA_FOLDER` value but not `--remote-debugging-port` from `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`; Tauri's own browser arguments were used instead. No change in this audit touches that path (`main.rs`, `Cargo.lock` unchanged; `tauri.conf.json` change is CSP only). The runtime was 157.0.4341.42 at the last passing run (2026-11-17) |
| `scripts/e2e-actions.mjs`, `scripts/measure.mjs` | Not run: they attach the same way |
| `cargo test --release -p command-center --features tauri/custom-protocol` | Not run |

Resolved on 2026-11-20 (see below): the UI works without `core:default` (A6-10). A window capture through `PrintWindow` came back black (WebView2 GPU content), so it proves nothing either way.

### After the harness fix and history identity (2026-11-20)

| Check | Result |
|---|---|
| `cargo test -p command-center` | 25 pass (adds debug-port forwarding, same-name history, migration re-check) |
| `cargo clippy -p command-center --all-targets -- -D warnings` | Clean |
| `npx vitest run`, `tsc` | 47 pass, clean |
| Release build | Passes (7 min 27 s) |
| `cargo test --release -p command-center --features tauri/custom-protocol` | 25 pass |
| `scripts/e2e.mjs` | **Passes.** No JavaScript errors; all 7 sections on real data (589 processes, 77 apps, 5 projects, 2 drives). Main window can invoke commands without `core:default` (A6-10 confirmed). Preview iframe: `get_settings`, `open_folder` and `plugin:app\|version` all "not allowed by ACL"; parent document not readable |
| `scripts/e2e-actions.mjs` | **Passes.** Close (mshta), force stop (ping, exited), restart (new server PID), stop; all audited; no errors |
| `scripts/measure.mjs` (30 s each) | 3D home 6.17 % CPU, 261.5 MB; PC overview 6.94 %, 285.6 MB; Resource manager 2.90 %, 239.4 MB; backend 13.4–18.1 MB. The 2026-11-16 run read 4.7 / 5.2 / 2.2 %; this run had system CPU at 44–77 % and memory at 93 %, so no regression can be concluded |
| Thumbnail cleanup | No headless Edge left after the runs. One `profile-*` folder remained from a capture interrupted when the measure script ended the app; the existing `clean_old_profiles` removes it on the next capture |
| Dev preview (Playwright, mock data) | Home, Insights at 1440×900 and 860×560: renders, legacy history rows labelled |

## Real-Windows observations (read-only)

- GPU: before, probe showed 0.0 % and `-0.0 MB` shared; after, 13.7–17.0 % 3D and 1399 MB shared, against Get-Counter's 15.3 % (A1).
- Grouping: `probe --apps` gave 561 processes in 138 apps, with grouped private memory 7,894.7 MB equal to the process total, so nothing was lost or double counted (A2).
- Thumbnail leak: 13 Edge helpers with the throwaway profile were left running for about 8 s after the launcher exited (A3). The fix has not yet been observed in a real capture.
- Turbopack worker processes of a real Next.js project were labelled "Webpack dev server" before the fix (A3).

## Performance

No measurement was taken this session (`measure.mjs` needs the release build). Changes that should reduce the app's own cost but are unmeasured: the Overview helix stops rendering behind the opaque detail overlay; storage scans stream entries instead of holding each folder's entry list; window enumeration skips COM lookups for untitled windows.

## Must be confirmed before release

1. Rerun `cargo test -p command-center` and workspace clippy on the final tree.
2. Release build, then `scripts/e2e.mjs`: confirms the window still works after `core:default` was removed from the capability (A6-10). If the main window breaks, restore that one line in `src-tauri/capabilities/default.json`.
3. `scripts/e2e-actions.mjs`: exercises close, force stop, restart and stop through the new handle identity check and busy guard.
4. A real thumbnail capture: confirm no `msedge.exe` with a `profile-` user-data-dir remains afterwards.
5. `scripts/measure.mjs` for own CPU and memory.

## Git

Branch `v2-command-center`, nothing committed. 48 tracked files modified (+1,801 / −379), new `docs/IMPROVEMENT_*.md` and this file. `src-tauri/gen/schemas/capabilities.json` was regenerated by the build from the capability change.

## UI refresh and three features (2026-11-20)

Requested by the owner: hover-to-reveal navigation, softer and less static visuals, simpler Dev actions, a dimmer Storage background, folder search, starting stopped projects, per-window memory and CPU, and the Explore view not listing every folder.

| Change | Where |
|---|---|
| New palette (ink-blue surfaces, brighter section colours), 9 px / 16 px radii, transitions on every control, panel and card hover glow in the page's section colour (`--sec`, set per page), gradient primary buttons, pill tabs, dialog pop-in | `src/app.css`, `src/components/ui.tsx`, `src/App.tsx` |
| Section rail hidden until the pointer or keyboard focus reaches the left edge (a lit handle marks it); content uses the full width; Ctrl+0–6 unchanged | `src/App.tsx`, `src/app.css` |
| Dev environments: the hover-to-expand preview is gone. Hovering or focusing a card shows its actions (open in browser, folder, terminal, restart, stop, force stop); each still opens the same confirmation. Click opens the workspace as before | `src/pages/DevEnvironments.tsx` |
| Start a stopped project: `start_choices` lists only what the folder's manifests declare (`package.json` scripts via the lock file's package manager, `cargo run`, `manage.py runserver`); `start_project` re-reads that list and refuses anything else, refuses a project already running or started in the last 20 s, honours "allow server control", confirms first, runs in a new terminal and is audited | `telemetry/src/devenv.rs` `start_commands`, `src-tauri/src/commands.rs`, `src/components/StartProject.tsx`; on Dev "Not running" cards and Storage → Projects |
| Folder search: names only, under the folder in view, depth-first, no links or online-only folders entered, ignored names skipped, 500 matches / 60 s cap, a newer search or leaving the page cancels it; results open in List and map | `telemetry/src/storage.rs` `search_names`, `search_folder` / `cancel_search`, `src/views/FolderSearch.tsx` |
| Explore view lists every entry (up to 400; larger folders still fold the rest into "more"). The level scrolls; the wheel changes level only from the top edge | `src/views/StorageSpace.tsx` |
| Storage background and card tints dimmed (glows at about 40 % of before) | `src/app.css` |
| Open windows show Memory and CPU separately, for the processes of the app copy that owns the window, labelled as shared when several windows share them (Windows reports no per-window usage) | `src/lib/resources.ts`, `src/pages/Resources.tsx` |

Checks: `tsc` clean; `vitest` 47 pass; `cargo test -p telemetry` 116 + 3 pass (adds `search_finds_names_at_any_depth_and_skips_ignored_folders`, `start_commands_come_from_the_manifest_only`); `cargo clippy --workspace --all-targets -D warnings` clean. Dev preview (mock data) checked in Playwright at 1440×900 and 390×800: every section renders, rail reveal, Dev hover actions, Start menu, search results, Explore scrolling through 32 entries, window cards. **Not yet done:** release build, `scripts/e2e*.mjs` and a real Start or search on Windows.
