import { describe, expect, it } from "vitest";
import { FIELD_BOUNDS, FULL_VIEW, MAX_ZOOM, centreOn, clampView, fitTo, inBox, nextAthlete, panBy, viewBoxOf, viewForKey, zoomAt, zoomText } from "./field-view";

const close = (a: number, b: number, eps = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe("pan and zoom (P04-M02)", () => {
  it("the full view is the whole drawn field", () => {
    expect(viewBoxOf(FULL_VIEW)).toEqual(FIELD_BOUNDS);
  });

  it("keeps the aspect ratio at every zoom", () => {
    for (const z of [1, 1.5, 2.7, 6]) {
      const b = viewBoxOf({ ...FULL_VIEW, zoom: z });
      close(b.w / b.h, FIELD_BOUNDS.w / FIELD_BOUNDS.h);
      close(b.w, FIELD_BOUNDS.w / z);
    }
  });

  it("clamps zoom to 1–6 and keeps the visible box inside the field", () => {
    expect(clampView({ ...FULL_VIEW, zoom: 0.2 }).zoom).toBe(1);
    expect(clampView({ ...FULL_VIEW, zoom: 40 }).zoom).toBe(MAX_ZOOM);
    const b = viewBoxOf({ cx: -500, cy: 900, zoom: 3 });
    close(b.x, FIELD_BOUNDS.x);
    close(b.y + b.h, FIELD_BOUNDS.y + FIELD_BOUNDS.h);
    // At zoom 1 there is nothing to pan.
    expect(panBy(FULL_VIEW, 20, 5)).toEqual(FULL_VIEW);
  });

  it("zooming at a point keeps that point under the pointer", () => {
    const px = 30;
    const py = 12;
    const before = viewBoxOf(FULL_VIEW);
    const v = zoomAt(FULL_VIEW, 2, px, py);
    const after = viewBoxOf(v);
    close((px - before.x) / before.w, (px - after.x) / after.w);
    close((py - before.y) / before.h, (py - after.y) / after.h);
    // and zooming back out at the same point returns to the whole field
    const back = zoomAt(v, 0.5, px, py);
    close(back.zoom, 1);
    expect(viewBoxOf(back)).toEqual(FIELD_BOUNDS);
  });

  it("pans by metres when zoomed", () => {
    const v = zoomAt(FULL_VIEW, 3);
    const moved = panBy(v, 5, -2);
    close(moved.cx - v.cx, 5);
    close(moved.cy - v.cy, -2);
  });

  it("centres on an athlete, zooming in to at least 2×", () => {
    const v = centreOn(FULL_VIEW, 40, 20);
    expect(v.zoom).toBe(2);
    expect(v.cx).toBe(40);
    expect(v.cy).toBe(20);
    expect(centreOn({ ...v, zoom: 4 }, 40, 20).zoom).toBe(4);
  });

  it("fits a group of athletes with a margin", () => {
    const pts = [
      { x: 40, y: 10 },
      { x: 50, y: 20 },
      { x: 45, y: 30 },
    ];
    const b = viewBoxOf(fitTo(pts, 5));
    for (const q of pts) expect(inBox(b, q.x, q.y)).toBe(true);
    expect(b.w).toBeLessThan(FIELD_BOUNDS.w);
    expect(fitTo([])).toEqual(FULL_VIEW);
  });

  it("maps keys to view changes", () => {
    const z = viewForKey(FULL_VIEW, "+")!;
    expect(z.zoom).toBeCloseTo(1.5);
    expect(viewForKey(z, "-")!.zoom).toBeCloseTo(1);
    expect(viewForKey(z, "=")!.zoom).toBeCloseTo(2.25);
    expect(viewForKey(z, "ArrowRight")!.cx).toBeGreaterThan(z.cx);
    expect(viewForKey(z, "ArrowLeft")!.cx).toBeLessThan(z.cx);
    expect(viewForKey(z, "ArrowDown")!.cy).toBeGreaterThan(z.cy);
    expect(viewForKey(z, "ArrowUp")!.cy).toBeLessThan(z.cy);
    expect(viewForKey(z, "0")).toEqual(FULL_VIEW);
    expect(viewForKey(z, "a")).toBeNull();
  });

  it("cycles keyboard selection through athletes", () => {
    const ids = ["a", "b", "c"];
    expect(nextAthlete(ids, null, 1)).toBe("a");
    expect(nextAthlete(ids, null, -1)).toBe("c");
    expect(nextAthlete(ids, "a", 1)).toBe("b");
    expect(nextAthlete(ids, "c", 1)).toBe("a");
    expect(nextAthlete(ids, "a", -1)).toBe("c");
    expect(nextAthlete(ids, "gone", 1)).toBe("a");
    expect(nextAthlete([], "a", 1)).toBeNull();
  });

  it("writes zoom as text", () => {
    expect(zoomText(1)).toBe("1×");
    expect(zoomText(2.25)).toBe("2.3×");
  });
});
