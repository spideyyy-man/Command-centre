# System Command Center: Architecture

Status: built. See [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) for results per phase and section 7 below for what changed during the build.
Evidence date: 2026-11-09. All numbers below were measured on this PC at normal (non-elevated) rights unless marked otherwise.

**Measurement conditions.** The machine was under heavy load during the probe (CPU 70–98% busy, RAM about 93% full), so timings are realistic rather than best case. The probe called the same Windows APIs the Rust backend will use, through Python (`ctypes` and `psutil`). Rust timings still need confirming in Phase 2.

## 1. Environment

| Area | Finding |
|---|---|
| Machine | HP ProBook 440 G8 laptop, on AC at inspection |
| OS | Windows 11 Pro 10.0.26200, 64-bit |
| CPU | Intel i5-1135G7, 4 cores / 8 threads, no E-cores, one processor group |
| RAM | 2 × 8 GB DDR4-3200. 16.84 GB (15.7 GiB) usable. Page file 23.6 GB allocated |
| GPU | Intel Iris Xe (integrated, no dedicated memory), plus a virtual "Sharing Monitor" adapter |
| Storage | One Samsung 477 GB NVMe, healthy. C: NTFS 148/378 GB free. D: NTFS 69/96 GB free |
| Network | Wi-Fi AX201 up (115.6 Mbps link). Ethernet and Bluetooth disconnected |
| Rights | Administrator account running non-elevated (medium integrity); UAC can elevate |
| WebView2 | 157.0.4341.42 installed |
| Dev runtimes seen | Node (20 processes), Python (14), `javaw`, `mysqld` |
| Not present | Docker, WSL distros (`wsl.exe` exists, none registered) |
| **Build tools missing** | **rustc, cargo, rustup, MSVC compiler and linker, Visual Studio Build Tools, Windows SDK** |

## 2. What can be measured

Provenance is a first-class field in the data model (see section 4).

| Metric | Source | Status at normal rights | Evidence |
|---|---|---|---|
| Total CPU % | PDH `Processor Information` | **Measured** | `% Processor Time` agreed with `GetSystemTimes` within 0.5 points on all 8 samples |
| Per-core CPU % | PDH, 8 instances | **Measured** | All instances returned |
| CPU temperature | PDH `Thermal Zone Information` | **Firmware estimate only** | `cpuz` read 81 °C. ACPI zone, not a per-core sensor. No change across 3 quick reads |
| RAM used / available | `GlobalMemoryStatusEx`, PDH | **Measured** | 1.25 GB vs 1.55 GB available, read about 2 s apart under load. Needs a same-instant check |
| Commit charge | PDH `Memory` | **Measured** | 31.39 GB committed against 16.84 GB physical |
| Total GPU % | PDH `GPU Engine` | **Partly validated** | Query works (462 instances). GPU was idle, so non-zero accuracy is untested |
| Shared GPU memory | PDH `GPU Adapter Memory` | **Measured** | 1,092 MB on the Iris Xe adapter |
| Dedicated GPU memory | PDH `GPU Adapter Memory` | **Not applicable** | 0 MB: integrated GPU. Show "None (integrated)", not 0% |
| GPU temperature | D3DKMT perf data, ACPI `gfxz` | **Unavailable** | D3DKMT returns 0. `gfxz` read 25 °C beside an 81 °C CPU, so it must not be labelled GPU |
| Disk read/write bytes per second | PDH `PhysicalDisk` | **Measured** | 4.63 MB/s vs 4.50 MB/s from disk IOCTL counters (2.9% apart, different windows) |
| Disk volumes | `GetDiskFreeSpaceExW`, volume APIs | **Measured** | Both volumes reported |
| Network up/down | PDH `Network Interface`, `GetIfTable2` | **Measured** | 32,250 vs 32,499 B/s (0.8% apart) |
| Process list, PID, parent, threads, start time | `NtQuerySystemInformation` | **Measured, full coverage** | 473 processes, 5,217 threads, no handles needed |
| Process CPU % | `NtQuerySystemInformation` deltas | **Derived** | Time-share basis (see limit L1) |
| Process RAM | `NtQuerySystemInformation` private working set | **Measured** | See limit L2 |
| Process I/O | `NtQuerySystemInformation` transfer counts | **Measured, but not disk-only** | Matched `GetProcessIoCounters` exactly. Includes all I/O, not just physical disk |
| Process GPU % | PDH instances keyed by PID | **Partly validated** | 30 PIDs seen. Same idle caveat as total GPU |
| Process GPU memory | PDH `GPU Process Memory` | **Measured per process, not summable** | Process sum 3,911 MB vs adapter 1,092 MB |
| Process network bytes | ETW only | **Needs elevation** | No non-elevated API. TCP connection count per PID is available |
| Executable path | `QueryFullProcessImageNameW` | **Measured** | 470 of 471 |
| Command line | PEB / process information class | **Partial** | 298 of 471. Denied processes are other users' or system |
| Working directory | PEB read | **Partial** | 291 of 471. **Node 20/20 and Python 14/14** |
| TCP/UDP sockets and owner PID | `GetExtendedTcpTable`, `GetExtendedUdpTable` | **Measured** | 1.7 ms and 0.5 ms. 65 listeners, every one with a PID |

### Known limits

- **L1, two kinds of CPU %.** `% Processor Utility` read 15–20 points lower than `% Processor Time` during the probe (77.3 vs 97.9), because it scales for frequency. Task Manager's headline is generally understood to use Utility; this needs a side-by-side check in Phase 2. Per-process CPU is time-based, so process rows will not add up to the Utility figure. Show both headline values and label each.
- **L2, RAM must not be summed by working set.** Summed working sets gave 16.27 GB, more than the 15.59 GB in use, because shared pages count once per process. Private working set summed to 9.08 GB and is the only figure used for app totals. The remainder (about 6.5 GB here, approximate because readings were not simultaneous) is shown as "Not attributed to a process": shared memory, kernel, drivers and cache.
- **L3, "localhost" is often not local.** Of 65 listeners, 18 were loopback-only, 46 on all interfaces and 1 on a specific IP. The UI shows bind scope on every row. 22 ports are dual-stack and appear as one port with two binds.
- **L4, `System` (PID 4) owns 7 listeners.** Services behind `http.sys` cannot be attributed to an individual app from the socket table alone.
- **L5, invalid sensors exist.** `pchz` and `sk2z` read about 0 °C. Readings at or near 0 °C are rejected as invalid rather than displayed.
- **L6, per-process disk needs elevation.** The default "Process I/O" column can include non-disk I/O and is labelled that way.

## 3. API decisions

| Need | Choice | Why |
|---|---|---|
| Process snapshot | `NtQuerySystemInformation(SystemProcessInformation)` | 6.5 ms median for every process with no handles and no access denials. A per-process handle pass took 5,389 ms (psutil, includes command line and working directory) |
| Rate counters | PDH with one long-lived query | 4.0 ms median per collection for the whole counter set. `PdhAddEnglishCounterW` avoids locale problems |
| Sockets | `GetExtendedTcpTable` / `GetExtendedUdpTable` | Direct owner PID, under 2 ms |
| Path, command line, working directory | Per-process handle, **once per new process** then cached | Too expensive to poll; these do not change after start, except working directory, which is refreshed on opening details |
| Temperature | PDH thermal zones with plausibility filter | Needs no driver. Kernel-driver routes (WinRing0 family) are rejected as a security risk |
| Intel GPU extras | `ControlLib.dll` (present) | Possible future source for GPU temperature. Untested, optional Phase 8 item |
| Per-process network and disk | ETW kernel provider, elevated mode only | Off by default. Only active after the user chooses to elevate |
| Storage scan | `FindFirstFileExW` with large fetch | No elevation required. Direct MFT reading needs admin and is not planned |

`sysinfo` crate: rejected. It lacks GPU, and it would hide the provenance and error detail this project depends on. Use `windows-sys` directly.

## 4. System design

```
Windows APIs
   │
Collectors (Rust, one sampling thread)
   ├─ fast tier:   CPU, memory, GPU, disk, network, process snapshot   (default 1 s, configurable 0.5–10 s)
   ├─ medium tier: sockets and service detection                       (default 3 s)
   ├─ slow tier:   volumes, temperature                                (default 30 s)
   └─ on demand:   process details, explicit storage scans
   │
Normaliser: per-interval deltas using real elapsed time, process identity, provenance
   │
   ├─ In-memory ring buffers (last 1 hour)
   ├─ SQLite writer (batched)
   ├─ Rules engine (thresholds → facts)
   └─ Tauri Channel to UI (compact frames, only what is on screen)
   │
UI: React. External store with per-widget subscriptions, canvas charts, virtualised tables
```

### Core rules

1. **Process identity is `(pid, create_time)`.** Windows reuses PIDs. Parent links are accepted only if the parent started before the child; otherwise the process is shown as an orphan.
2. **Every value carries provenance:** `Measured`, `Derived`, `Estimate`, or `Unavailable(reason)`. The UI renders them differently and never shows a missing value as 0.
3. **Each collector fails alone.** A broken counter set marks its metrics unavailable with a reason and the rest continue.
4. **Rates use measured elapsed time,** not the configured interval. Samples after sleep or resume are discarded, not averaged in.
5. **GPU adapter filtering.** Two adapter IDs exist, one virtual. Engine utilisation is reported by adapter, as the busiest engine, matching how Windows reports GPU load. No summing across engines.

### Stack

| Layer | Choice | Note |
|---|---|---|
| Shell | Tauri 2 (stable-msvc) | As requested |
| Backend | Rust + `windows-sys` | Few dependencies |
| Storage | SQLite through `rusqlite` (bundled), WAL mode | |
| UI | React, TypeScript, Vite, Tailwind | Requested |
| Charts | **uPlot instead of Recharts** (builder's call) | Recharts is SVG and re-renders per point; canvas is far cheaper for live data. The request allowed an equivalent |
| Tables | TanStack Virtual | Thousands of rows without rendering them all |

### Data retention (bounded)

| Tier | Resolution | Retention | Where |
|---|---|---|---|
| Live | Refresh interval | 1 hour | Memory ring buffer |
| Recent | 1 s system metrics, top 20 processes | 1 hour | SQLite |
| Long | 1-minute min/avg/max | 7 days, configurable | SQLite |

Writes are batched every 30 s to limit SSD wear. Full command lines are **never** stored.

### Developer environment detection

Detection combines image name, command line, working directory and port, and always shows its confidence. A port with no recognised signature is shown as "Unknown service", never guessed.

- **Project mapping:** walk up from the working directory to `package.json`, `pyproject.toml`, `requirements.txt`, `pom.xml`, `build.gradle` or `.git`.
- **Conflicts and duplicates:** several processes on one port (including `SO_REUSEPORT`-style binds), or several dev servers with the same project directory.
- **Unresponsive check:** a TCP connect, then optional HTTP `HEAD`, **loopback only**, off by default and shown when enabled.
- **Docker and WSL:** detected through processes first; Docker's local API is read only if present.

### Safety model

| Control | Implementation |
|---|---|
| Read-only by default | The only state-changing command is "end process" |
| End process | Confirmation shows name, PID, start time and path. Identity is re-checked immediately before `TerminateProcess` |
| Critical processes | Blocked with no override: `System`, `Registry`, `smss`, `csrss`, `wininit`, `winlogon`, `services`, `lsass`, plus anything flagged critical by the OS |
| Elevation | Runs `asInvoker`. Elevated mode is a visible user-initiated relaunch, never automatic |
| Background collection | Stops when the app exits. No service, no startup entry, no tray persistence unless the user turns on a clearly indicated option |
| Storage scans | Only folders the user selected, with the path list shown. Nothing is deleted, moved or changed |
| Command-line secrets | Not stored or logged. Values that look like tokens or passwords are redacted in the details view |
| Tauri permissions | Minimal capabilities, strict CSP, no shell plugin |

### Performance budgets

| Target | Budget | Current evidence |
|---|---|---|
| Backend CPU, 1 s refresh | Under 1% of total CPU | Collection cost about 11 ms per second, or about 0.15% of 8 threads, in Python-driven probes |
| Backend memory | Under 50 MB | Probe process 30 MB (Python included). Unmeasured in Rust |
| UI memory (WebView2) | Under 300 MB | **Unmeasured.** Largest unknown; other apps' WebView2 use 0.92 GB across 31 processes here |
| Process snapshot | Under 20 ms at 473 processes | 6.5 ms median |

## 5. Technical risks

Ordered by likely impact.

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| R1 | **Build tools absent.** Tauri on Windows requires MSVC Build Tools and Rust. Machine-level install on C:, needs a UAC prompt, several GB | Blocks Phase 2 | Needs your approval. Rust itself can stay in `.account`; Build Tools cannot |
| R2 | **RAM exhausted** (about 93% full, 1.25 GB free, 31 GB committed). Rust builds are memory-hungry, and a background install was already killed for low memory today | Builds may fail or be killed | Limit Cargo to 2 jobs, close apps before building, thin debug info, no LTO in dev |
| R3 | WebView2 footprint adds load to a machine already short on RAM | The monitor becomes part of the problem | Measure at the start of Phase 3. Hide charts and stop rendering when minimised |
| R4 | GPU figures were validated only at idle, and adapter mapping is unproven | Wrong GPU values | Phase 2 load test (hardware video or WebGL) compared with Task Manager |
| R5 | CPU basis mismatch (L1) | Totals look inconsistent | Show both, label both, verify against Task Manager |
| R6 | Temperature is firmware-level on this laptop | False precision | Label as ACPI estimate, filter invalid zones, never show as a per-core reading |
| R7 | Per-process network unavailable without elevation | Column empty by default | Show connection count (measured), label bytes "Requires elevated mode" |
| R8 | `NtQuerySystemInformation` layout and D3DKMT perf data are only partly documented | Could change in a Windows update | Startup self-check compares own row with documented APIs; on mismatch, degrade with a visible warning |
| R9 | Command lines can contain secrets | Credential exposure | Never persisted or logged, redacted in UI, loaded only on opening details |
| R10 | Docker, WSL and Spring Boot are not on this machine | Detection untestable on real data | Fixture-based tests, marked as such. Real validation waits for those tools |
| R11 | PID reuse in end-process flow | Could end the wrong process | Identity re-check just before termination |
| R12 | Storage scans: reparse points, hard links, cloud placeholders | Double counting or triggering downloads | Do not follow reparse points, count allocated size, never open file contents, flag cloud-only files |
| R13 | PDH counter database can be disabled or corrupted | Metrics disappear | Per-collector degradation (rule 3) with a reason in the UI |
| R14 | Service liveness probes contact local services | Side effects, log noise | Off by default, loopback only, connect-only unless HTTP is enabled |

## 6. Not validated yet

- Headline CPU, RAM and GPU comparison against Task Manager itself, which needs a person to read both.
- Absolute GPU accuracy. Under a real encode the reading rose to a steady 80% and was credited to the right process and adapter, but no independent GPU source exists here to confirm the exact figure.
- Sleep and resume on real hardware. The logic that discards rates after a gap is unit-tested only.
- Network adapter changes while running.
- Docker, WSL and Spring Boot detection on real installs: tested from command-line samples only, because none are on this PC.
- `ControlLib.dll` for GPU temperature.
- ETW and elevated mode, which were not built. Per-process network bytes and physical disk attribution stay unavailable.
- Other hardware. Everything was validated on one Intel laptop with integrated graphics.

## 7. What changed during the build

- **Process start times cross the IPC boundary as text.** Windows FILETIME values exceed JavaScript's safe integer range. As numbers they were rounded, and the identity check then refused to end the correct process.
- **Charts break at gaps.** Periods with no readings show as empty, instead of a line drawn across time nothing measured.
- **Project detection is cached per process and the raw command line is dropped straight after classifying.**
- **Only warnings go into the alert log.** Informational notes are live-only, to keep the log useful.
- **No folder-picker plugin.** Storage uses one-click common folders plus typed paths, which avoids a dependency.
- **Size on disk is an estimate** from 4 KB cluster rounding. Reported file size is exact. Hard links, such as those in a pnpm store, are counted once per link.
