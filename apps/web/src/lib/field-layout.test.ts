import { describe, expect, it } from "vitest";
import { overlaps, placeLabels, receivedRateHz, trailSegments, type Box } from "./field-layout";
import type { HistoryPoint } from "./live-state";

const bounds: Box = { x: 0, y: 0, w: 100, h: 50 };
const p = (t: number, x: number | null = 1, y: number | null = 1): HistoryPoint => ({ t, speed: 1, hr: null, x, y });

describe("placeLabels", () => {
  it("puts a lone label below its marker", () => {
    const { placed, hidden } = placeLabels([{ id: "a", x: 50, y: 25, r: 2 }], [{ id: "a", w: 4, h: 1.5 }], bounds);
    expect(hidden).toEqual([]);
    expect(placed[0].side).toBe("below");
    expect(placed[0].box.y).toBeGreaterThan(27);
  });

  it("moves a label to another side when below is taken by a marker", () => {
    const markers = [
      { id: "a", x: 50, y: 25, r: 2 },
      { id: "b", x: 50, y: 29, r: 2 }, // directly below a
    ];
    const { placed } = placeLabels(markers, [{ id: "a", w: 4, h: 1.5 }], bounds);
    expect(placed[0].side).toBe("above");
  });

  it("never overlaps markers or other labels, and hides what does not fit", () => {
    // A tight cluster of 9 markers: not every label can fit.
    const markers = Array.from({ length: 9 }, (_, i) => ({ id: `m${i}`, x: 50 + (i % 3) * 4.2, y: 25 + Math.floor(i / 3) * 4.2, r: 2 }));
    const { placed, hidden } = placeLabels(markers, markers.map((m) => ({ id: m.id, w: 4, h: 1.5 })), bounds);
    expect(placed.length + hidden.length).toBe(9);
    expect(hidden.length).toBeGreaterThan(0);
    const circles = markers.map((m) => ({ x: m.x - m.r, y: m.y - m.r, w: 2 * m.r, h: 2 * m.r }));
    for (const l of placed) {
      for (const c of circles) expect(overlaps(l.box, c)).toBe(false);
      for (const o of placed) if (o !== l) expect(overlaps(l.box, o.box)).toBe(false);
    }
  });

  it("keeps labels inside the bounds", () => {
    const { placed } = placeLabels([{ id: "a", x: 1, y: 49, r: 0.8 }], [{ id: "a", w: 4, h: 1.5 }], bounds);
    const b = placed[0].box;
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.y + b.h).toBeLessThanOrEqual(50);
  });

  it("avoids obstacles such as painted yard numbers", () => {
    const below = { x: 47, y: 27, w: 6, h: 3 };
    const { placed } = placeLabels([{ id: "a", x: 50, y: 25, r: 2 }], [{ id: "a", w: 4, h: 1.5 }], bounds, [below]);
    expect(placed[0].side).toBe("above");
  });

  it("places labels in priority order (first wins the contested spot)", () => {
    const markers = [
      { id: "a", x: 50, y: 25, r: 2 },
      { id: "b", x: 50, y: 33, r: 2 },
    ];
    // a's "below" and b's "above" are the same gap between them; a asks first.
    const { placed } = placeLabels(markers, [{ id: "a", w: 4, h: 3 }, { id: "b", w: 4, h: 3 }], bounds);
    expect(placed.find((l) => l.id === "a")?.side).toBe("below");
    expect(placed.find((l) => l.id === "b")?.side).not.toBe("above");
  });
});

describe("receivedRateHz", () => {
  it("is null with too few samples", () => {
    expect(receivedRateHz([p(0), p(1000)])).toBeNull();
  });
  it("uses the median interval, so one late sample does not change it", () => {
    expect(receivedRateHz([p(0), p(1000), p(2000), p(3000), p(9000)])).toBeCloseTo(1);
    expect(receivedRateHz([p(0), p(200), p(400), p(600)])).toBeCloseTo(5);
  });
  it("ignores duplicate timestamps", () => {
    expect(receivedRateHz([p(0), p(0), p(500), p(1000), p(1500)])).toBeCloseTo(2);
  });
});

describe("trailSegments", () => {
  const pts = [p(0, 0, 0), p(1000, 1, 0), p(2000, 2, 0), p(3000, null, null), p(4000, 4, 0), p(9000, 5, 0)];
  it("joins only consecutive received positions inside the window", () => {
    const s = trailSegments(pts, 4000, 10_000);
    expect(s.map((x) => [x.x1, x.x2])).toEqual([
      [0, 1],
      [1, 2],
    ]); // the missing position at 3 s breaks the line; nothing is bridged
  });
  it("breaks on a time gap and fades by age", () => {
    const s = trailSegments(pts, 9000, 10_000);
    expect(s.some((x) => x.x1 === 4 && x.x2 === 5)).toBe(false); // 5 s gap
    expect(s[0].age01).toBeGreaterThan(s[s.length - 1].age01);
  });
});
