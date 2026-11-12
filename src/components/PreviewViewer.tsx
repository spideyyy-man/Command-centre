import { useEffect, useRef, useState } from "react";
import { attempt, toast, useStore } from "../lib/store";
import type { Endpoint, Project } from "../lib/types";
import { Button } from "./ui";

export interface Target {
  project: Project;
  endpoint: Endpoint;
}

const LOAD_TIMEOUT_MS = 12_000;

async function openExternal(url: string) {
  const r = await attempt("open_url", { url });
  if (!r.ok) toast(r.error, "alarm");
}

/** One embedded page. Sandboxed, loopback-only (the window's CSP allows nothing else), and given no app commands. */
function Frame({ url, active, reloadKey }: { url: string; active: boolean; reloadKey: number }) {
  const fallback = useStore((s) => s.settings?.preview.external_fallback ?? true);
  const [state, setState] = useState<"loading" | "loaded" | "slow">("loading");
  useEffect(() => {
    setState("loading");
    const t = setTimeout(() => setState((s) => (s === "loading" ? "slow" : s)), LOAD_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [url, reloadKey]);
  return (
    <div className={`absolute inset-0 ${active ? "" : "hidden"}`}>
      <iframe
        key={reloadKey}
        src={url}
        title={`Preview of ${url}`}
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
        referrerPolicy="no-referrer"
        onLoad={() => setState("loaded")}
        className="h-full w-full border-0 bg-white"
      />
      {state !== "loaded" && (
        <div className="absolute inset-0 grid place-items-center bg-deep/90 text-center">
          <div className="max-w-sm">
            <p className="t-heading">{state === "loading" ? "Loading the page" : "The page hasn't finished loading"}</p>
            {state === "slow" && (
              <>
                <p className="pt-1 text-dim">The server may be busy, stopped, or refuse to be shown inside other apps.</p>
                {fallback && (
                  <div className="flex justify-center gap-2 pt-3">
                    <Button variant="primary" onClick={() => void openExternal(url)}>
                      Open in browser
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** The full interactive preview. Keeps at most `max_live` pages alive so switching back is instant. */
export function PreviewViewer({ targets, initial, onClose }: { targets: Target[]; initial: string; onClose: () => void }) {
  const maxLive = useStore((s) => s.settings?.preview.max_live ?? 1);
  const [active, setActive] = useState(initial);
  const [live, setLive] = useState<string[]>([initial]);
  const [reload, setReload] = useState(0);
  const [full, setFull] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const current = targets.find((t) => t.endpoint.url === active) ?? targets[0];

  const choose = (url: string) => {
    setActive(url);
    setLive((l) => [url, ...l.filter((u) => u !== url)].slice(0, Math.max(1, maxLive)));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.fullscreenElement) void document.exitFullscreen();
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const toggleFull = async () => {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      setFull(false);
    } else if (box.current?.requestFullscreen) {
      await box.current.requestFullscreen().catch(() => undefined);
      setFull(true);
    }
  };

  if (!current) return null;
  return (
    <div ref={box} className="absolute inset-0 z-30 flex flex-col bg-deep" role="dialog" aria-label="Live preview">
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-3 py-2">
        <select value={active} onChange={(e) => choose(e.target.value)} aria-label="Project to preview" className="h-7 max-w-64 rounded-[var(--radius-ctl)] bg-raised px-2">
          {targets.map((t) => (
            <option key={t.endpoint.url} value={t.endpoint.url}>
              {t.project.name}: {t.endpoint.service} on {t.endpoint.port}
            </option>
          ))}
        </select>
        <span className="t-path truncate text-dim">{current.endpoint.url}</span>
        <div className="ml-auto flex gap-2">
          <Button size="sm" onClick={() => setReload((r) => r + 1)}>
            Refresh
          </Button>
          <Button size="sm" onClick={() => void toggleFull()}>
            {full ? "Exit full screen" : "Full screen"}
          </Button>
          <Button size="sm" onClick={() => void openExternal(current.endpoint.url)}>
            Open in browser
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose}>
            Close preview
          </Button>
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        {live.map((url) => (
          <Frame key={url} url={url} active={url === active} reloadKey={url === active ? reload : 0} />
        ))}
      </div>
    </div>
  );
}
