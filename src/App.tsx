import { useState } from "react";
import { useStore } from "./lib/store";
import Overview from "./pages/Overview";
import Hardware from "./pages/Hardware";
import Processes from "./pages/Processes";
import LocalServers from "./pages/LocalServers";
import Network from "./pages/Network";
import Storage from "./pages/Storage";
import History from "./pages/History";
import Settings from "./pages/Settings";

const pages = [
  "Overview",
  "Processes",
  "Hardware",
  "Local servers",
  "Storage",
  "Network",
  "History",
  "Settings",
] as const;
type Page = (typeof pages)[number];

function NavCount({ page }: { page: Page }) {
  const value = useStore((s) => {
    if (page === "Processes") return s.frame?.process_count ?? null;
    if (page === "Local servers") return s.sockets?.listeners.length ?? null;
    return null;
  });
  return value == null ? null : <span className="text-dim">{value}</span>;
}

function StatusBar() {
  const intervalMs = useStore((s) => s.intervalMs);
  const preview = useStore((s) => s.preview);
  const live = useStore((s) => s.frame !== null);
  return (
    <div className="mt-auto flex items-center gap-2 px-3 pb-3 text-dim">
      {live && <span className="live-dot" aria-hidden />}
      <span>{preview ? "Preview data" : live ? `Every ${intervalMs / 1000} s` : "Connecting"}</span>
    </div>
  );
}

export default function App() {
  const [page, setPage] = useState<Page>("Overview");
  const error = useStore((s) => s.error);
  return (
    <div className="flex h-full max-[720px]:flex-col">
      <nav
        aria-label="Sections"
        className="scroll-thin flex w-40 shrink-0 flex-col gap-px border-r border-line pt-3 max-[720px]:w-full max-[720px]:flex-row max-[720px]:overflow-x-auto max-[720px]:border-r-0 max-[720px]:border-b max-[720px]:pt-0"
      >
        <span className="px-3 pb-3 text-[15px] font-semibold max-[720px]:hidden">Command Center</span>
        {pages.map((p) => (
          <button
            key={p}
            onClick={() => setPage(p)}
            aria-current={page === p ? "page" : undefined}
            className={`flex shrink-0 cursor-pointer items-center px-3 py-1.5 text-left ${
              page === p ? "bg-raised text-ink" : "text-dim hover:text-ink"
            }`}
          >
            {p}
            <span className="ml-auto pl-2 max-[720px]:hidden">
              <NavCount page={p} />
            </span>
          </button>
        ))}
        <div className="contents max-[720px]:hidden">
          <StatusBar />
        </div>
      </nav>
      <main className="flex min-w-0 flex-1 flex-col">
        {error && (
          <p role="alert" className="border-b border-alarm px-4 py-2 text-alarm">
            {error}
          </p>
        )}
        {page === "Overview" && <Overview />}
        {page === "Hardware" && <Hardware />}
        {page === "Processes" && <Processes />}
        {page === "Local servers" && <LocalServers />}
        {page === "Network" && <Network />}
        {page === "Storage" && <Storage />}
        {page === "History" && <History />}
        {page === "Settings" && <Settings />}
      </main>
    </div>
  );
}
