import { lazy, Suspense, useEffect } from "react";
import { clearError, navigate, pages, useStore, type Page } from "./lib/store";
import { bytes, pct } from "./lib/format";
import { Glyph, sectionOf, sections, Toasts } from "./components/ui";
import Overview from "./pages/Overview";
import Resources from "./pages/Resources";
import DevEnvironments from "./pages/DevEnvironments";
import StorageExplorer from "./pages/StorageExplorer";
import Insights from "./pages/Insights";
import Settings from "./pages/Settings";

// The 3D hall loads only when shown, so its renderer never weighs on the working pages.
const Home = lazy(() => import("./pages/Home"));

function Readout({ page }: { page: Page }) {
  const text = useStore((s) => {
    const f = s.frame;
    switch (page) {
      case "overview": {
        const cpu = f?.system.cpu.utility_pct.value;
        const ram = f?.point.ram;
        return f ? `CPU ${pct(cpu)}, memory ${pct(ram)}` : null;
      }
      case "resources":
        return f ? `${f.app_count} applications` : null;
      case "dev":
        return f ? (f.project_count ? `${f.project_count} running` : "Nothing running") : null;
      case "storage": {
        const v = s.volumes?.slice().sort((a, b) => a.free / a.total - b.free / b.total)[0];
        return v ? `${v.root.slice(0, 2)} ${bytes(v.free)} free` : null;
      }
      case "insights": {
        const n = s.insights?.filter((i) => i.severity === "warning").length;
        return n == null ? null : n ? `${n} to look at` : "All quiet";
      }
      default:
        return null;
    }
  });
  return text ? <span className="t-small block truncate text-faint">{text}</span> : null;
}

function Rail({ current }: { current: Page }) {
  const live = useStore((s) => s.frame !== null);
  const preview = useStore((s) => s.preview);
  const intervalMs = useStore((s) => s.intervalMs);
  return (
    <div className="rail-zone">
      <nav aria-label="Sections" className="scroll-thin flex flex-col overflow-y-auto">
      <button onClick={() => navigate("home")} className="group flex cursor-pointer items-center gap-2.5 px-[7px] pt-3 pb-3 text-left" title="Back to the gate hall (Ctrl+0)">
        <span aria-hidden className="grid h-7 w-7 place-items-center rounded-[var(--radius-ctl)] border border-line-strong text-dim group-hover:border-ink group-hover:text-ink">
          <Glyph name="home" />
        </span>
        <span className="rail-text t-heading font-bold whitespace-nowrap">Command Center</span>
      </button>
      {sections.map((s) => {
        const active = current === s.page;
        return (
          <button
            key={s.page}
            onClick={() => navigate(s.page)}
            aria-current={active ? "page" : undefined}
            title={`${s.blurb} (Ctrl+${s.key})`}
            className={`group relative mx-2 my-px flex cursor-pointer items-start gap-3 rounded-[var(--radius-ctl)] border px-3 py-2 text-left ${active ? "pulled translate-x-1.5" : "border-transparent hover:translate-x-1 hover:border-line hover:bg-raised"}`}
          >
            <span aria-hidden className="mt-[5px] size-2 shrink-0 rounded-[1.5px]" style={{ background: s.color }} />
            <span className="rail-text min-w-0">
              <span className={`block whitespace-nowrap ${active ? "font-semibold text-ink" : "text-dim group-hover:text-ink"}`}>{s.label}</span>
              <Readout page={s.page} />
            </span>
          </button>
        );
      })}
      <div className="mt-auto flex items-center gap-2 border-t border-line px-4 py-3 t-small text-faint">
        {live && <span className="live-dot" aria-hidden />}
        <span className="rail-text whitespace-nowrap">{preview ? "Preview data" : live ? `Updating every ${intervalMs / 1000} s` : "Connecting"}</span>
      </div>
      </nav>
    </div>
  );
}

function ErrorBanner() {
  const error = useStore((s) => s.error);
  if (!error) return null;
  return (
    <div role="alert" className="flex items-center gap-3 border-b border-alarm/60 bg-alarm/10 px-5 py-2 text-alarm">
      <span className="flex-1">{error}</span>
      <button className="cursor-pointer text-dim hover:text-ink" onClick={clearError}>
        Dismiss
      </button>
    </div>
  );
}

export default function App() {
  const route = useStore((s) => s.route);

  // Every page carries its section colour: label tabs and the rail handle read --sec.
  useEffect(() => {
    document.documentElement.style.setProperty("--sec", sectionOf(route.page)?.color ?? "var(--color-accent)");
  }, [route.page]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      const n = Number(e.key);
      if (Number.isInteger(n) && n >= 0 && n < pages.length) {
        e.preventDefault();
        navigate(pages[n]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (route.page === "home") {
    return (
      <>
        <Suspense fallback={<div className="h-full bg-deep" />}>
          <Home />
        </Suspense>
        <Toasts />
      </>
    );
  }

  return (
    <div className="flex h-full">
      <Rail current={route.page} />
      <main key={route.page} className="page-enter page-ambient relative flex min-w-0 flex-1 flex-col pl-[58px]">
        <ErrorBanner />
        {route.page === "overview" && <Overview />}
        {route.page === "resources" && <Resources focus={route.focus} />}
        {route.page === "dev" && <DevEnvironments focus={route.focus} />}
        {route.page === "storage" && <StorageExplorer focus={route.focus} />}
        {route.page === "insights" && <Insights />}
        {route.page === "settings" && <Settings />}
      </main>
      <Toasts />
    </div>
  );
}
