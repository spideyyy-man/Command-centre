import { describe, expect, it } from "vitest";
import { duration, startedMs } from "./format";

describe("startedMs", () => {
  it("converts a FILETIME to Unix milliseconds", () => {
    // 2026-01-01T00:00:00Z is 13,410,000,000 s after 1601-01-01 in FILETIME ticks of 100 ns.
    expect(startedMs("134116992000000000")).toBe(Date.UTC(2026, 0, 1));
  });
  it("rejects empty and zero values", () => {
    expect(startedMs("0")).toBeNull();
    expect(startedMs("not a time")).toBeNull();
  });
});

describe("duration", () => {
  it("chooses units by size", () => {
    expect(duration(45_000)).toBe("45 s");
    expect(duration(12 * 60_000)).toBe("12 min");
    expect(duration((3 * 60 + 5) * 60_000)).toBe("3 h 5 min");
    expect(duration(2 * 3_600_000)).toBe("2 h");
    expect(duration((2 * 24 + 4) * 3_600_000)).toBe("2 d 4 h");
  });
  it("shows a dash for missing or negative values", () => {
    expect(duration(null)).toBe("–");
    expect(duration(-1)).toBe("–");
  });
});
