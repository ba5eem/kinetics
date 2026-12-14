import { mpsToMph } from "@kinetics/field";

/** Unknown values render as an em dash — never as 0 (DECISIONS.md D-008). */
export const DASH = "—";

export const fmtSpeedMph = (mps: number | null) => (mps === null ? DASH : mpsToMph(mps).toFixed(1));
export const fmtAccuracy = (m: number | null) => (m === null ? DASH : `±${m.toFixed(1)} m`);
export const fmtTime = (iso: string | null, timeZone?: string) =>
  iso === null ? DASH : new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", ...(timeZone ? { timeZone } : {}) });
export const fmtDateTime = (iso: string | null, timeZone?: string) =>
  iso === null
    ? DASH
    : new Date(iso).toLocaleString([], {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        ...(timeZone ? { timeZone } : {}),
      });
const localDayKey = (iso: string, timeZone?: string) =>
  new Date(iso).toLocaleDateString("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", ...(timeZone ? { timeZone } : {}) });
/** Session start/end span with calendar date; includes the end date when the session spans days (audit #125). */
export function fmtSessionSpan(startedAt: string, endedAt: string | null, timeZone?: string): string {
  if (endedAt === null) return `● In progress since ${fmtDateTime(startedAt, timeZone)}`;
  const sameDay = localDayKey(startedAt, timeZone) === localDayKey(endedAt, timeZone);
  return `${fmtDateTime(startedAt, timeZone)} – ${sameDay ? fmtTime(endedAt, timeZone) : fmtDateTime(endedAt, timeZone)}`;
}
/** An age (of the newest measurement, or of the last receipt when that is unknown), e.g. "0.4 s ago", "12 s ago", "3 min ago". */
export const fmtAge = (s: number) =>
  s < 10 ? `${s.toFixed(1)} s ago` : s < 120 ? `${Math.round(s)} s ago` : `${Math.round(s / 60)} min ago`;
