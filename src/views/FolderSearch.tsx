import { useEffect, useRef, useState } from "react";
import { attempt, call } from "../lib/store";
import { bytes, folderName, plural } from "../lib/format";
import type { FolderSearch as Result, Found } from "../lib/types";
import { Badge, Button, Glyph } from "../components/ui";

const parentOf = (p: string) => p.replace(/[\\/][^\\/]*$/, "") || p;

/**
 * Searches every folder under the one in view by name. Read-only: the backend lists folders and never opens a
 * file, skips links, online-only folders and ignored names, and stops at 500 matches or a minute.
 */
export default function FolderSearch({
  root,
  onOpen,
}: {
  root: string;
  onOpen: (folder: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(0);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) =>
      !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", away);
    return () => window.removeEventListener("pointerdown", away);
  }, [open]);
  // A search still walking when the page goes away is stopped with it.
  useEffect(() => () => void call("cancel_search"), []);

  const run = async () => {
    const q = query.trim();
    if (!q) return;
    const id = ++latest.current;
    setBusy(true);
    setOpen(true);
    setError(null);
    const r = await attempt<Result>("search_folder", { root, query: q });
    if (id !== latest.current) return;
    setBusy(false);
    if (r.ok) setResult(r.value ?? null);
    else {
      setResult(null);
      setError(r.error);
    }
  };
  const stop = () => {
    latest.current++;
    setBusy(false);
    void call("cancel_search");
  };
  const pick = (f: Found) => {
    setOpen(false);
    onOpen(f.is_dir ? f.path : parentOf(f.path));
  };

  const notes = result
    ? [
        result.stopped &&
          "stopped before the end, so some matches may be missing",
        result.truncated && "only the first 500 matches are shown",
        result.denied > 0 &&
          `${plural(result.denied, "folder")} couldn't be read`,
        result.ignored > 0 &&
          `${plural(result.ignored, "ignored folder")} skipped, as set in Settings`,
        result.links_skipped > 0 &&
          `${plural(result.links_skipped, "link")} not followed`,
      ].filter(Boolean)
    : [];

  return (
    <div ref={box} className="relative">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
        className="flex items-center gap-1.5"
      >
        <label className="relative">
          <span className="sr-only">
            Search names inside {folderName(root)}
          </span>
          <svg
            aria-hidden
            viewBox="0 0 24 24"
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
          >
            <circle cx="11" cy="11" r="6.5" />
            <path d="m20 20-4.2-4.2" />
          </svg>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => result && setOpen(true)}
            placeholder={`Search all of ${folderName(root) || root}`}
            maxLength={200}
            className="h-8 w-[min(300px,40vw)] border border-line bg-deep/70 pr-2 pl-8 placeholder:text-faint"
          />
        </label>
        {busy ? (
          <Button onClick={stop}>Stop</Button>
        ) : (
          <Button variant="outline" type="submit" disabled={!query.trim()}>
            Search
          </Button>
        )}
      </form>
      {open && (
        <div className="drawer-enter absolute top-full right-0 z-40 mt-2 flex max-h-[70vh] w-[min(560px,calc(100vw-48px))] flex-col overflow-hidden rounded-[var(--radius-panel)] border border-line-strong bg-panel shadow-[0_30px_60px_-24px_rgb(0_0_0/0.9)]">
          <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
            <span className="t-heading min-w-0 flex-1 truncate">
              {busy
                ? `Searching ${folderName(root) || root}`
                : result
                  ? `${plural(result.found.length, "match", "matches")} for “${result.query}”`
                  : "Search"}
            </span>
            {result && !busy && (
              <span className="t-small text-faint">
                {plural(result.folders, "folder")} read
              </span>
            )}
            <button
              className="cursor-pointer rounded-[3px] px-1.5 text-dim hover:bg-raised hover:text-ink"
              aria-label="Close results"
              onClick={() => setOpen(false)}
            >
              <Glyph name="close" size={12} />
            </button>
          </div>
          {busy && (
            <div className="px-4 py-3" role="status">
              <div className="meter">
                <span
                  className="search-sweep"
                  style={{ background: "var(--sec)" }}
                />
              </div>
              <p className="pt-2 t-small text-dim">
                Reading folder names under {root}. Nothing is opened or changed.
              </p>
            </div>
          )}
          {error && <p className="px-4 py-3 text-alarm">{error}</p>}
          {result && !busy && (
            <>
              {notes.length > 0 && (
                <p className="border-b border-line px-4 py-1.5 t-small text-warn">
                  {notes.join("; ")}.
                </p>
              )}
              {result.found.length === 0 ? (
                <p className="px-4 py-6 text-center text-dim">
                  Nothing under {folderName(root) || root} has a name containing
                  all of those words.
                </p>
              ) : (
                <ul className="scroll-thin min-h-0 flex-1 overflow-y-auto p-1.5">
                  {result.found.map((f) => (
                    <li key={f.path}>
                      <button
                        onClick={() => pick(f)}
                        className="group flex w-full cursor-pointer items-center gap-3 rounded-[var(--radius-ctl)] px-2.5 py-1.5 text-left hover:bg-hover"
                        title={
                          f.is_dir
                            ? `Open ${f.path}`
                            : `Open the folder that holds ${f.name}`
                        }
                      >
                        <span
                          aria-hidden
                          className="grid size-7 shrink-0 place-items-center rounded-[8px] text-[13px]"
                          style={{
                            background: `color-mix(in srgb, ${f.is_dir ? "var(--sec)" : "var(--color-ram)"} 16%, var(--color-raised))`,
                            color: f.is_dir ? "var(--sec)" : "var(--color-ram)",
                          }}
                        >
                          {f.is_dir ? "▤" : "▫"}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{f.name}</span>
                          <span className="t-path block truncate text-faint">
                            {parentOf(f.path)}
                          </span>
                        </span>
                        {f.bytes != null && (
                          <span className="t-small text-dim">
                            {bytes(f.bytes)}
                          </span>
                        )}
                        {f.is_dir && <Badge>Folder</Badge>}
                        <span
                          aria-hidden
                          className="text-faint opacity-0 transition-all group-hover:translate-x-0.5 group-hover:opacity-100"
                        >
                          →
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
