import { describe, expect, it } from "vitest";
import { squarify } from "./treemap";

describe("squarify", () => {
  const sizes = [600, 300, 200, 100, 50, 50];
  const boxes = squarify(sizes, (v) => v, 400, 300);

  it("gives every item an area proportional to its size", () => {
    const total = sizes.reduce((a, b) => a + b, 0);
    for (const b of boxes) expect(b.w * b.h).toBeCloseTo((b.item / total) * 400 * 300, 6);
  });

  it("fills the rectangle exactly with no overlap or overflow", () => {
    const area = boxes.reduce((t, b) => t + b.w * b.h, 0);
    expect(area).toBeCloseTo(400 * 300, 6);
    for (const b of boxes) {
      expect(b.x).toBeGreaterThanOrEqual(-1e-9);
      expect(b.y).toBeGreaterThanOrEqual(-1e-9);
      expect(b.x + b.w).toBeLessThanOrEqual(400 + 1e-6);
      expect(b.y + b.h).toBeLessThanOrEqual(300 + 1e-6);
    }
    for (let i = 0; i < boxes.length; i += 1)
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i];
        const b = boxes[j];
        const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        expect(overlapX <= 1e-6 || overlapY <= 1e-6).toBe(true);
      }
  });

  it("keeps cells reasonably square", () => {
    const worst = Math.max(...boxes.map((b) => Math.max(b.w / b.h, b.h / b.w)));
    expect(worst).toBeLessThan(4);
  });

  it("leaves out items with no size and handles empty input", () => {
    expect(squarify([0, 10], (v) => v, 10, 10)).toHaveLength(1);
    expect(squarify([], (v: number) => v, 10, 10)).toEqual([]);
    expect(squarify([5], (v) => v, 0, 10)).toEqual([]);
  });
});
