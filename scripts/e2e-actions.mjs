// Drives close, force stop, project restart and project stop through the real interface, on throwaway
// targets this script starts and names itself. Nothing else is touched.
// Usage: node scripts/e2e-actions.mjs <path-to-command-center.exe> <screenshot-dir>
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { launch, pause } from "./cdp.mjs";

const [exe, outDir] = process.argv.slice(2);
const PORT = 47123;
const dir = join(tmpdir(), `cc-e2e-project-${process.pid}`);
const results = {};

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const listening = async () => {
  try {
    return (await fetch(`http://127.0.0.1:${PORT}/`)).ok;
  } catch {
    return false;
  }
};
const waitUntil = async (fn, ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await pause(400);
  }
  return false;
};
/** PIDs of our own test server processes, found by their unique script name. */
const serverPids = () => {
  const out = execFileSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ? { $_.Name -ne 'powershell.exe' -and ($_.CommandLine -like '*cc-e2e-server.js*' -or $_.CommandLine -like '*cc-e2e-run.cmd*') } | % { \"$($_.ProcessId) $($_.Name)\" }"]).toString();
  return out.split(/\r?\n/).filter(Boolean).map((l) => ({ pid: Number(l.split(" ")[0]), name: l.split(" ")[1] }));
};

// The throwaway project: a folder with package.json and a tiny HTTP server.
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "cc-e2e-project", private: true }));
writeFileSync(join(dir, "cc-e2e-server.js"), `require("http").createServer((q, s) => s.end("cc-e2e ok")).listen(${PORT}, "127.0.0.1", () => console.log("listening on ${PORT}"));`);
writeFileSync(join(dir, "cc-e2e-run.cmd"), `@echo off\r\ncd /d "%~dp0"\r\n"${process.execPath}" cc-e2e-server.js\r\n`);
writeFileSync(join(dir, "cc-e2e.hta"), `<html><head><title>cc-e2e-window</title><hta:application id="cc" /></head><body>Command Center test window</body></html>`);

// Explorer starts the server, so its console begins with normal Ctrl+C handling, as a terminal-started server does.
spawn("explorer.exe", [join(dir, "cc-e2e-run.cmd")], { stdio: "ignore", detached: true }).unref();
const window = spawn("mshta.exe", [join(dir, "cc-e2e.hta")], { stdio: "ignore" });
const ping = spawn("ping", ["-n", "600", "127.0.0.1"], { stdio: "ignore" });
results.setup = { serverUp: await waitUntil(listening, 15000), windowPid: window.pid, pingPid: ping.pid };

const ui = await launch(exe, outDir);
const { run, waitFor, key, shot } = ui;
await waitFor(`document.body.innerText.includes("Command Center")`, 30000);
await pause(4000);

const setSearch = (text) =>
  run(`(() => { const i = document.querySelector("input[aria-label='Search applications']"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
const clickButton = (scope, label) =>
  run(`(() => { const root = ${scope}; const b = [...(root?.querySelectorAll("button") ?? [])].find(x => x.innerText.trim() === ${JSON.stringify(label)} && !x.disabled); if (!b) return false; b.click(); return true; })()`);
const toastText = () => run(`[...document.querySelectorAll("[role=status]")].map(t => t.innerText).join(" | ")`);
const dialogOpen = `document.querySelector("dialog[open]")`;
const cards = `[...document.querySelectorAll(".app-card > button[aria-label$='Open details']")]`;
/** Searches by PID and opens the one matching card; true only if the inspector then shows exactly that single process. */
const pickSingle = async (pid) => {
  // A new process can take a few samples to be grouped into an app, so wait for it to appear.
  await setSearch(String(pid));
  await waitFor(`${cards}.length > 0`, 10000);
  const found = await run(`${cards}.map(b => b.getAttribute("aria-label"))`);
  if (found?.length !== 1) return { found, ok: false, search: await run(`document.querySelector("input[aria-label='Search applications']")?.value`), allCards: await run(`document.querySelectorAll(".app-card").length`) };
  await run(`${cards}[0].click()`);
  await pause(1200);
  const aside = await run(`document.querySelector("aside[aria-label='Application details']")?.innerText ?? ""`);
  return { found, ok: /, 1 process(\n|,|$)/.test(aside) && new RegExp(`\\b${pid}\\b`).test(aside) };
};

/** Closes the app, cleans up only what this script started (also on abort), prints the report and exits. */
const finish = async (report, code) => {
  ui.close();
  for (const p of serverPids()) {
    try {
      process.kill(p.pid);
    } catch {}
  }
  try {
    window.kill();
    ping.kill();
  } catch {}
  await pause(1000);
  rmSync(dir, { recursive: true, force: true });
  console.log(JSON.stringify(report, null, 2));
  process.exit(code);
};

// A: graceful close of a window we started.
await key("2", true);
await waitFor(`document.querySelector("h1")?.innerText === "Resource manager"`, 5000);
await pause(3500);
// Guard: act only when the match is a single-process application, i.e. exactly the throwaway we started.
const windowPick = await pickSingle(window.pid);
if (!windowPick.ok) await finish({ aborted: "the test window didn't resolve to one single-process app", windowPick }, 1);
results.close = { row: windowPick.found, clicked: await clickButton("document.querySelector('aside')", "Close") };
await waitFor(dialogOpen, 3000);
await shot("a-close-dialog");
await clickButton(dialogOpen, "Close");
await waitUntil(async () => !alive(window.pid), 12000);
await pause(1500);
results.close.toast = await toastText();
results.close.exited = !alive(window.pid);

// B: force stop of a ping we started.
const pingPick = await pickSingle(ping.pid);
results.force = { row: pingPick.found };
if (!pingPick.ok) await finish({ aborted: "ping didn't resolve to one single-process app", results }, 1);
results.force.clicked = await clickButton("document.querySelector('aside')", "Force stop");
await waitFor(dialogOpen, 3000);
await clickButton(dialogOpen, "Force stop");
await waitUntil(async () => !alive(ping.pid), 8000);
await pause(1500);
results.force.toast = await toastText();
results.force.exited = !alive(ping.pid);

// C: restart the throwaway project, then D: stop it.
// v3: the card opens the project workspace, whose Overview tab holds Stop and Restart.
const card = `[...document.querySelectorAll(".dev-card-wrap > button")].find(b => b.querySelector(".t-heading")?.innerText === "cc-e2e-project")`;
const workspace = `document.querySelector("[role=dialog][aria-label='cc-e2e-project preview']")`;
const openWorkspace = async () => {
  if (!(await run(`!!${workspace}`))) await run(`${card}?.click()`);
  return waitFor(`!!${workspace}`, 5000);
};
await key("3", true);
await waitFor(card, 20000);
await pause(1000);
const before = serverPids();
results.restart = { found: !!(await run(`!!${card}`)), workspace: await openWorkspace(), before: before.map((p) => `${p.name} ${p.pid}`) };
await pause(1000);
await clickButton(workspace, "Restart");
await waitFor(`${dialogOpen} && /cc-e2e-server/.test(document.querySelector("dialog[open]").innerText)`, 8000);
results.restart.dialog = await run(`document.querySelector("dialog[open]")?.innerText.replace(/\\s+/g, " ").slice(0, 300)`);
await shot("c-restart-dialog");
await clickButton(dialogOpen, "Restart");
await pause(2000);
results.restart.up = await waitUntil(listening, 20000);
await pause(1500);
results.restart.toast = await toastText();
const after = serverPids();
results.restart.after = after.map((p) => `${p.name} ${p.pid}`);
results.restart.newServer = after.some((p) => p.name === "node.exe" && !before.some((b) => b.pid === p.pid));

await waitFor(card, 20000);
await pause(5000);
results.stop = { workspace: await openWorkspace() };
await clickButton(workspace, "Stop");
await waitFor(dialogOpen, 3000);
await clickButton(dialogOpen, "Stop");
results.stop.down = await waitUntil(async () => !(await listening()), 15000);
await pause(2000);
results.stop.toast = await toastText();
await shot("d-after-stop");

results.audit = await run(`window.__TAURI_INTERNALS__.invoke("audit_log").then(r => r.slice(0, 6).map(a => a.action + ": " + a.target + ": " + a.result))`);
results.errors = ui.errors;
await finish(results, 0);
