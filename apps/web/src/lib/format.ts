import { mpsToMph } from "@kinetics/field";

/** Unknown values render as an em dash — never as 0 (DECISIONS.md D-008). */
export const DASH = "—";

export const fmtSpeedMph = (mps: number | null) => (mps === null ? DASH : mpsToMph(mps).toFixed(1));
export const fmtAccuracy = (m: number | null) => (m === null ? DASH : `±${m.toFixed(1)} m`);
export const fmtTime = (iso: string | null) =>
  iso === null ? DASH : new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
/** An age (of the newest measurement, or of the last receipt when that is unknown), e.g. "0.4 s ago", "12 s ago", "3 min ago". */
export const fmtAge = (s: number) =>
  s < 10 ? `${s.toFixed(1)} s ago` : s < 120 ? `${Math.round(s)} s ago` : `${Math.round(s / 60)} min ago`;
