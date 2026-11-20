import { useEffect, useRef, useState } from "react";
import { attempt, toast, useStore } from "../lib/store";
import type { ActionResult } from "../lib/types";
import { Button, ConfirmDialog } from "./ui";

/**
 * Starts a stopped project with one of the commands its own manifest declares (package.json scripts,
 * cargo run, manage.py). The list comes from the backend, which checks the choice again before running it.
 */
export function StartProject({
  root,
  name,
  size = "sm",
}: {
  root: string;
  name: string;
  size?: "sm" | "md";
}) {
  const allowed = useStore((s) => s.settings?.dev.allow_server_control ?? true);
  const [choices, setChoices] = useState<string[] | null>(null);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) =>
      !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  // Matches the backend's guard: once it's had time to appear (or failed in its terminal), it can be started again.
  useEffect(() => {
    if (!started) return;
    const t = setTimeout(() => setStarted(false), 20_000);
    return () => clearTimeout(t);
  }, [started]);

  const show = async () => {
    if (open) return setOpen(false);
    setOpen(true);
    const r = await attempt<string[]>("start_choices", { root });
    setChoices(r.ok ? (r.value ?? []) : []);
    if (!r.ok) toast(r.error, "alarm");
  };

  const run = async () => {
    if (!picked) return;
    setBusy(true);
    const r = await attempt<ActionResult>("start_project", {
      root,
      command: picked,
    });
    setBusy(false);
    setPicked(null);
    if (r.ok) {
      setStarted(true);
      toast(r.value.message, r.value.ok ? "ok" : "warn");
    } else toast(r.error, "alarm");
  };

  return (
    <div ref={box} className="relative">
      <Button
        size={size}
        variant="primary"
        disabled={!allowed || started}
        title={
          allowed
            ? "Run one of its own scripts in a new terminal"
            : "Server control is turned off in Settings"
        }
        onClick={() => void show()}
        aria-expanded={open}
      >
        <svg
          aria-hidden
          viewBox="0 0 24 24"
          className="size-3.5"
          fill="currentColor"
        >
          <path d="M7 4.5v15l13-7.5z" />
        </svg>
        {started ? "Starting" : "Start"}
      </Button>
      {open && (
        <div
          role="menu"
          className="drawer-enter absolute top-full right-0 z-40 mt-1.5 w-64 overflow-hidden rounded-[14px] border border-line-strong bg-raised/95 p-1.5 shadow-[0_24px_60px_-20px_rgb(0_0_0/0.9)] backdrop-blur"
        >
          <p className="px-2.5 pt-1 pb-1.5 t-small text-faint">
            Run in a new terminal
          </p>
          {choices === null && (
            <p className="px-2.5 py-2 text-dim">Reading its manifest</p>
          )}
          {choices?.length === 0 && (
            <p className="px-2.5 py-2 text-dim">
              No start command found. It needs package.json scripts, a
              Cargo.toml or a manage.py.
            </p>
          )}
          {choices?.map((c) => (
            <button
              key={c}
              role="menuitem"
              className="block w-full cursor-pointer truncate rounded-[9px] px-2.5 py-1.5 text-left t-path hover:translate-x-0.5 hover:bg-hover"
              onClick={() => {
                setOpen(false);
                setPicked(c);
              }}
            >
              {c}
            </button>
          ))}
        </div>
      )}
      {picked && (
        <ConfirmDialog
          title={`Start ${name}?`}
          confirmLabel="Start"
          busy={busy}
          onConfirm={() => void run()}
          onCancel={() => setPicked(null)}
        >
          <p>
            This runs the project's own command in a new terminal window, where
            you can watch and stop it.
          </p>
          <p className="t-path break-all text-ink">{picked}</p>
          <p>
            In <span className="t-path break-all text-ink">{root}</span>
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
