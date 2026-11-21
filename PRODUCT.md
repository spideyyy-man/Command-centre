# Product

<!-- impeccable:product-schema 1 -->

> Written 2026-11-21 without an interview: the owner asked for the redesign to proceed without questions. Facts come from CLAUDE.md, README.md and docs/; lines marked *(inferred)* are readings of the owner's request, not confirmed answers.

## Platform

web

(A Tauri 2 desktop shell on Windows; the interface is a WebView2 page, so web conventions apply. Desktop windows first, minimum window 860×560.)

## Users

- A developer on their own Windows PC who runs several projects, local servers, editors and browsers at once and wants to know what the machine is doing and why.
- They open it alongside their work, often for minutes at a time, and come back to it through the day *(inferred from the owner's "never leaving it")*.

## Product Purpose

System Command Center explains a Windows development machine: hardware telemetry, which applications and projects are responsible, which processes belong together and how sure that is, which dev servers, ports and services are running, what is filling the disk, and what changed over time. It offers safe, confirmed actions (close, stop, restart) with identity checks. Success is a developer trusting what it says and acting on it without opening Task Manager, Resource Monitor or a disk tool.

## Positioning

It connects processes to the projects and applications that started them, with stated evidence and confidence, instead of listing executables. Every value carries its provenance (measured, derived, estimate, unavailable with a reason). No neighbouring tool combines project attribution, live previews of local frontends and read-only storage analysis with that honesty.

## Operating Context

- Windows 10/11, normal user rights, no elevation, no background service.
- Used beside an editor and terminals, on one or more monitors, in ordinary indoor light; long sessions *(inferred)*.
- Seven sections: Home (3D gate hall), PC overview, Resource manager, Dev environments, Storage explorer, Insights and history, Settings. Keyboard shortcuts Ctrl+0 to Ctrl+6.

## Capabilities and Constraints

- Read-only by default; storage analysis never changes files.
- Process identity is PID plus creation time; protected and critical processes are refused.
- Missing data is never shown as zero; estimates and derived values are labelled.
- Three.js scenes (Home, Overview helix, optional Storage 3D) with a 2D fallback, reduced motion and a "3D off" setting.
- Charts use uPlot; large tables are virtualised; the app must not become the load it measures.
- Stack: Tauri 2, Rust, React 19, TypeScript, Vite, Tailwind CSS 4.

## Brand Commitments

- Name: "Command Center" / "System Command Center".
- Fixed colours per metric channel (CPU, memory, GPU, disk, network) and status colours reserved for state; a user-selectable accent for focus and selection.
- The owner rejected the current look as generic AI styling: gradients, glowing buttons, flat text, weak font choices. They want it immersive, distinctive and professional, a place people stay in *(owner's words, 2026-11-21)*.

## Evidence on Hand

- Real telemetry only in the desktop app; the browser preview uses sample data from `src/dev/mock.ts`, labelled "Preview data".
- No customers, testimonials, benchmarks or code signing exist; none may be claimed.

## Product Principles

1. Accurate before clever: provenance and confidence are always visible.
2. Safe before powerful: actions name their target and consequence first.
3. Responsible party first: show the application or project, then processes, then evidence.
4. Quiet while healthy, clear when something needs a look.
5. Light on the machine it measures.

## Accessibility & Inclusion

Keyboard navigation and visible focus everywhere, including the 3D hall; reduced-motion and higher-contrast themes; no information carried by colour alone.
