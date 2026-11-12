// Measures Command Center's own cost: CPU share and private memory of its whole process tree
// (backend plus WebView2 processes), on the 3D home and on PC overview.
// Usage: node scripts/measure.mjs <path-to-command-center.exe> <work-dir> [seconds]
import { execFileSync } from "node:child_process";
import { cpus } from "node:os";
import { launch, pause } from "./cdp.mjs";

const [exe, dir, secondsArg] = process.argv.slice(2);
const SECONDS = Number(secondsArg ?? 30);

function tree(root) {
  const ps = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,PrivatePageCount,KernelModeTime,UserModeTime | ConvertTo-Json -Compress";
  const all = JSON.parse(execFileSync("powershell", ["-NoProfile", "-Command", ps], { maxBuffer: 1 << 26 }).toString());
  const set = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of all) if (set.has(p.ParentProcessId) && !set.has(p.ProcessId)) (set.add(p.ProcessId), (grew = true));
  }
  const rows = all.filter((p) => set.has(p.ProcessId));
  return {
    privateMb: rows.reduce((t, p) => t + Number(p.PrivatePageCount), 0) / 1048576,
    backendMb: Number(rows.find((p) => p.ProcessId === root)?.PrivatePageCount ?? 0) / 1048576,
    cpu100ns: rows.reduce((t, p) => t + Number(p.KernelModeTime) + Number(p.UserModeTime), 0),
    processes: rows.length,
  };
}

async function sample(label, pid) {
  const a = tree(pid);
  const started = Date.now();
  await pause(SECONDS * 1000);
  const b = tree(pid);
  const secs = (Date.now() - started) / 1000;
  return {
    label,
    cpuPctOfMachine: +(((b.cpu100ns - a.cpu100ns) / 1e7 / secs / cpus().length) * 100).toFixed(2),
    privateMb: +b.privateMb.toFixed(1),
    backendMb: +b.backendMb.toFixed(1),
    processes: b.processes,
  };
}

const ui = await launch(exe, dir, 9336);
await ui.waitFor(`document.body.innerText.includes("Command Center")`, 30000);
await pause(8000);
const home = await sample("3D home", ui.app.pid);
await ui.key("1", true);
await pause(6000);
const overview = await sample("PC overview", ui.app.pid);
await ui.key("2", true);
await pause(6000);
const resources = await sample("Resource manager", ui.app.pid);
ui.close();
console.log(JSON.stringify({ seconds: SECONDS, results: [home, overview, resources], errors: ui.errors }, null, 2));
process.exit(0);
