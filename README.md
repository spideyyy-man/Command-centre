# Command Center

A real-time Windows system monitor for developers, built with Tauri 2, Rust and React. It shows what is using the CPU, GPU, memory, disk and network, and maps every listening port to a process, service and project folder.

Every number states how it was obtained. Estimates look different from measurements, and missing data says why instead of showing zero.

## Sections

The app opens on a 3D gate hall (a plain grid when 3D is off or unavailable). Ctrl+0 returns to it, Ctrl+1 to Ctrl+6 open a section.

| Section | Shows |
|---|---|
| PC overview | Health of CPU, memory, GPU, disk and network; the applications using the most; running projects; findings with their evidence; drives. Live traces, hardware and connections as tabs |
| Resource manager | Applications instead of executable names: Chrome's helpers, separate Claude Code sessions and the shells a program started are grouped by evidence and marked confirmed or inferred. Inspector with instances, windows and process tree. Close gracefully, or force stop after confirming. Every process as a table |
| Dev environments | Running projects with their frontend, backend, database and script processes, thumbnails and a live preview of frontends, and actions: folder, terminal, stop, restart. Listening ports as a table |
| Storage explorer | Drive to folder to file navigation with cached sizes and their age, a treemap, folder properties, and each project's split into source, dependencies, build output, caches, logs and version control |
| Insights and history | Current findings, a summary of any period up to the retention limit, system charts, per-application history and the warning log |
| Settings | Monitoring, applications, development, storage, previews, safety (with the audit log), appearance and performance. Export, import and restore defaults |

## Safety

- Nothing changes without an explicit action. Close asks an app's windows to close; force stop and project stop need confirmation, re-check each process's identity just before acting, and refuse critical Windows processes and anything on your protected list.
- A dev server is stopped with Ctrl+C only when nothing else shares its terminal; otherwise nothing is sent and force stop is offered. No process is ever stopped because of the port it uses.
- Every close, stop and restart can be recorded in an audit log.
- Previews load only pages on this computer, in a sandboxed frame with no access to the app's commands.
- Runs without administrator rights. Records only while open and doesn't start with Windows.
- Storage is read-only: names and sizes, no file contents, nothing deleted.
- Command lines are never stored, and values that look like passwords or tokens are hidden when shown.

## Build

Needs Node 22, Rust `stable-msvc` and Visual Studio C++ Build Tools. WebView2 ships with Windows 11.

```powershell
npm install
npm test
cargo test -p telemetry
cargo test --release -p command-center --features tauri/custom-protocol
npx tauri build --bundles nsis
```

The installer is written to `target\release\bundle\nsis`. The app installs per user and needs no administrator rights.

`npm run dev` previews the interface in a browser with sample data, for layout work only.

## Testing the real app

These drive the release build through WebView2's debugging port, with their own WebView2 profile, so an installed copy can stay open.

```powershell
node scripts/e2e.mjs target\release\command-center.exe <screenshot-folder>          # every screen, JS errors, preview isolation
node scripts/e2e-actions.mjs target\release\command-center.exe <screenshot-folder>  # close, force stop, restart, stop on throwaway targets
node scripts/measure.mjs target\release\command-center.exe <work-folder> 30         # Command Center's own CPU and memory per screen
cargo run --release -p telemetry --bin probe -- --apps                              # application grouping on this PC
```

See [docs/V2_PLAN.md](docs/V2_PLAN.md) for the v2 design and results, [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) for v1.
