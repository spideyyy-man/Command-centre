// End-to-end check of the real desktop app through WebView2's debugging port.
// Usage: node scripts/e2e.mjs <path-to-command-center.exe> <screenshot-dir>
// Visits every section on real data, saves screenshots, reports JavaScript errors, and checks that a page
// embedded in a preview iframe gets no access to the app's commands.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [exe, outDir] = process.argv.slice(2);
if (!exe || !outDir) {
  console.error("usage: node scripts/e2e.mjs <exe> <screenshot-dir>");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const PORT = 9335;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { errors: [], pages: {}, security: null };

// A local page that tries to reach the app's IPC from inside a preview iframe.
const probePage = `<!doctype html><script>
(async () => {
  const out = { internals: typeof window.__TAURI_INTERNALS__ !== "undefined", parentReadable: false, ipc: null };
  try { out.parentReadable = !!window.parent.document.body; } catch (e) { out.parentReadable = false; }
  try {
    const r = await fetch("http://ipc.localhost/get_settings", { method: "POST", headers: { "Content-Type": "application/json", "Tauri-Callback": "1", "Tauri-Error": "2" }, body: "{}" });
    out.ipc = "status " + r.status + ": " + (await r.text()).slice(0, 160);
  } catch (e) { out.ipc = "blocked: " + e; }
  // The strongest attempt: Tauri's own helper, which supplies the session key if it is present here.
  const tryInvoke = async (cmd, args) => {
    if (!window.__TAURI_INTERNALS__) return "no helper";
    try { const v = await window.__TAURI_INTERNALS__.invoke(cmd, args); return "ALLOWED: " + JSON.stringify(v).slice(0, 80); }
    catch (e) { return "refused: " + String(e).slice(0, 160); }
  };
  out.invokeRead = await tryInvoke("get_settings", {});
  out.invokeAction = await tryInvoke("open_folder", { path: "C:\\\\Windows" });
  out.invokeCore = await tryInvoke("plugin:app|version", {});
  window.parent.postMessage({ ccProbe: out }, "*");
})();
</script>`;
const server = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(probePage);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const probeUrl = `http://127.0.0.1:${server.address().port}/probe`;

// Its own WebView2 profile, so a copy of the app that is already open doesn't capture the test window.
const profile = join(outDir, "webview-profile");
const app = spawn(exe, [], {
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`, WEBVIEW2_USER_DATA_FOLDER: profile },
  stdio: "ignore",
});
let target;
for (let i = 0; i < 80 && !target; i += 1) {
  try {
    target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === "page");
  } catch {}
  if (!target) await pause(500);
}
if (!target) {
  console.error("The app's page never appeared on the debugging port.");
  app.kill();
  process.exit(1);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, e) => {
  ws.onopen = r;
  ws.onerror = e;
});
let id = 0;
const waiting = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id) waiting.get(d.id)?.(d.result ?? { error: d.error });
  if (d.method === "Runtime.exceptionThrown") report.errors.push(JSON.stringify(d.params.exceptionDetails).slice(0, 400));
  if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") report.errors.push(d.params.args.map((a) => a.value ?? a.description).join(" ").slice(0, 400));
};
const send = (method, params = {}) =>
  new Promise((r) => {
    id += 1;
    waiting.set(id, r);
    ws.send(JSON.stringify({ id, method, params }));
  });
const run = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.value;
const shot = async (name) => {
  const r = await send("Page.captureScreenshot", { format: "png" });
  if (r.data) writeFileSync(join(outDir, `${name}.png`), Buffer.from(r.data, "base64"));
};
const key = async (k, ctrl = false) => {
  const code = /^\d$/.test(k) ? `Digit${k}` : k;
  for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: k, code, modifiers: ctrl ? 2 : 0, windowsVirtualKeyCode: k.charCodeAt(0) });
};
const waitFor = async (expr, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await run(expr)) return true;
    await pause(300);
  }
  report.errors.push(`timed out waiting for: ${expr.slice(0, 120)}`);
  return false;
};

await send("Runtime.enable");
await send("Page.enable");
await waitFor(`document.body.innerText.includes("Command Center") && !document.body.innerText.includes("Reading this PC")`, 30000);
await pause(2500);
report.pages.home = await run(`({ canvas: !!document.querySelector("canvas"), gates: document.querySelectorAll("nav[aria-label=Gates] button, nav[aria-label=Sections] button").length, status: document.querySelector("[role=status]")?.innerText })`);
await shot("1-home");

// Enter the overview through its gate, as a person would.
await key("1");
await waitFor(`document.querySelector("h1")?.innerText === "PC overview"`, 5000);
await pause(4000);
report.pages.overview = await run(`({ title: document.querySelector("h1")?.innerText, step: document.querySelector("h1 + p")?.innerText, rail: document.querySelectorAll("nav[aria-label=Destinations] button").length })`);
await shot("2-overview");

await key("2", true);
await waitFor(`document.querySelector("h1")?.innerText === "Resource manager"`, 5000);
await pause(4000);
report.pages.resources = await run(`({ summary: document.querySelector("header div div")?.innerText, rows: [...document.querySelectorAll("button[aria-pressed]")].slice(0, 15).map(b => b.innerText.split("\\n").join(" | ")) })`);
await run(`[...document.querySelectorAll("button[aria-pressed]")].find(b => /process/.test(b.innerText))?.click()`);
await pause(2500);
await shot("3-resources");

await key("3", true);
await waitFor(`document.querySelector("h1")?.innerText === "Dev environments"`, 5000);
await pause(9000);
report.pages.dev = await run(`({ summary: document.querySelector("header div div")?.innerText, cards: [...document.querySelectorAll("button.dev-card .t-heading")].map(h => h.innerText), thumbs: document.querySelectorAll("button.dev-card img").length })`);
await shot("4-dev");

// Security: a page inside a preview iframe must not reach the app's commands or its window.
await run(`window.__ccProbe = null; window.addEventListener("message", e => { if (e.data && e.data.ccProbe) window.__ccProbe = e.data.ccProbe; }); const f = document.createElement("iframe"); f.src = ${JSON.stringify(probeUrl)}; f.style.cssText = "position:fixed;width:10px;height:10px;bottom:0;right:0"; f.setAttribute("sandbox", "allow-scripts allow-same-origin"); document.body.appendChild(f); true`);
await waitFor(`!!window.__ccProbe`, 10000);
report.security = {
  iframe: await run(`window.__ccProbe`),
  mainWindowCanInvoke: await run(`window.__TAURI_INTERNALS__.invoke("get_settings").then(s => !!s.thresholds, e => "refused: " + e)`),
};
await run(`document.querySelectorAll("iframe").forEach(f => f.remove()); true`);

await key("4", true);
await waitFor(`document.querySelector("h1")?.innerText === "Storage explorer"`, 5000);
await pause(4000);
report.pages.storage = await run(`({ summary: document.querySelector("header div div")?.innerText, rows: [...document.querySelectorAll("ol[aria-label='Folder path'] ~ *, button")].length })`);
await shot("5-storage");

await key("5", true);
await waitFor(`document.querySelector("h1")?.innerText === "Insights and history"`, 5000);
await pause(4000);
await shot("6-insights");

await key("6", true);
await waitFor(`document.querySelector("h1")?.innerText === "Settings"`, 5000);
await pause(2000);
await shot("7-settings");

await key("0", true);
await pause(3000);
report.pages.backHome = await run(`!!document.querySelector("canvas") || document.querySelectorAll("nav button").length >= 6`);

ws.close();
app.kill();
server.close();
console.log(JSON.stringify(report, null, 2));
process.exit(0);
