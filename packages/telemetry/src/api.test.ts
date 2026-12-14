import { describe, expect, it } from "vitest";
import { SYNTHETIC_HR_SOURCE, TEST_SIGNAL_HR_SOURCE, hrProvenance } from "./api";

describe("heart-rate provenance", () => {
  it("labels model output, the old test signal and real sensors; synthetic samples are never 'measured'", () => {
    expect(hrProvenance({ hr: null, hrSource: null, synthetic: true })).toBeNull();
    expect(hrProvenance({ hr: 120, hrSource: SYNTHETIC_HR_SOURCE, synthetic: true })).toBe("synthetic");
    expect(hrProvenance({ hr: 120, hrSource: TEST_SIGNAL_HR_SOURCE, synthetic: true })).toBe("test-signal");
    expect(hrProvenance({ hr: 120, hrSource: "watch.optical", synthetic: true })).toBe("synthetic");
    expect(hrProvenance({ hr: 120, hrSource: null, synthetic: true })).toBe("synthetic");
    expect(hrProvenance({ hr: 120, hrSource: "synthetic.other", synthetic: false })).toBe("synthetic");
    expect(hrProvenance({ hr: 120, hrSource: "watch.optical", synthetic: false })).toBe("measured");
    // Audit #273: a source its producer names as simulated is never measured; a real strap stays measured.
    expect(hrProvenance({ hr: 120, hrSource: "simulated.hrs", synthetic: false })).toBe("synthetic");
    expect(hrProvenance({ hr: 120, hrSource: "simulated.hrs", synthetic: true })).toBe("synthetic");
    expect(hrProvenance({ hr: 120, hrSource: "ble.hrs", synthetic: false })).toBe("measured");
  });
});
