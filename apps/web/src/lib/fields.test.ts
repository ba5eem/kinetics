import { describe, expect, it } from "vitest";
import { averageFixes, axisText, bearingText, fieldErrorText, formatAccuracyInput, cornerKeyBox, fieldChoiceLabels, metresText, parseAccuracyInput, parseCoordinatePair, parseDegrees, qualityText, scaleBarMetres, scaleText, sizeText } from "./fields";

describe("field screen helpers (P07-M03)", () => {
  it("states sizes in the units a coach uses", () => {
    expect(sizeText("american_football", 109.728, 48.768)).toBe("120 × 53⅓ yd (with end zones)");
    expect(sizeText("soccer", 105, 68)).toBe("105 × 68 m (115 × 74 yd)");
  });

  it("states orientation as degrees and compass points", () => {
    expect(bearingText(75)).toBe("75.0° (ENE)");
    expect(bearingText(359.96)).toBe("360.0° (N)");
    expect(axisText(255)).toBe("Runs ENE–WSW");
    expect(axisText(0)).toBe("Runs N–S");
  });

  it("formats metres", () => {
    expect(metresText(0.034)).toBe("0.03 m");
    expect(metresText(2.34)).toBe("2.3 m");
    expect(metresText(14.4)).toBe("14 m");
  });

  it("gives every verdict a symbol and words", () => {
    expect(qualityText({ method: "corners", quality: "consistent", points: [] })).toMatchObject({ symbol: "✓", label: "Consistent" });
    expect(qualityText({ method: "corners", quality: "check_points", points: [] })).toMatchObject({ symbol: "!", label: "Check the corners" });
    expect(qualityText({ method: "corners", quality: "unchecked", points: [] }).label).toBe("Not checked");
    expect(qualityText({ method: "manual", quality: "unchecked", points: [] }).label).toBe("Entered by hand");
    expect(qualityText({ method: "corners", quality: "no_bearing", points: [] })).toMatchObject({ symbol: "✕", label: "Cannot fix the bearing" });
    expect(qualityText({ method: "corners", quality: "no_bearing", points: [] }).detail).toMatch(/cannot be saved or used/);
  });

  it("describes the scale check", () => {
    expect(scaleText(1.002)).toMatch(/matches/);
    expect(scaleText(1.05)).toBe("Measured corners are 5.0 % further apart than the field's size.");
    expect(scaleText(0.9)).toMatch(/10.0 % closer together/);
    expect(scaleText(null)).toBeNull();
    expect(scaleText(0.006)).toMatch(/do not match the field's shape/);
  });

  it("reads one box's value in decimal degrees, the same way for every box (#140)", () => {
    expect(parseDegrees(" 39.10432 ", "lat")).toEqual({ value: 39.10432 });
    expect(parseDegrees("-95.6°", "lon")).toEqual({ value: -95.6 });
    expect(parseDegrees("+.5", "lat")).toEqual({ value: 0.5 });
    expect(parseDegrees("75 °", "bearing")).toEqual({ value: 75 });
    expect(parseDegrees("-90", "lat")).toEqual({ value: -90 });
    expect(parseDegrees("180", "lon")).toEqual({ value: 180 });
    // Range errors.
    expect(parseDegrees("90.1", "lat")).toEqual({ problem: expect.stringMatching(/−90 to 90/) });
    expect(parseDegrees("-180.5", "lon")).toEqual({ problem: expect.stringMatching(/−180 to 180/) });
    expect(parseDegrees("360", "bearing")).toEqual({ problem: expect.stringMatching(/less than 360/) });
    // A decimal comma is explained, never read as 391 or as a pair.
    expect(parseDegrees("39,1", "lat")).toEqual({ problem: expect.stringMatching(/use a point for decimals/) });
    // Unsupported formats.
    for (const t of ["", "N39.1", "39 6 15", "39°06'", "1e2", "0x10", "39.1, -95.6", "Infinity", "--1", "39."]) {
      const r = parseDegrees(t, "lat");
      if (t === "39.") expect(r).toEqual({ value: 39 });
      else expect(r, t).toHaveProperty("problem");
    }
  });

  it("reads a pasted latitude, longitude pair, and never half of a malformed one (#140)", () => {
    expect(parseCoordinatePair("39.1, -95.6")).toEqual({ lat: 39.1, lon: -95.6 });
    expect(parseCoordinatePair("39.1,-95.6")).toEqual({ lat: 39.1, lon: -95.6 });
    expect(parseCoordinatePair(" 39.1° -95.6° ")).toEqual({ lat: 39.1, lon: -95.6 });
    expect(parseCoordinatePair("39.1; -95.6")).toEqual({ lat: 39.1, lon: -95.6 });
    // Not a pair: an ordinary single value is pasted into the box as usual.
    expect(parseCoordinatePair("39.10432")).toBeNull();
    expect(parseCoordinatePair("-95.6°")).toBeNull();
    expect(parseCoordinatePair("")).toBeNull();
    // A decimal comma, or a pair of whole degrees? Refused as ambiguous.
    expect(parseCoordinatePair("39,1")).toHaveProperty("problem");
    // Malformed or out of range: a problem, no values.
    for (const t of ["95, 39", "39.1, -195.6", "39 6 15", "N39.1 W95.6", "39,1, -95,6", "39.1, abc"]) {
      const r = parseCoordinatePair(t);
      expect(r, t).toHaveProperty("problem");
      expect(r, t).not.toHaveProperty("lat");
    }
  });

  it("chooses a scale bar that fits inside the plan (#144)", () => {
    expect(scaleBarMetres(13.6)).toBe(2);
    expect(scaleBarMetres(150)).toBe(20);
    expect(scaleBarMetres(408)).toBe(100);
    expect(scaleBarMetres(4)).toBe(1);
    expect(scaleBarMetres(0.9)).toBeCloseTo(0.2, 10);
    for (const w of [5, 13.6, 40, 118, 150, 408, 1000]) {
      const m = scaleBarMetres(w);
      expect(m).toBeLessThanOrEqual(w / 4);
      expect(m).toBeGreaterThan(w / 4 / 2.5);
    }
  });

  it("bounds the corner key and keeps its proportions (#144)", () => {
    for (const [l, w] of [[10, 10], [10, 300], [300, 10], [109.728, 48.768], [105, 68]] as const) {
      const k = cornerKeyBox(l, w);
      expect(k.width).toBeLessThanOrEqual(192 + 1e-9);
      expect(k.height).toBeLessThanOrEqual(160 + 1e-9);
      expect(k.W / k.H).toBeCloseTo(l / w, 9);
    }
    // The football key keeps its former size.
    expect(cornerKeyBox(109.728, 48.768).width).toBeCloseTo(192, 6);
  });

  it("labels field choices so venue and field never run together (#142)", () => {
    const labels = fieldChoiceLabels([
      { id: "fld_b", name: "Side · Main", venueName: "Choice", synthetic: true },
      { id: "fld_a", name: "Main", venueName: "Choice · Side", synthetic: true },
      { id: "fld_c", name: "Main (synthetic)", venueName: "Real", synthetic: false },
      { id: "fld_d", name: "Main", venueName: "Real (synthetic)", synthetic: false },
    ]);
    expect(labels.get("fld_b")).toBe("“Side · Main” at “Choice” — synthetic venue");
    expect(labels.get("fld_a")).toBe("“Main” at “Choice · Side” — synthetic venue");
    expect(new Set(labels.values()).size).toBe(4);
    // Names built to collide even with quotes get a stable suffix by id.
    const odd = fieldChoiceLabels([
      { id: "fld_2", name: "X” at “Y", venueName: "Z", synthetic: false },
      { id: "fld_1", name: "X", venueName: "Y” at “Z", synthetic: false },
    ]);
    expect(odd.get("fld_1")).toMatch(/\(choice 1 of 2\)$/);
    expect(odd.get("fld_2")).toMatch(/\(choice 2 of 2\)$/);
  });

  it("averages fixes and keeps the median reported accuracy (not divided by √n)", () => {
    expect(averageFixes([])).toBeNull();
    expect(averageFixes([
      { lat: 39.1, lon: -95.6, accuracyM: 4 },
      { lat: 39.1002, lon: -95.6002, accuracyM: 8 },
      { lat: 39.1001, lon: -95.6001, accuracyM: null },
    ])).toEqual({ lat: expect.closeTo(39.1001, 9), lon: expect.closeTo(-95.6001, 9), accuracyM: 6 });
    expect(averageFixes([{ lat: 1, lon: 2, accuracyM: null }])!.accuracyM).toBeNull();
  });

  it("averages fixes either side of the antimeridian beside them, not at 0° (#129)", () => {
    // Metres between a result and the antimeridian at the equator.
    const offM = (lon: number) => Math.abs(180 - Math.abs(lon)) * 111_320;
    for (const first of [-179.99999, 179.99999]) {
      const two = averageFixes([{ lat: 0, lon: first, accuracyM: 2 }, { lat: 0, lon: -first, accuracyM: 2 }])!;
      expect(offM(two.lon)).toBeLessThan(1);
      expect(two.accuracyM).toBe(2);
      const five = averageFixes(Array.from({ length: 5 }, (_, i) => ({ lat: 0, lon: i % 2 ? -first : first, accuracyM: i + 1 })))!;
      expect(offM(five.lon)).toBeLessThan(2);
      expect(Math.abs(five.lon)).toBeLessThanOrEqual(180);
      expect(five.accuracyM).toBe(3);
    }
    // One side only: the mean stays on that side, within the normal range.
    const east = averageFixes([{ lat: 10, lon: 179.9999, accuracyM: null }, { lat: 10, lon: 179.9997, accuracyM: null }])!;
    expect(east.lon).toBeCloseTo(179.9998, 9);
  });

  it("refuses to average fixes that cannot be one spot (#129)", () => {
    expect(averageFixes([{ lat: 0, lon: 0, accuracyM: 5 }, { lat: 0, lon: 180, accuracyM: 5 }])).toBeNull();
    expect(averageFixes([{ lat: 39.1, lon: -95.6, accuracyM: 5 }, { lat: 39.2, lon: -95.6, accuracyM: 5 }])).toBeNull();
  });

  it("explains refusals", () => {
    expect(fieldErrorText(422, { error: "synthetic_mismatch" })).toMatch(/fictional/);
    // P08-R01 conflicts (audit #131, #132).
    expect(fieldErrorText(409, { error: "calibration_changed" })).toMatch(/calibrated by someone else/);
    expect(fieldErrorText(409, { error: "venue_changed" })).toMatch(/venue changed/);
    expect(fieldErrorText(422, { error: "calibration_failed", message: "at least two reference points are needed" })).toMatch(/two reference points/);
    expect(fieldErrorText(422, { error: "outside_projection_domain", message: "corner B would be at latitude 80.00050°" })).toBe(
      "Kinetics maps fields between 80° S and 80° N only. (corner B would be at latitude 80.00050°)",
    );
  });

  it("preserves sub-decimetre positive accuracy values and explains the 1,000 m ceiling (#145)", () => {
    // Sub-decimetre median from five 0.03 m fixes must never round to "0.0".
    const sub = averageFixes(Array.from({ length: 5 }, () => ({ lat: 39.1, lon: -95.6, accuracyM: 0.03 })))!;
    expect(sub.accuracyM).toBe(0.03);
    const formattedSub = formatAccuracyInput(sub.accuracyM);
    expect(formattedSub).toBe("0.03");
    expect(parseAccuracyInput(formattedSub)).toEqual({ value: 0.03 });
    expect(formatAccuracyInput(0.005)).toBe("0.005");
    expect(parseAccuracyInput(formatAccuracyInput(0.005))).toEqual({ value: 0.005 });

    // Ordinary readings and mixed missing readings.
    expect(formatAccuracyInput(4)).toBe("4.0");
    expect(formatAccuracyInput(3.7)).toBe("3.7");
    const mixed = averageFixes([
      { lat: 39.1, lon: -95.6, accuracyM: 0.03 },
      { lat: 39.1, lon: -95.6, accuracyM: null },
      { lat: 39.1, lon: -95.6, accuracyM: 0.05 },
    ])!;
    expect(formatAccuracyInput(mixed.accuracyM)).toBe("0.04");
    expect(formatAccuracyInput(null)).toBe("");
    expect(formatAccuracyInput(0)).toBe("");

    // Validation: blank stays unknown (null), valid passes, invalid explains the (0, 1000] bounds.
    expect(parseAccuracyInput("")).toEqual({ value: null });
    expect(parseAccuracyInput("   ")).toEqual({ value: null });
    expect(parseAccuracyInput("1000")).toEqual({ value: 1000 });
    expect(parseAccuracyInput("0")).toEqual({ problem: expect.stringMatching(/above 0 and at most 1,000 m/) });
    expect(parseAccuracyInput("-2")).toEqual({ problem: expect.stringMatching(/above 0 and at most 1,000 m/) });
    expect(parseAccuracyInput("1000.1")).toEqual({ problem: expect.stringMatching(/1,000 m/) });
    expect(parseAccuracyInput("abc")).toEqual({ problem: expect.stringMatching(/above 0 and at most 1,000 m/) });
  });
});
