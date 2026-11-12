// Launches the desktop app with WebView2's debugging port and returns helpers to drive its window.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const pause = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch(exe, outDir, port = 9335) {
  mkdirSync(outDir, { recursive: true });
  const errors = [];
  // Its own WebView2 profile, so a copy of the app that is already open doesn't capture the test window.
  const app = spawn(exe, [], {
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`, WEBVIEW2_USER_DATA_FOLDER: join(outDir, "webview-profile") },
    stdio: "ignore",
  });
  let target;
  for (let i = 0; i < 80 && !target; i += 1) {
    try {
      target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
    } catch {}
    if (!target) await pause(500);
  }
  if (!target) {
    app.kill();
    throw new Error("The app's page never appeared on the debugging port.");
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
    if (d.method === "Runtime.exceptionThrown") errors.push(JSON.stringify(d.params.exceptionDetails).slice(0, 400));
    if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") errors.push(d.params.args.map((a) => a.value ?? a.description).join(" ").slice(0, 400));
  };
  const send = (method, params = {}) =>
    new Promise((r) => {
      id += 1;
      waiting.set(id, r);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const run = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.value;
  const waitFor = async (expr, ms = 15000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await run(expr)) return true;
      await pause(300);
    }
    return false;
  };
  await send("Runtime.enable");
  await send("Page.enable");
  return {
    app,
    errors,
    send,
    run,
    waitFor,
    async shot(name) {
      const r = await send("Page.captureScreenshot", { format: "png" });
      if (r.data) writeFileSync(join(outDir, `${name}.png`), Buffer.from(r.data, "base64"));
    },
    async key(k, ctrl = false) {
      const code = /^\d$/.test(k) ? `Digit${k}` : k;
      for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: k, code, modifiers: ctrl ? 2 : 0, windowsVirtualKeyCode: k.charCodeAt(0) });
    },
    close() {
      ws.close();
      app.kill();
    },
  };
}
