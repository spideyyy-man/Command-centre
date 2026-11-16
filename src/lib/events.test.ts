import { describe, expect, it } from "vitest";
import { filterEvents } from "./events";
import type { HistoryEvent } from "./types";

const ev = (text: string, severity: HistoryEvent["severity"], subject: string | null, evidence: string[] = []): HistoryEvent => ({ t: 1, text, severity, subject, evidence });
const all = [ev("Chrome used a lot of memory", "warning", "app:path:chrome", ["2.1 GB for 60 s"]), ev("site started running", "info", "project:d:\site", ["Vite on port 5173"]), ev("CPU high", "warning", null)];

describe("filterEvents", () => {
  it("filters by severity and subject kind, treating no subject as system", () => {
    expect(filterEvents(all, "warning", "all", "").map((e) => e.text)).toEqual(["Chrome used a lot of memory", "CPU high"]);
    expect(filterEvents(all, "all", "project", "").map((e) => e.text)).toEqual(["site started running"]);
    expect(filterEvents(all, "all", "system", "").map((e) => e.text)).toEqual(["CPU high"]);
  });
  it("searches text and evidence, ignoring case", () => {
    expect(filterEvents(all, "all", "all", "PORT 5173").map((e) => e.text)).toEqual(["site started running"]);
    expect(filterEvents(all, "all", "all", "chrome")).toHaveLength(1);
  });
});
