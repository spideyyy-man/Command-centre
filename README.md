# Command Center

A real-time Windows system monitor for developers, built with Tauri 2, Rust and React. It shows what is using the CPU, GPU, memory, disk and network, and maps every listening port to a process, service and project folder.

Every number states how it was obtained. Estimates look different from measurements, and missing data says why instead of showing zero.

## Sections

| Section | Shows |
|---|---|
| Overview | Five live traces on one timeline, top consumers, drives, plain-language alerts |
| Processes | All processes by application, flat or as a tree, with search, details and end process |
| Hardware | Per-core load, memory, graphics, disks, network, firmware temperature zones |
| Local servers | Every listening port with its service, reach, process, project, conflicts and duplicates |
| Storage | Drives and scans of folders you choose |
| Network | Throughput and open connections by program |
| History | Up to 90 days of recorded metrics, biggest memory users, alert log |
| Settings | Refresh rate, alert limits, retention, stored data |

## Safety

- Read-only except for ending a process, which needs confirmation and re-checks the process identity first.
- Critical Windows processes can't be ended.
- Runs without administrator rights. Records only while open and doesn't start with Windows.
- Folder scans read names and sizes of folders you list. Nothing is ever deleted.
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

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md).
