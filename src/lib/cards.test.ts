import { describe, expect, it } from "vitest";
import { CARD_H, GAP, cardGrid, foldMore, placeCards, shareText, wheelGate } from "./cards";

describe("cardGrid", () => {
  it("fits up to 5 columns and as many rows as the height allows", () => {
    const g = cardGrid(1400, 900);
    expect(g.cols).toBe(5);
    expect(g.gridTop + g.rows * (CARD_H + GAP) - GAP).toBeLessThanOrEqual(900);
    expect(g.rows).toBeGreaterThanOrEqual(1);
  });
  it("keeps at least 2 columns and 1 row in a tiny area", () => {
    const g = cardGrid(320, 200);
    expect(g.cols).toBe(2);
    expect(g.rows).toBe(1);
    expect(g.side).toBe(16);
  });
});

describe("placeCards", () => {
  it("centres a short last row", () => {
    const g = cardGrid(1400, 900);
    const p = placeCards(g.cols + 1, g);
    expect(p[0].left).toBe(g.side);
    expect(p[g.cols].top).toBe(g.gridTop + CARD_H + GAP);
    expect(p[g.cols].left + g.cw / 2).toBeCloseTo(1400 / 2);
  });
});

describe("foldMore", () => {
  it("keeps everything that fits", () => {
    expect(foldMore([1, 2, 3], 3)).toEqual({ shown: [1, 2, 3], rest: [] });
  });
  it("leaves the last slot for the rest", () => {
    expect(foldMore([1, 2, 3, 4, 5], 3)).toEqual({ shown: [1, 2], rest: [3, 4, 5] });
  });
});

describe("shareText", () => {
  it("rounds big shares and keeps a decimal for small ones", () => {
    expect(shareText(0.426)).toBe("43%");
    expect(shareText(0.035)).toBe("3.5%");
    expect(shareText(0.0001)).toBe("<0.1%");
  });
});

describe("wheelGate", () => {
  it("steps once per gesture however long the momentum lasts", () => {
    const gate = wheelGate(200, 24);
    const steps = [];
    // A trackpad flick: 60 events 16 ms apart, about a second of momentum.
    for (let i = 0; i < 60; i++) steps.push(gate(40 - i * 0.6, i * 16));
    expect(steps.filter((s) => s !== 0)).toEqual([1]);
  });
  it("treats fast mouse notches as one gesture and spaced notches as separate ones", () => {
    const gate = wheelGate(200, 24, 700);
    expect([gate(100, 0), gate(100, 60), gate(100, 120)]).toEqual([1, 0, 0]);
    expect(gate(100, 900)).toBe(1);
    expect(gate(-100, 1800)).toBe(-1);
  });
  it("doesn't take a stall while a level opens for the end of the gesture", () => {
    const gate = wheelGate(200, 24, 700);
    expect(gate(40, 0)).toBe(1);
    // The page stalls for 350 ms building the new level; the same flick's momentum resumes after it.
    expect(gate(30, 380)).toBe(0);
    expect(gate(20, 396)).toBe(0);
    // A deliberate new gesture once the level has opened still works.
    expect(gate(100, 1400)).toBe(1);
  });
  it("ignores tiny jitter below the threshold", () => {
    const gate = wheelGate(200, 24);
    expect(gate(4, 0)).toBe(0);
    expect(gate(-3, 10)).toBe(0);
    expect(gate(5, 500)).toBe(0);
  });
});
