import { useState } from "react";
import { navigate } from "../lib/store";
import type { Insight } from "../lib/types";
import { Badge, Button, Empty } from "./ui";

const basisText = { measured: "Measured directly", derived: "Calculated from measurements", estimate: "An estimate, from names and command lines" } as const;

/** Where to look next for a finding's subject, if it has one. */
export function subjectTarget(kind: string | undefined, key: string | undefined): { label: string; go: () => void } | null {
  if (!kind || !key) return null;
  if (kind === "app") return { label: "Open in Resource manager", go: () => navigate("resources", key) };
  if (kind === "project") return { label: "Open in Dev environments", go: () => navigate("dev", key) };
  if (kind === "drive") return { label: "Open in Storage explorer", go: () => navigate("storage", key) };
  if (key === "memory" || key === "cpu" || key === "disk") return { label: "See what's using it", go: () => navigate("resources") };
  return null;
}

/** Current findings as cards: what is observed, the rule's basis and the readings behind it, and where to look. */
export function FindingList({ insights, limit = 12 }: { insights: Insight[]; limit?: number }) {
  const [open, setOpen] = useState<string | null>(null);
  const sorted = [...insights].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "warning" ? -1 : 1)).slice(0, limit);
  if (!sorted.length) return <Empty title="Nothing to report right now">Findings appear when a reading crosses one of your limits, with the readings behind it.</Empty>;
  return (
    <ul className="grid gap-2 p-3 sm:grid-cols-2">
      {sorted.map((i) => {
        const target = subjectTarget(i.subject?.kind, i.subject?.key);
        const expanded = open === i.id;
        return (
          <li key={i.id} className="flex flex-col gap-2 rounded-[var(--radius-panel)] border border-line bg-ground p-3" style={{ boxShadow: `inset 3px 0 0 ${i.severity === "warning" ? "var(--color-warn)" : "var(--color-line-strong)"}` }}>
            <div className="flex items-start gap-2">
              <p className={`flex-1 ${i.basis === "estimate" ? "is-estimate" : ""}`}>{i.text}</p>
              <Badge tone={i.severity === "warning" ? "warn" : "neutral"}>{i.severity === "warning" ? "Needs a look" : "Note"}</Badge>
            </div>
            <p className="t-small text-faint">Observed now. {basisText[i.basis]}.</p>
            {expanded && (
              <ul className="space-y-0.5 border-t border-line pt-2 t-small text-dim">
                {i.evidence.length ? i.evidence.map((e) => <li key={e}>{e}</li>) : <li>No readings were attached to this finding.</li>}
              </ul>
            )}
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" variant="ghost" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : i.id)}>
                {expanded ? "Hide evidence" : "Evidence"}
              </Button>
              {target && (
                <Button size="sm" variant="ghost" onClick={target.go}>
                  {target.label}
                </Button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
