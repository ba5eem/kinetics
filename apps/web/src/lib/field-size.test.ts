import { describe, expect, it } from "vitest";
import { DEFAULT_SIZE, FIELD_MIN, PRESETS, SIDE_MAX, SIDE_MIN, SIDE_STEP, clampSide, fieldMaxH, parseSize, sideForKey } from "./field-size";

describe("field size", () => {
  it("keeps the side panel within its limits and leaves the field its minimum", () => {
    expect(clampSide(10)).toBe(SIDE_MIN);
    expect(clampSide(5000)).toBe(SIDE_MAX);
    expect(clampSide(412.6)).toBe(413);
    // 1000 px of room: the field keeps FIELD_MIN, so the side panel can take at most 520.
    expect(clampSide(640, 1000)).toBe(1000 - FIELD_MIN);
    // Too little room for both: the side panel still keeps its minimum.
    expect(clampSide(640, 500)).toBe(SIDE_MIN);
  });

  it("moves the handle with the separator keys", () => {
    expect(sideForKey(380, "ArrowLeft")).toBe(380 + SIDE_STEP); // handle left: wider side panel, smaller field
    expect(sideForKey(380, "ArrowRight")).toBe(380 - SIDE_STEP);
    expect(sideForKey(SIDE_MIN, "ArrowRight")).toBe(SIDE_MIN);
    expect(sideForKey(380, "Home")).toBe(SIDE_MAX);
    expect(sideForKey(380, "Home", 1000)).toBe(520);
    expect(sideForKey(380, "End")).toBe(SIDE_MIN);
    expect(sideForKey(380, "Enter")).toBeNull();
  });

  it("caps the field height by preset, and not once dragged", () => {
    expect(fieldMaxH(DEFAULT_SIZE)).toBe(PRESETS.standard.maxH);
    expect(fieldMaxH({ preset: "large", sideW: 300 })).toBe("none");
    expect(fieldMaxH({ preset: "custom", sideW: 500 })).toBe("none");
  });

  it("reads a stored size, and falls back to Standard for anything else", () => {
    expect(parseSize(null)).toEqual(DEFAULT_SIZE);
    expect(parseSize("not json")).toEqual(DEFAULT_SIZE);
    expect(parseSize('{"preset":"huge"}')).toEqual(DEFAULT_SIZE);
    expect(parseSize('{"preset":"compact","sideW":999}')).toEqual({ preset: "compact", sideW: PRESETS.compact.sideW });
    expect(parseSize('{"preset":"custom","sideW":455}')).toEqual({ preset: "custom", sideW: 455 });
    expect(parseSize('{"preset":"custom","sideW":9000}')).toEqual({ preset: "custom", sideW: SIDE_MAX });
    expect(parseSize('{"preset":"custom"}')).toEqual(DEFAULT_SIZE);
  });
});
