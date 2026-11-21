# System Command Center — Project Instructions

## 1. Mission and product definition

You are working on **System Command Center**, a Windows-native desktop command centre for understanding and managing a developer's computer.

This is not a generic Task Manager clone and not merely a system-monitoring dashboard. Its defining capability is **system and developer-workflow intelligence**: it connects hardware telemetry, application identity, process relationships, development projects, local services, previews, storage usage and historical evidence into one coherent interface.

The product must help a developer answer:
- What is happening on this computer right now?
- Which applications and projects are responsible?
- Which processes belong together, and how confident are we?
- Which development servers, runtimes, ports and services are active?
- What is consuming disk space, including inside development projects?
- What changed over time, and what evidence supports that conclusion?
- What safe action can I take, and what exactly will it affect?

**Product priorities, in order:**
1. Correctness, trustworthy attribution and evidence.
2. Safety, privacy and least privilege.
3. Useful application/project-level understanding.
4. Fast, responsive and reliable interaction.
5. Visual quality and polish.

Never sacrifice the first four to achieve the fifth.

## 2. Read before changing anything

Before making a meaningful change, inspect the relevant existing implementation and tests. Start with:

- README.md — current product behaviour, safety promises and build commands.
- docs/ARCHITECTURE.md — telemetry sources, measurement provenance, sampling tiers, system architecture and known measurement limits.
- docs/IMPLEMENTATION_PLAN.md — original implementation decisions and results.
- docs/V2_PLAN.md — V2 information architecture, identity model, safety model, implementation status, test evidence and unverified scenarios.
- src/lib/types.ts and src/lib/store.ts — frontend data contracts and state flow.
- src-tauri/src/ — Tauri commands, streaming and persistence.
- telemetry/src/ — Windows collection, process attribution, development detection, controls and storage scanning.
- Relevant page, view, component and test files.

Do not assume a feature is absent because you have not found it in the first file. Trace the full path: UI → frontend state/IPC → Tauri command → telemetry implementation → returned model → UI rendering.

Do not replace an existing architecture with a new abstraction before understanding why it exists.

## 3. Product information architecture

The application has seven primary sections. Preserve their distinct responsibilities and the shared design language.

### 3.1 Home — 3D Gate Hub

- Immersive 3D gate hall with six navigable gates for the functional areas.
- Camera movement and gate-entry transitions.
- Keyboard navigation and predictable shortcuts.
- A robust 2D fallback when WebGL/3D is unavailable or reduced motion is enabled.
- The 3D scene must only run while Home is visible; cap frame rate and pixel ratio, and dispose resources when leaving.
- Never let a graphics failure produce a blank screen or block access to the rest of the application.

### 3.2 PC Overview — computer at a glance

Present a useful, evidence-based summary of:
- CPU utilization and trends.
- RAM consumption, availability and memory pressure.
- GPU utilization and memory where supported.
- Disk usage and read/write activity.
- Network activity.
- Top resource-consuming applications.
- Detected running development projects.
- Evidence-backed findings, warnings and observations.
- Hardware information, live traces and connection/port views.
- Contextual quick actions such as inspect, close, open folder or navigate to the relevant section.

Do not turn this into a wall of charts. Prioritize current health, what is responsible, what needs attention and the next useful action.

### 3.3 Resource Manager — application intelligence

The unit of understanding is the **application**, not an unstructured list of executable names.

- Group related processes using package identity, executable path, process ancestry and other explicit evidence.
- Show whether attribution is confirmed, inferred or based only on a weaker fallback.
- Show application instances, visible windows when identifiable, and process trees.
- Rank applications by RAM and CPU.
- Distinguish current CPU, sustained CPU and peak CPU.
- Preserve access to individual process-level details and the all-processes table.
- Support inspection and graceful application closing.
- Force termination is a separate, explicitly confirmed action.
- Protect critical Windows processes, Command Center itself and user-protected processes.
- Re-check process identity immediately before any state-changing operation.

Application totals must not double-count a process. Private working set is used for application RAM totals; do not sum working sets that include shared pages.

Browser processes can be grouped as an application, but **do not claim accurate per-tab resource attribution** unless a trustworthy browser-specific source is implemented.

### 3.4 Dev Environment Manager — development runtime intelligence

This section is a core differentiator. It should connect processes and local services to the projects that created them.

- Detect running projects from runtime/process evidence and project manifests.
- Recognize runtimes such as Node.js, Python and Java.
- Detect frameworks and tools such as Vite, React, Next.js, Flask, Django and FastAPI where evidence supports the classification.
- Group related frontend, backend, database, script and helper processes into project/service relationships.
- Display CPU, RAM and process counts per project.
- Show ports, bind addresses, service details and conflicts.
- Include project thumbnails and interactive previews for eligible local frontends.
- Provide project folder and terminal access.
- Support project stop and restart with identity checks, safe console handling and clear confirmation.
- Keep previously detected stopped projects visible, with their status clearly distinguished from running projects.
- Keep shared services visible when they cannot confidently be attributed to one project.
- Provide manual health checks and report their actual result and timestamp.

Do not assign a process to a project merely because its parent happens to be an editor or shell. Use the project's working directory, launch evidence, runtime classification, listening behaviour and process ancestry as appropriate. Show confidence and explain uncertain attribution.

A port number alone does not prove which project owns a service. Never stop a process merely because it occupies a port.

### 3.5 Storage Explorer — understand disk usage

Storage analysis is **read-only**.

- Navigate drives, folders and files through a clear hierarchy and breadcrumbs.
- Provide list and treemap visualizations.
- Show folder properties, file/folder counts, measured size and scan timestamp.
- Identify large directories and files.
- Show cached measurements as cached, including their age.
- Support analysis of development project storage, split into source, dependencies, build output, caches, logs and version control where classification is supported.
- Allow explicit scans of selected roots and cancellation.
- Respect ignored-folder settings consistently across general and project-specific scans.
- Do not follow junctions/reparse points or cloud-only placeholders as if they were ordinary local content.
- Explain denied, skipped, incomplete, cancelled and stale measurements.

**Never delete, move, rename, rewrite or clean user files from Storage Explorer.** Do not add cleanup behaviour as a convenience feature. If a future cleanup workflow is ever explicitly requested, treat it as a separate high-risk product feature requiring a separate design and explicit approval—not an extension of scanning.

A treemap is preferred over a 3D folder model because area comparison must remain accurate and readable.

### 3.6 Insights & History — understand behaviour over time

- CPU and RAM history with selectable ranges supported by configured retention.
- Application-level resource history.
- Historical comparisons and summaries.
- System findings, warnings, resource spikes and sustained-usage observations.
- Evidence and subject association for each finding.
- Configurable retention and clear handling of unavailable historical data.

A finding is not an AI-generated guess. It must be derived from a rule or observable evidence. Explain the condition, time window, measured values, threshold/source and affected application/project where known. Distinguish a current condition from a historical event.

Historical identity must be stable enough to avoid merging unrelated applications just because their display names match. Do not treat a display name as a durable identity key.

### 3.7 Settings — central control panel

Settings are grouped into:
- Monitoring: sampling intervals, thresholds and retention.
- Applications: exclusions, protected processes and grouping.
- Development: project roots, detection and exclusions.
- Storage: ignored directories and scan behaviour.
- Preview: embedded preview preferences and allowed hosts.
- Safety: confirmations, protected targets and audit history.
- Appearance: theme, animations and 3D quality.
- Performance: background activity and resource limits.
- Data: export, import and reset.

Every visible setting must be wired to real persisted behaviour. Avoid decorative toggles that do nothing. Validate imported data, preserve safe defaults and explain destructive or irreversible data-reset effects before proceeding.

## 4. Truthfulness and measurement provenance

Trust is a core product feature. Every displayed metric must preserve its source and quality.

Use the existing provenance model:
- Measured: directly collected from a source.
- Derived: calculated from measured values or deltas.
- Estimate: approximate or indirect.
- Unavailable(reason): not obtainable, unsupported or invalid.

Rules:
- Never render missing, denied, unsupported or invalid data as 0.
- Label estimates and derived values clearly.
- Show why a value is unavailable when the reason is known.
- Do not imply all metrics update at the same frequency.
- Calculate rates using actual elapsed time, not merely the configured sampling interval.
- Discard samples made invalid by sleep/resume or counter resets rather than fabricating a trend.
- Do not combine incompatible metrics or sources into a misleading total.
- Keep units, time windows, adapter scope and aggregation rules explicit.
- Do not present a firmware thermal-zone estimate as a CPU-core or GPU temperature.
- Do not sum GPU engine percentages as if they were one utilization value.
- Do not sum per-process GPU memory if the source semantics make that total invalid.
- Keep process I/O labelled as process I/O unless it is proven to be physical disk I/O.
- Distinguish CPU time-based utilization from utility/frequency-scaled utilization.

If a collector fails, that collector should report unavailable data while independent collectors continue. One bad sensor or API must not take down the whole monitoring stream.

## 5. Process and application identity rules

- A process identity is (PID, create_time), not PID alone. Windows reuses PIDs.
- Keep high-precision Windows timestamps as strings across JSON/JavaScript boundaries where numeric precision would be lost.
- Validate parent-child chronology before accepting ancestry. A parent PID that started after a child is likely a reused PID and must not be followed.
- Each live process belongs to exactly one application/project attribution bucket at a time; totals must not double-count.
- Prefer package family identity when available, otherwise a normalized full executable path. Use name-only fallback only when necessary and label its weaker confidence.
- Use executable metadata carefully. Product/company/version metadata is not proof of a verified digital signature.
- Distinguish separate programs with the same filename using their installation paths or package identity.
- Treat helper attribution as inferred unless direct evidence confirms it.
- Keep application identity separate from application instance identity.
- A missing path or denied access is not evidence that two unrelated processes are the same program.
- Do not claim browser-tab ownership or per-window resource usage from process-level data.

## 6. Development project attribution and service controls

- Resolve project roots from real working directories and recognized project manifests such as package.json, pyproject.toml, requirements.txt, pom.xml, build.gradle and .git.
- Use runtime, command/script location, working directory, process ancestry and socket ownership together.
- Do not classify every Node/Python/Java process as a development server.
- Do not classify an MCP/tool helper as a project's backend without evidence that it is project tooling.
- Do not guess a framework from a port number alone.
- Distinguish loopback-only binds from all-interface binds. localhost does not always mean a service is inaccessible from other devices.
- Represent shared services and unknown services honestly.
- Docker, WSL and Spring Boot detection must be validated on real installations before being described as fully reliable.
- Health checks are currently manual; do not imply continuous automatic health monitoring unless implemented and verified.
- For project stop/restart, identify the exact project members and understand shared-console implications before sending Ctrl+C.
- Never send Ctrl+C to a shared console when unrelated processes may be affected.
- If a graceful stop fails, report that it is still running. Offer force stop separately with explicit confirmation.
- Restart only when the original launch command and working directory can be reconstructed safely. Do not invent missing command arguments.

## 7. Safety, privacy and permissions

The app should run as a normal user without administrator rights by default. Do not silently elevate privileges or install a background service.

**Read-only by default.** Monitoring, inspection, history viewing and storage scanning must not mutate the user's system.

For state-changing actions:
- Require a direct user action.
- Explain the target and consequence before confirmation.
- Re-identify every target immediately before acting.
- Validate PID plus process creation time; never trust a stale PID.
- Refuse protected and OS-critical processes. No UI override may bypass hard-coded critical-process protection.
- Protect Command Center from terminating itself.
- Use graceful close before force termination where appropriate.
- Make force stop visually and behaviourally distinct from graceful close.
- Log relevant actions to the audit history, including outcome/failure, without storing secrets.
- If identity changes or validation fails, abort safely.

Additional security rules:
- Keep Tauri capabilities least-privileged and restricted to the main local application window.
- Embedded preview pages must never receive access to privileged Tauri commands.
- Keep preview origins restricted to explicitly allowed loopback hosts/ports. Do not broaden CSP or allow arbitrary remote origins for convenience.
- Validate every IPC argument in Rust, even if the frontend validates it too.
- Validate paths as absolute, local, existing paths where required; reject unsafe network paths and traversal.
- Validate URLs against loopback/allowlist policy.
- Clamp numeric settings and cap collection sizes.
- Never persist full command lines. Redact password/token-like values in any UI display.
- Do not collect file contents during storage analysis.
- Do not transmit telemetry to a remote service unless the user explicitly requests and approves a separately designed feature.
- Do not add analytics, crash reporting, cloud sync or external network calls silently.

## 8. Preview engine rules

- Interactive previews are for local development frontends, not arbitrary websites.
- Load previews on demand; do not spawn a renderer for every detected service.
- Cap simultaneous live previews and unload them when no longer needed.
- Keep thumbnails and interactive previews distinct.
- Use isolated temporary browser profiles for thumbnail capture.
- Cache thumbnails with clear freshness information.
- Do not leave headless browser processes or temporary profiles running after capture.
- Enforce sandboxing and loopback-only CSP.
- Embedded content must not access app commands, internal state or privileged APIs.
- If embedding fails or is disabled, explain why and offer to open the local page in the user's default browser.
- Backend-only services should show status/port/probe information, not a fake browser preview.

## 9. Storage scanning rules

- Scan only user-selected or configured roots.
- Scanning reads names and metadata/sizes; it must not read file contents.
- Do not follow symlinks, junctions, reparse points or cloud-only placeholders.
- Handle access denied, disappearing files, cancellation and partial results without crashing.
- Do not silently interpret an incomplete scan as a complete total.
- Cache scan results with timestamps and clearly label stale measurements.
- Avoid duplicate accounting for nested roots and overlapping categories.
- Apply ignore rules consistently in every scan path, including project-specific breakdowns.
- Make expensive scans cancellable and keep them off the UI thread.
- Do not run a full-disk scan automatically on startup.

## 10. UI/UX and visual quality

The product should feel like a serious, premium developer workstation—not a toy dashboard or a generic admin template.

- Preserve the existing design system, typography, tokens, spacing and component conventions. Inspect src/app.css and existing components before changing styles.
- Use strong hierarchy: system state first, responsible application/project second, evidence/details third, action last.
- Dense data is acceptable when it is structured, scannable and progressively disclosed.
- Use consistent status semantics for healthy, warning, critical, inferred, stale, unavailable and protected states.
- Charts must have readable units, axes, time ranges, legends and empty states.
- Tables with large process/service/folder lists must remain virtualized or otherwise performant.
- Keep filters, sorting and selected details stable while live data refreshes.
- Avoid layout shifts from streaming updates.
- Do not animate every number or constantly pulse the interface. Motion should communicate navigation, state change or hierarchy.
- Respect reduced-motion preferences.
- Keyboard navigation and focus visibility are required, including the 3D gate hub.
- Design useful loading, empty, denied, stale, error and unsupported states; never leave a blank panel.
- Keep mobile/responsive considerations sensible, but prioritize the desktop Windows form factor.

## 11. Performance and resource discipline

Command Center must not become the resource problem it is meant to diagnose.

- Keep collection tiered and bounded: fast system/process metrics, slower sockets/services and volume/sensor data, on-demand details and scans.
- Use one coordinated collector where the architecture expects it; avoid duplicate polling loops.
- Stream only the data needed by visible sections.
- Use bounded ring buffers, bounded history retention and batched database writes.
- Avoid unnecessary React-wide rerenders; use the existing external-store/subscription patterns.
- Virtualize large tables.
- Keep chart rendering efficient; the project uses uPlot rather than SVG-heavy charting for live traces.
- Keep the 3D hall lazy and disposable.
- Limit live preview renderers and thumbnail captures.
- Do not perform filesystem traversal, process enumeration or expensive Windows API work on the UI thread.
- Measure the app's own CPU and memory after substantial rendering, streaming or collector changes.
- Avoid adding dependencies without a concrete need and a measured benefit.

## 12. Architecture and implementation conventions

Current stack:
- Windows desktop shell: Tauri 2.
- Backend and telemetry: Rust workspace.
- Frontend: React 19, TypeScript, Vite and Tailwind CSS 4.
- 3D hub: Three.js directly.
- Charts: uPlot.
- Large tables: TanStack Virtual.
- History/settings persistence: SQLite through the Rust/Tauri backend.

Repository structure:
- src/pages/ — main sections.
- src/views/ — focused panels and detailed views.
- src/components/ — reusable UI and inspectors.
- src/three/ — 3D gate hall.
- src/lib/ — types, state, formatting and pure logic.
- src/dev/mock.ts — browser-only sample data.
- src-tauri/src/ — Tauri commands, history, model and streaming.
- telemetry/src/ — Windows collection and system intelligence.
- scripts/ — real-app end-to-end and performance harnesses.
- docs/ — architecture and implementation evidence.

Rules:
- Keep Windows API access in Rust, not browser JavaScript.
- Keep business logic testable outside UI components.
- Keep Tauri command inputs validated in Rust.
- Preserve type safety across Rust serialization and TypeScript models.
- Treat timestamps and identifiers carefully at the Rust/JavaScript boundary.
- Avoid duplicating state between frontend storage and SQLite.
- Keep mock data clearly separated from real telemetry. Never let mock values appear as live system facts.
- Do not add shell/filesystem/HTTP plugins or broader Tauri permissions casually.
- Keep Tauri commands restricted through the app manifest/capability model.
- Prefer small, focused changes that preserve working behaviour.

## 13. Known limitations and validation backlog

These are explicit caveats, not permission to pretend they are solved:

| Area | Limitation / required care |
|---|---|
| Browser intelligence | Browser application grouping exists; accurate per-tab resource attribution is unavailable. |
| Service health | Health checks are manually triggered, not continuous. |
| Docker, WSL, Spring Boot | Detection needs validation on real installations; do not claim full support based only on fixtures. |
| Application history | Historical identity needs care when names change, collide or installations move. |
| Project controls | Individual-service stop/restart selection needs improvement; avoid acting on ambiguous project membership. |
| Storage | Ensure ignored-folder rules are consistently applied to project-specific scans. |
| Hardware portability | Validate sensors, GPU adapters, high-DPI, multi-monitor and other Windows machines before broad claims. |
| Lifecycle | Sleep/resume, network-adapter changes and long-running stability require real validation. |
| Packaging | Installer is currently unsigned; do not imply code signing or publisher verification. |

The V2 plan reports all seven sections as implemented and records real-app checks on the current development PC. That does **not** mean every Windows version, hardware configuration, runtime, service type or edge case has been verified. Always distinguish:
- Implemented in code.
- Covered by automated tests.
- Tested in the real application on this machine.
- Validated on other machines/installations.
- Not yet verified.

Update docs/V2_PLAN.md when validation status or known limitations materially change. Never delete a limitation merely because a fixture test passes.

## 14. Testing and verification

Use the narrowest relevant tests during iteration, then run the full verification suite for integrated changes.

From the repository root:

~~~powershell
npm test
npm run typecheck
npm run build
cargo test -p telemetry
cargo test --release -p command-center --features tauri/custom-protocol
cargo clippy --workspace --all-targets -- -D warnings
npx tauri build --bundles nsis
~~~

Real-app validation scripts:

~~~powershell
node scripts/e2e.mjs target\release\command-center.exe <screenshot-folder>
node scripts/e2e-actions.mjs target\release\command-center.exe <screenshot-folder>
node scripts/measure.mjs target\release\command-center.exe <work-folder> 30
cargo run --release -p telemetry --bin probe -- --apps
~~~

Use throwaway processes/projects for tests that close, stop, restart or terminate anything. Never use the user's active work, important applications or system processes as test targets.

For every feature change:
1. Identify the user-visible behaviour and the underlying data/control path.
2. Add or update unit tests for logic and safety conditions.
3. Add integration/E2E coverage for important UI-to-backend behaviour.
4. Test failure, denied access, stale identity, missing data and cancellation paths.
5. Build and type-check.
6. For Windows-specific functionality, test against the real Windows API when feasible; label fixture-only validation honestly.
7. Update the relevant documentation and limitations.

Do not claim a test passed unless it was actually run and its result observed.

## 15. Change workflow

Before implementation:
1. Restate the concrete user problem and expected outcome.
2. Inspect the relevant page, model, Rust command, telemetry source and tests.
3. Identify risks to measurement correctness, process identity, permissions, user data and performance.
4. Check whether the feature already exists in another layer.
5. Propose the smallest coherent implementation.

During implementation:
- Preserve existing public behaviour unless the request explicitly changes it.
- Avoid broad refactors bundled with feature work.
- Keep error states explicit and recoverable.
- Do not silently broaden privileges or introduce destructive operations.
- Do not replace real telemetry with mock data to make a screen look complete.
- Do not make claims that exceed available evidence.

After implementation:
- Run relevant tests, typecheck and build.
- Validate the real application for system-level changes.
- Report exactly what changed, what was tested, what remains unverified and any known risks.
- Update docs when architecture, behaviour, safety or validation status changes.

## 16. Definition of done

A change is not complete just because it renders.

It is complete when:
- The behaviour works end to end through the actual data/control path.
- Measurements and attribution communicate their confidence and limitations.
- No process or file is changed without explicit user intent and the required safeguards.
- Errors, denied access, unavailable data and cancellation are handled honestly.
- The UI remains responsive and does not create excessive system load.
- Tests and build checks pass.
- Documentation reflects the real implementation and validation status.

**Final product principle:** System Command Center should make a complex Windows development machine understandable and safely manageable. It must be accurate before it is clever, safe before it is powerful, and useful before it is visually impressive.
