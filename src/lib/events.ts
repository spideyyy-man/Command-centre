import type { HistoryEvent } from "./types";

export type EventSeverity = "all" | "warning" | "info";
export type EventKind = "all" | "app" | "project" | "drive" | "system";

/** Events matching a severity, the kind of thing they are about (none counts as system) and a text search over text and evidence. */
export function filterEvents(events: HistoryEvent[], severity: EventSeverity, kind: EventKind, query: string): HistoryEvent[] {
  const q = query.trim().toLowerCase();
  return events.filter(
    (e) =>
      (severity === "all" || e.severity === severity) &&
      (kind === "all" || (e.subject ?? "system:").split(":")[0] === kind) &&
      (!q || e.text.toLowerCase().includes(q) || e.evidence.some((x) => x.toLowerCase().includes(q))),
  );
}
