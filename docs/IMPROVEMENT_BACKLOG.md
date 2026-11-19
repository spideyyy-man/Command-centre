# Improvement backlog (2026-11-19)

Found during the audit in [IMPROVEMENT_AUDIT.md](IMPROVEMENT_AUDIT.md) and deliberately not changed, ranked by priority.

| ID | Finding | Owner area | Priority | Why not now |
|---|---|---|---|---|
| H3 | `app_minute` is keyed by (minute, display name) with `INSERT OR REPLACE`: two apps with the same name overwrite each other, and history identity is the display name (conflicts with CLAUDE.md 3.6). `history_app(s)` commands take a name (A4-16) | history.rs, stream.rs, types.ts, Insights | P1 | Needs a schema migration (new key column) and IPC change; migrations need the owner's approval |
| H2 | Schema migrations are not re-checked under a lock; a first launch racing writer and reader can run `ALTER TABLE` twice and fail | history.rs | P1 | Needs `BEGIN IMMEDIATE` restructuring of V1/V2 scripts and their test |
| H5 | A corrupt database is never recovered: settings silently fall back to defaults and writes fail forever | history.rs | P2 | Needs a designed recovery (rename aside, tell the user) |
| H4 | `folder_cache` and `projects_seen` are never pruned | history.rs | P2 | Bounded by user actions; low growth |
| H6 | Minute averages divide by all samples even when a metric was missing in some | history.rs | P3 | Small bias only when a collector drops out |
| B-1 | GPU `total_pct` is labelled Measured though it is the busiest engine's value (derived) | gpu.rs | P2 | Label change touches the provenance model |
| B-2 | Dedicated and shared GPU memory summed across multiple render adapters | gpu.rs | P2 | One adapter on this PC; needs multi-GPU hardware to validate |
| B-3 | No backend flag for "adapter has no dedicated memory" (integrated); UI shows measured 0 | gpu.rs, model, Hardware.tsx | P3 | Needs DXGI adapter description |
| B-4 | Thermal `cpu_c` matches any zone named "cpu" (still labelled an estimate) | thermal.rs | P3 | |
| B-5 | `merge_name_only` joins unreadable-path processes to the one readable program with the same file name (marked `Basis::Name`); close to the "missing path is not evidence" rule | apps.rs | P2 | Deliberate and documented; changing it splits svchost into 100 entries |
| B-6 | `inferred_members` ignores name-matched members while the badge shows Path | model.rs | P3 | |
| B-7 | `redact` misses mysql-style `-pSECRET` | details.rs | P2 | `-p` is ambiguous for most programs |
| B-8 | Hard links are counted once per name | storage.rs | P2 | Detection needs a file handle per file (`shortcut:` comment in code) |
| B-9 | Cached folder records carry no incompleteness flag; a cached subtree with denied entries looks complete | storage.rs, history.rs | P2 | Schema change |
| B-10 | Monorepo lift covers npm workspaces and pnpm only, not Cargo workspaces | devenv.rs | P3 | |
| B-11 | A folder named like a framework (`vite-playground\server.js`) still matches that framework | devenv.rs | P3 | |
| B-12 | Listeners whose process isn't in the snapshot are dropped for one socket tick | devenv.rs | P3 | |
| B-13 | Thumbnail requests queue behind a mutex with no cap; captured pages may load external resources | preview.rs | P2 | |
| B-14 | Small race: a process could attach to the console between the shared-console check and Ctrl+C | control.rs | P2 | Inherent to console APIs |
| B-15 | Mapped network drive letters accepted by `local_path` (storage scans refuse them via `GetDriveTypeW`) | actions.rs | P2 | |
| B-16 | explorer.exe and the app's parent process are not protected from force stop | control.rs | P3 | Policy decision for the owner |
| B-17 | Home 3D doesn't fall back to 2D when the WebGL context is lost at runtime; pixel ratio not updated across monitors | src/three | P2 | |
| B-18 | Storage list rows show cached sizes without a per-row stale marker; Explorer path resets on tab switch | StorageExplorer | P3 | |
| B-19 | Process table "apps" mode groups by file name only | processes.ts | P3 | Resource Manager is the identity-aware view |
| B-20 | `src/lib/gaps.test.ts` "builds 5,000 rows quickly" fails on a cold first run on this PC (about 170 ms vs a 100 ms limit); it fails the same way on the unmodified `processes.ts` | tests | P3 | Wall-clock threshold on a loaded machine |
| B-21 | `src/three/storageSpace.ts` is unused | src/three | P3 | Owner decision pending |
| B-23 | e2e, e2e-actions and measure scripts can't attach on WebView2 157.0.4341.60: `--remote-debugging-port` from `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` is not applied | scripts | P1 | Needs a harness change (e.g. a debug-only `additionalBrowserArgs` path) or the per-exe WebView2 policy registry value, which would also affect the installed copy |
| B-22 | Main bundle is 1,106 kB (V2 recorded 446 kB with 3D split out): `Overview.tsx` statically imports the three.js helix since v3, so three.js loads at start even when 3D is off | Overview.tsx | P2 | Predates this audit; lazy-loading the helix like Home's corridor is the fix |
