# Command Center v3: Redesign Plan and Progress

Companion to [V2_PLAN.md](V2_PLAN.md). v3 keeps every v2 capability (telemetry, application identity, project detection, safe actions, previews, storage cache, history, settings) and changes how each section is experienced. Started 2026-11-14.

## Status

| Phase | Status |
|---|---|
| 0. Reconnaissance and baseline | Done (section 1) |
| 1. Design foundation and page specifications | Done (sections 2 to 4) |
| 2. Home: 3D corridor | Done in the dev preview (GPU Edge); real-app check in phase 9 |
| 3. Resource Manager: app-first cards | Done in the dev preview; new backend reads unit-tested on this PC; real-app check in phase 9 |
| 4. Dev Environment Manager: cinematic previews | Done in the dev preview; real thumbnails and real projects in phase 9 |
| 5. Storage Explorer: spatial 3D | Done in the dev preview; real drives and folders in phase 9 |
| 6. Insights and History: clean 2D | Done in the dev preview; real history in phase 9 |
| 7. Settings: searchable control panel | Done in the dev preview; backend setting unit-tested; real-app check in phase 9 |
| 8. PC Overview: ascending helix | Done in the dev preview (GPU Edge); real-app check in phase 9 |
| 9. Integration and polish | Done 2026-11-16: release build, `e2e.mjs`, `e2e-actions.mjs`, `measure.mjs`, Rust tests and clippy pass on this PC (section 5) |

## 1. Baseline (2026-11-14)

### Checks

| Check | Command | Result |
|---|---|---|
| Frontend tests | `npm test` | 18 passed |
| Type check | `npm run typecheck` | Clean |
| Backend unit tests | `cargo test -p telemetry` | 87 passed |
| Console test | `cargo test -p telemetry --test console_interrupt` | 3 passed from PowerShell; 1 fails from Git Bash, see note |
| App tests | `cargo test --release -p command-center --features tauri/custom-protocol` | 16 passed |

Note: `ctrl_c_stops_a_console_program_like_typing_it` fails when cargo runs under Git Bash, because Git Bash makes its children ignore Ctrl+C (recorded in V2_PLAN section 10). Run Rust tests from PowerShell.

### What exists and is kept

| Area | Where | Reused by v3 |
|---|---|---|
| One collector thread, tiered sampling, streaming over a Tauri channel, per-view subscriptions | `src-tauri/src/stream.rs`, `src/lib/store.ts` | Every page |
| Provenance on every metric (measured, derived, estimate, unavailable) | `telemetry/src/metric.rs`, `src/components/Value.tsx` | Every value shown |
| Application identity: package or full path, helpers by verified ancestry, projects by working folder; private memory totals with no double counting | `telemetry/src/apps.rs` | Resource Manager cards, Overview |
| Visible windows with hung state | `telemetry/src/desktop.rs` | Windows gallery (extended) |
| Project detection, roles, endpoints, launchers, duplicates, orphans | `telemetry/src/devenv.rs`, `projects.rs` | Dev Environment Manager |
| Safe actions: graceful close, force stop, project stop and restart, identity re-check, protected list, audit log | `telemetry/src/control.rs`, `actions.rs`, `src-tauri/src/commands.rs` | Unchanged; new UI calls the same commands |
| Thumbnails by headless Edge, sandboxed loopback-only iframe previews, ACL-restricted commands | `src-tauri/src/preview.rs`, `src/components/PreviewViewer.tsx` | Dev cards and workspace |
| Read-only folder listing, folder size cache, project breakdown, scan report | `telemetry/src/storage.rs`, `history.rs` | Storage Explorer 3D levels and panels |
| SQLite history: raw hour, minute rollups, app minutes, events with evidence, audit, settings | `src-tauri/src/history.rs` | Insights |
| Settings in one validated backend record | `src-tauri/src/model.rs` | Settings |
| Real-app harness over WebView2's debugging port | `scripts/` | Verification of every phase |

### Findings

| # | Finding | Effect | v3 action |
|---|---|---|---|
| F1 | The 3D hall creates its WebGL renderer on a canvas React keeps, and `dispose` forces context loss. Under React StrictMode (dev) the effect runs twice and the second renderer gets a lost context, so the dev preview always falls back to the grid | Dev preview never shows the 3D scene; production unaffected | Each scene creates and removes its own canvas |
| F2 | Overview is a dashboard of panels | Prompt asks for a 3D helix journey | Phase 8 |
| F3 | Resource Manager is a table with an inspector | Prompt asks for app-first cards with modes | Phase 3; table and tree kept as the Processes mode |
| F4 | Windows carry pid, title and hung only | No focus, monitor or virtual desktop | Extend `desktop.rs` with documented APIs only |
| F5 | No application icons | Cards would be text-only | Read the executable's icon in Rust, cached per path |
| F6 | Storage is a list with a treemap | Prompt asks for spatial 3D navigation | Phase 5; list and treemap stay as the analysis views |
| F7 | Settings has categories but no search, no per-category reset and stages every change behind Save | Slower to find and confirm a setting | Phase 7 |
| F8 | Insights has no event timeline filters | Harder to investigate a period | Phase 6 |

### Constraints that shape the design

- No WebGL in the Playwright browser on this PC. 3D pages are checked with a GPU-backed headless Edge against the dev server, and in the real app through `scripts/`.
- The PC is short of memory (cargo runs with 2 jobs). Scenes must stay light; only the visible scene exists.
- CLAUDE.md prefers a treemap over a 3D folder model because area comparisons must stay accurate. v3 uses 3D for navigation only. Sizes are always given as numbers in the details panel, object scale is clamped on a log scale and labelled as an indication, and the treemap stays as the comparison view.

## 2. Product boundary

System Command Center manages the Windows computer and its running workloads. Project OS manages the development workflow. Dev Environment Manager detects projects only to explain processes, ports, previews and resource use; it offers folder, terminal, preview and verified stop/restart, and nothing that manages a project's work.

## 3. Shared design foundation

Tokens stay in `src/app.css` (`@theme`): surfaces (`deep`, `ground`, `panel`, `raised`, `hover`), lines, text (`ink`, `dim`, `faint`), metric channels (`cpu`, `ram`, `gpu`, `disk`, `net`), status (`ok`, `warn`, `alarm`), one identity colour per section, a user-selected accent for focus and selection. Type scale `t-display`, `t-title`, `t-heading`, `t-readout`, `t-small`, `t-path`.

Additions:
- `--ease-out: cubic-bezier(0.16, 1, 0.3, 1)` and durations `--dur-fast 160ms`, `--dur-mid 280ms`, `--dur-slow 500ms`.
- Shared 3D helpers in `src/three/kit.ts`: renderer setup capped by the quality and frame-rate settings, an owned canvas (F1), label textures, disposal, render-on-demand loop that stops while the window is hidden.

Rules kept from v2: colour carries meaning only; motion communicates navigation, selection or state; reduced motion removes movement but keeps state changes; every page has loading, empty, denied, stale and error states; no hover-only critical information.

Navigation: the left rail stays on every section and carries the Home button (Ctrl+0) and Ctrl+1 to Ctrl+6. 3D sections fill the area to the right of the rail.

## 4. Page specifications

### Home: corridor

One straight corridor along -Z: floor, side walls, ceiling ribs, all from cheap geometry and one grid shader. Six gate structures alternate left and right (PC Overview left, Resource Manager right, Dev left, Storage right, Insights left, Settings right). Each gate is an extruded arch with pillars, a portal surface with its section's pattern, and a name plate rendered into the scene. The camera stands at the entrance looking down the corridor. Wheel, arrow keys and 1 to 6 move the focus gate; the camera travels forward along the centre line to a station in front of that gate and turns slightly toward it, with a stable horizon. Hovering a gate (raycast) highlights it; clicking or Enter turns the camera into the gate and through its portal, then the section opens. Reduced motion: no travel, focus changes snap. 2D fallback: the section grid. The scene exists only while Home is shown.

### PC Overview: helix observatory

One scene: a vertical System Core, seven spheres on one 360 degree rising helix (0, 60, 120, 180, 240, 300, 360 degrees, rising each step): System Health, CPU, Memory, GPU, Storage, Network, Active Environment. The camera follows its own inner helix (CatmullRomCurve3, arc-length sampled) a little inside and behind the spheres; the look-at target follows a second curve between each sphere and the core. World-up orientation, so no roll. Wheel sets a target progress, the camera eases to it, and when input stops a destination within its landing zone draws the camera in gently. Keys and a seven-step HUD jump to destinations. Each sphere has distant, approaching and arrived states; only the arrived sphere accepts hover and shows its analysis panel (real telemetry, trend, evidence, a link to the relevant section). Telemetry changes only update uniforms. Reduced motion or no WebGL: a 2D list of the seven destinations with the same panels.

### Resource Manager: app-first

Summary strip (applications, project associations, open windows, processes). Modes: Projects, Applications (default), Windows, Processes. Application cards: icon, name, CPU, private memory, windows, processes, state, project when attributed. Hover or focus raises the card and reveals recent window titles, desktop and monitor where known, a short CPU trend and attribution basis. Click opens the existing inspector on the right. Projects mode groups apps attributed to each detected project and labels confirmed, inferred and unassigned. Windows mode is a gallery with desktop and monitor filters; window pictures are not captured, so each window shows its app's icon and title. Processes mode is the existing table and tree. Actions stay those of the inspector: inspect, open location, close gracefully, force stop with its confirmation.

Chrome tabs: not built in v3. Reading tabs needs a browser extension with a native messaging host or a local listener, which is a separate security design. Recorded as deferred.

### Dev Environment Manager: previews

Compact preview cards (thumbnail, name, framework, URL, status, CPU, RAM, processes). After a 300 ms hover delay a card expands from its own rectangle to most of the content area over about 500 ms with an ease-out curve. The expanded view shows the thumbnail first, then a live sandboxed preview loaded once and kept within the `max_live` cap, beside a resource panel (CPU, RAM, per-process list, uptime from process start times, ports, runtime). Leaving the expanded area collapses it unless it is locked. Click locks it into the workspace: toolbar (URL, refresh, desktop/tablet/phone widths, zoom, full screen, open in browser, back to gallery) and an inspector with Overview, Runtime, Processes, Network and Logs (logs are not captured by Command Center and the tab says so). Backend-only projects show service status and a manual health check, never a fake page. Focus and Enter do the same as hover and click.

### Storage Explorer: spatial

Levels: This PC, drives, then folders, each showing only the immediate children. The current object sits ahead of the camera; its children are laid out as labelled slabs in front of it, largest first, capped at 30 with an aggregated "others" slab. Hover (or keyboard focus) on any object at any level moves it forward, highlights it and opens a details panel over the right 60 % while the camera's view offset keeps the scene centred in the left 40 %. Click enters: the camera moves into the object, the new children emerge from it. Backspace, Escape, the parent control and the breadcrumb move outward along the same path. Sizes come from the read-only folder cache with scan time; unmeasured folders say so and offer "Measure". List and treemap remain as the analysis view.

### Insights and History: 2D

Heading and range, summary metrics, CPU, memory, GPU, disk and network charts, application history, a chronological event timeline with severity, subject and search filters, evidence on each event, and links to the subject's section.

### Settings: 2D

Fixed category sidebar (General, Monitoring, Applications, Development, Storage, Preview Engine, Safety and Actions, Appearance, Performance, Data and Privacy), search across every setting, per-category reset, restore all defaults with confirmation, version. Changes save immediately after validation in Rust, with a visible saved state; list fields save when they lose focus. Import stays a reviewed step.

## 5. Progress log

Entries are added per phase with what changed, tests run and their results.

### Phase 2: Home corridor (2026-11-14)

- `src/three/kit.ts`: shared stage (owned canvas, capped pixel ratio and frame rate, loop paused while hidden, full disposal), text textures, damping helpers. Fixes F1.
- `src/three/corridor.ts` replaces `gateHall.ts`: floor, walls, ceiling ribs, end wall; six arches with pillars, lintel name plate, recess, portal pattern and floor light, alternating left and right. Wheel, arrow keys, W/S and the gate rail move between stations; input stops, the walk settles on the nearest gate. Raycast hover, click or Enter turns the camera into the gate and through the portal, then the section opens. Reduced motion snaps and opens at once. 2D grid when WebGL is off or fails.
- `src/pages/Home.tsx`: caption anchored beside the gate in view (kept clear of header and rail), gate rail as the accessible control and progress indicator.
- Checked in GPU-backed headless Edge at 1440x900 and 900x620: entrance, walking, hover, entry through the Storage gate; no console errors.

### Phase 3: Resource Manager (2026-11-14)

- Backend (`telemetry/src/desktop.rs`): windows now report focus, minimised state, monitor number and virtual desktop (`IVirtualDesktopManager`, documented). Windows on other desktops are included only when Windows confirms the desktop; other cloaked windows stay excluded. New `focus(handle, pid)` re-checks the owner first.
- Backend (`telemetry/src/icon.rs`, `app_icons` command): a program file's own icon, PNG-encoded with the `png` crate already built for Tauri, cached per path, local `.exe` paths only. New `focus_window` command. Both added to the app manifest and the main window's capability only.
- Frontend: `src/pages/Resources.tsx` rebuilt around summary tiles and four modes. Application cards reveal windows, desktop and monitor, a one-minute CPU line, sustained and peak CPU and attribution on hover, focus or the + button, drawn over the next row so the grid never reflows. Projects mode separates confirmed processes (counted) from apps whose window titles name the folder (likely, not counted) and lists development runtimes outside any project. Windows mode is a gallery with desktop and monitor filters; window pictures are not captured and the page says so. Processes mode is the existing table and tree. The inspector gained "Switch to" per window.
- Tests: `src/lib/resources.test.ts` (6 tests: title matching, desktop labels, ordering, state). Rust: 88 telemetry tests pass, including new checks that every window has a monitor, at most one is focused, other-desktop windows carry a desktop id, wrong-owner focus is refused, and explorer.exe yields a transparent colour icon. Clippy clean.
- Chrome tabs: deferred (needs an extension and native messaging host, a separate security design).

### Phase 4: Dev Environment Manager (2026-11-14)

- `src/components/DevPreview.tsx`: the expander. After 300 ms of hover a card grows from its own rectangle to nearly the whole content area in 500 ms (`--ease-out`); clicking, or clicking into the embedded page, locks it into the workspace (toolbar with gallery, URL, desktop/tablet/phone widths, zoom, refresh, full screen, open in browser; inspector with Overview, Runtime, Processes, Network, Logs). The preview slot and its sandboxed iframe are one DOM node for the expander's life, so growing, locking and closing never reload the page; up to `max_live` expanders stay mounted and hidden. The live page loads only after the growth finishes, over the thumbnail. Backend-only projects show ports and a manual health check with its time instead of a page. Logs say plainly that server output isn't captured. Uptime comes from the oldest member's start time.
- `src/pages/DevEnvironments.tsx`: compact preview cards (thumbnail taken only when on screen, status, uptime, URL, CPU, memory, processes), shared services, stopped projects, the existing confirmation dialogs for stop, restart and force stop. Click or Enter opens the workspace directly, so keyboard and touch don't depend on hover. The old full-screen `PreviewViewer` is replaced by the workspace.
- Fixed during testing: after closing, the shrinking preview uncovered its card under the pointer and reopened; a closed card now ignores hover until the pointer leaves it.
- Tests: `src/lib/format.test.ts` (start time conversion, durations). Checked in Edge: hover growth, collapse on leaving, lock, Escape, re-hover, live page loaded once.

### Phase 5: Storage Explorer (2026-11-14)

- `src/three/storageSpace.ts`: levels as amphitheatres (tiers of 3, 4, 5... rising and receding, largest in front, spacing from the widest object, at most 30 objects plus an aggregated "N more"). Objects: a This PC monolith, drive slabs with a usage bar, folder slabs with a tab, thin file cards, notes for empty, denied and unreadable folders. Thickness follows size on a log scale clamped between 1 MB and 1 TB; labels say exact sizes are in the panel. Entering carries the level past the viewer while the chosen object comes closest and the children emerge from where it stood; going out, the level recedes into a point and the parent returns from behind. The floor moves with the journey. Hover follows pointer movement only, so the view shifting under a still pointer never changes the focus. The panel shifts and zooms the projection (view offset) so the scene stays in the left 40 %.
- `src/views/StorageSpace.tsx`: trail This PC, Drives, folders; breadcrumb with "Out"; ← → focus, Enter in, Backspace out, Escape closes the panel then goes out. Details panel over the right 60 % for every kind: This PC (capacity, used, free, each drive, a note that drive health isn't read), drive and folder (measured size and age, stale flag, folders and files here, measured contents by kind from names, unmeasured count, largest folders and files, Measure, Open in File Explorer), file (size, type, path, modified, link and cloud flags). One directory read per hovered folder, cached for 30 s; measuring stays a separate, cancellable action. "N more" and "List and map" open the existing list and treemap at the same folder. Without WebGL the tab explains and the list view remains.
- `src/lib/storage.ts`: shared helpers moved out of the page (category from name, rows, category totals, weight, breadcrumbs) with tests (`src/lib/storage.test.ts`).
- **2026-11-17, superseded by a card view.** The Explore tab no longer uses the 3D scene above; `src/three/storageSpace.ts` is left in the tree but nothing imports it. `src/views/StorageSpace.tsx` now draws each level as glass cards (DOM and SVG, no WebGL): the open folder's card on top, its largest entries as cards in a grid sized to the window, the rest folded into one "N more" card that opens List and map. Connectors run from the open folder to each card, thicker for a bigger measured share; dotted for unmeasured folders. Entering grows the clicked card into the next level's header and the children spring out of it; going out folds them back and the header returns to its card; the previous level sinks back and blurs. Cards show measured size and share only (unknown stays "Not measured"), a Measure button on unmeasured folders, and a strip of the biggest measured entries inside once that folder's listing is cached (read in the background for at most 6 cards per level). Hover shows details beside the card; the toolbar keeps Measure, Open in File Explorer and List and map. Wheel: one level per gesture (`wheelGate` in `src/lib/cards.ts`, tested), so trackpad momentum or a stall while a level opens can't skip levels. Keys: arrows choose, Enter opens, Backspace or Escape goes out. Reduced motion turns the motion and connector pulses off. Checked in the browser preview with mock data at 1440×900, 1280×600 and the 860×560 minimum window; not yet checked in the release build or against real large folders.
- **2026-11-21, 3D back as an option.** A Cards/3D switch on the Explore tab (remembered in `localStorage`, Cards by default) brings the scene back through `src/views/StorageSpace3D.tsx`: eye-level camera, rounded slabs, tiers raised so the row in front does not hide the next, and the side-panel zoom removed. With 3D off in Settings or no WebGL it shows a note pointing to List and map. Checked in the browser preview with mock data at 1440×900 (This PC, Drives, C: with about 30 folders, hover details, Backspace out, reload keeps the choice, switching to Cards removes the canvas); at 390 px wide the scene is cropped at the sides. Not yet checked in the release build.
- Checked in Edge: hover This PC opens the panel and shifts the scene, entering and leaving with keys and clicks at three depths.

### Phase 6: Insights and History (2026-11-14)

- `src/pages/Insights.tsx`: heading and range, summary, history charts, application history, and a chronological event timeline with severity, subject kind and search filters; each event keeps its evidence and links to its subject's section.
- `src/components/Findings.tsx`: one findings list shared by Insights and the Overview.
- `src/lib/events.ts`: `filterEvents` moved out of the page, with tests (`src/lib/events.test.ts`).
- Backend: project start and stop events (`telemetry/src/rules.rs`), primed on the first sample so already-running projects don't log as starts, and stops debounced. Rust test `project_log_primes_then_reports_starts_and_debounced_stops`.

### Phase 7: Settings (2026-11-14)

- `src/pages/Settings.tsx`: category sidebar, search across every setting (rows that don't match hide, and so do panels left empty), changes saved immediately after validation in Rust with a visible "Saved" state (and a note when a value was moved into its allowed range), per-category reset and "Restore all defaults", both behind a confirmation, and the version. Import stays a reviewed Apply step.
- Backend: `general.start_page` (Home corridor or PC overview), defaulted so older saved records still load, unknown values refused. Rust test `start_page_defaults_for_old_records_and_rejects_unknown_values`.

### Phase 8: PC Overview helix (2026-11-14 to 2026-11-15)

- `src/three/helix.ts`: System Core column, seven destination spheres on one rising turn, camera and look-at on arc-length sampled CatmullRom curves, world-up so there is no roll. Wheel moves a target that the camera eases to; one notch (120) is just over half a step, and once input pauses the journey always settles on the nearest destination (first version could park between two after a single notch). Only the arrived sphere takes hover. Telemetry only updates uniforms.
- `src/pages/Overview.tsx`: seven-step rail (on a backdrop so it stays legible over the core), labels that follow the spheres, analysis panel beside the arrived sphere (hover, or click/Enter to pin), Live traces, Hardware and Connections as overlays, 2D list of the same panels when 3D is off or fails. The warning tint matches the CPU colour (`--color-warn` and `--color-cpu` are both `#f2b84b`), so a destination needing attention also says "Needs attention" in its label and the heading.
- Backend: system uptime added to the stream frame (`telemetry::system::uptime_seconds`).
- Checked in GPU-backed headless Edge at 1440x900 and 900x620: start, one-notch scroll landing on CPU, arrow keys, pinned panel, End to the top, scroll back down. Below about 500 px wide the panel's readouts truncate; the app window's minimum width is 860 px, so this only affects the browser preview.

### Phase 9: Integration and polish (2026-11-16)

- Fast checks on the v3 tree: `tsc --noEmit` clean, 34 vitest tests pass.
- Release build (`npx tauri build --bundles nsis`) passed in 2 min 07 s; v0.2.0 installer rebuilt, unsigned, not installed.
- `scripts/e2e.mjs` on the release exe: no console errors; Home corridor with 6 gates, Overview starts at 01 System health and settles, Resource manager, Dev environments (2 projects, no thumbnails because neither serves a page), Storage, Insights, Settings all render; preview iframe still refused every app command. Two v2 selectors in the script updated (gate rail is `nav[aria-label=Gates]`; Overview reports its step and rail instead of v2 top-app buttons).
- First run showed the Overview stopped at "05 Storage · travelling"; the rerun with no input on the window started and stayed at 01, so that was stray input, not a fault.
- `scripts/e2e-actions.mjs` on throwaway targets: close (mshta window), force stop (ping), project restart (new terminal window, new server PID) and project stop all succeeded, each with its toast and audit entry, no errors. A first run lost the restarted server before the stop step (its card had vanished, Stop was never clicked); the rerun with nothing touched passed, so that was outside interference, likely the restart's terminal window being closed.
- `scripts/measure.mjs`, 30 s per page, release exe: 3D home 4.7 % of machine CPU, 272 MB private; PC overview 5.2 %, 260 MB; Resource manager 2.2 %, 222 MB; backend 13.5 to 16.4 MB. Measured while the PC was at about 90 % memory and other load.
- Rust, from PowerShell: `cargo test -p telemetry` 89 + 3 passed; `cargo test --release -p command-center --features tauri/custom-protocol` 17 passed; `cargo clippy --workspace --all-targets -- -D warnings` clean.
- Still unverified: other Windows machines, high DPI and multi-monitor, sleep/resume and long soak runs (see CLAUDE.md section 13).

### Visual redesign: the register (2026-11-21)

- The owner rejected the v3 look as generic AI styling (gradients, glowing buttons, glass, weak type). Replaced with one visual world, recorded in `DESIGN.md`, `PRODUCT.md` and `.impeccable/surfaces/src-app-tsx.md`: archive-board slate ground, warm card-stock ink, pigment-ink metric colours, hairline rules, small radii, no gradients, glow, glass or blur anywhere, including the 3D scenes.
- Type: Schibsted Grotesk and JetBrains Mono (fontsource, self-hosted) replace Archivo and Cascadia Mono. No global `tabular-nums`: this face's tabular set widens the period and comma.
- Signature: a selected or opened record (app card, mode tile, selected tab, focused storage card, current rail tab) turns to card stock by redefining the colour tokens on that element, so its contents follow without per-component colours. Open app cards show the package or program path in mono.
- The section rail is now visible at rest as a strip of drawer tabs and opens to full labels on hover or focus (it was hidden off-canvas behind a 4 px handle). Force actions are marked in alarm colour at rest. Text glyphs used as icons are drawn SVGs.
- Helix and corridor: flat lambert-shaded slate with ink markings; translucent core, fresnel rim glow, emissive frames and portal haze removed.
- Checked in the browser preview with sample data at 1440×900 and 860×560: `tsc`, 47 vitest tests and `vite build` pass; an independent design review ran two fix rounds.
- Release build (`npx tauri build --bundles nsis`, v0.3.0, unsigned) on this PC: `scripts/e2e.mjs` visits every section on real data with no JavaScript errors and the preview iframe still refused every app command; `scripts/e2e-actions.mjs` close, force stop, project restart and project stop all succeeded on throwaway targets, each with its toast and audit entry, nothing left running.
- `scripts/measure.mjs`, 30 s per page: 3D home 4.1 % of machine CPU, 281 MB private; PC overview 3.6 %, 263 MB; Resource manager 0.7 %, 244 MB; backend 13.6 to 16 MB. CPU is below the phase 9 run, memory 9 to 22 MB above it; machine load differed between runs. GPU cost was not measured separately. Rust code is unchanged, so the Rust tests and clippy were not rerun.
