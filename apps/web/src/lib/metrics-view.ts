import { metresToYards, mpsToMph } from "@kinetics/field";
import type { Flag, MetricValue, NullReason } from "@kinetics/metrics";
import { DASH } from "./format";

/* P05-M01: display of the foundational metrics. Values arrive in SI; conversion happens here only. */

export const REASON_TEXT: Record<NullReason, string> = {
  no_movement_data: "No usable position or speed in this window.",
  no_movement: "The athlete did not move, so there is no average moving speed.",
  window_too_short: "Less than 1 s of continuous data.",
  no_hr_sensor: "This device does not report heart rate.",
  no_hr_data: "No heart-rate readings in this window.",
  hr_max_not_set: "Set this athlete's maximum heart rate to see zones and load.",
  no_data_after_end: "Needs 60 s of data after the window ends.",
  moved_during_recovery: "The athlete kept moving after the window, so recovery was not measured.",
  rest_not_verified: "No movement data after the window, so rest could not be confirmed.",
  insufficient_hr_coverage: "Too few heart-rate readings after the window.",
  rate_too_low: "Needs device-measured speed at about 10 Hz.",
};

export const FLAG_TEXT: Record<Flag, { short: string; long: string }> = {
  low_rate: { short: "LOW RATE", long: "Fewer than 5 samples a second: short efforts and peak speeds are poorly resolved." },
  speed_from_position: { short: "FROM POSITION", long: "Some speeds were computed from positions, not measured by the device." },
  accuracy_unknown: { short: "ACC. UNKNOWN", long: "Some positions came without a reported accuracy." },
  partial_coverage: { short: "PARTIAL", long: "Data covers less than 90 % of the window." },
  simulated_hr: { short: "SIM", long: "Simulated heart rate (synthetic physiology model), not measured." },
  test_signal_hr: { short: "TEST", long: "Heart-rate test signal, not physiology." },
};

/** Display text for a metric value in US football units. */
export function fmtMetric(m: MetricValue | undefined): string {
  if (!m || m.value === null) return DASH;
  const v = m.value;
  switch (m.unit) {
    case "m":
      return Math.round(metresToYards(v)).toLocaleString("en-US");
    case "m/s":
      return mpsToMph(v).toFixed(1);
    case "s":
      return fmtDuration(v);
    case "bpm":
      return String(Math.round(v));
    case "AU":
      return String(Math.round(v));
    default:
      return String(Math.round(v * 10) / 10);
  }
}

/** 0:07, 4:32, 1:02:10. */
export function fmtDuration(s: number): string {
  const t = Math.round(s);
  const h = Math.floor(t / 3600);
  const mm = Math.floor((t % 3600) / 60);
  const ss = String(t % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

export const pct = (f: number | null) => (f === null ? DASH : `${Math.round(f * 100)}%`);

/** Maximum heart rates entered on this device, per session: "<deviceId>:<bpm>" pairs, never sent anywhere but the metrics request. */
export function parseHrMax(text: string | null): Record<string, number> {
  const out: Record<string, number> = {};
  for (const part of (text ?? "").split(",")) {
    const [id, bpm] = part.split(":");
    const n = Number(bpm);
    if (id && /^[A-Za-z0-9_-]{1,64}$/.test(id) && Number.isInteger(n) && n >= 100 && n <= 240) out[id] = n;
  }
  return out;
}
export const hrMaxParam = (m: Record<string, number>) =>
  Object.entries(m)
    .map(([id, n]) => `${id}:${n}`)
    .join(",");

/** mph entered by the coach → m/s for the API (2–12 m/s accepted there). */
export const mphToMps = (mph: number) => (mph * 1609.344) / 3600;
