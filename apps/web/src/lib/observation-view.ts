import { mpsToMph } from "@kinetics/field";
import { OBS, type Evidence, type NotChecked, type Observation, type RuleId } from "@kinetics/metrics";
import { DASH } from "./format";
import { fmtDuration } from "./metrics-view";

/* P05-M04: how observations read. Values arrive in SI; conversion happens here only. */

export const pctOf = (x: number | null) => (x === null ? DASH : `${Math.round(x * 100)} %`);

/** One evidence value in display units. */
export function fmtEvidence(e: Pick<Evidence, "value" | "unit">): string {
  if (e.value === null) return DASH;
  switch (e.unit) {
    case "fraction":
      return pctOf(e.value);
    case "s":
      return fmtDuration(e.value);
    case "Hz":
      return `${e.value.toFixed(1)} Hz`;
    case "m/s":
      return `${mpsToMph(e.value).toFixed(1)} mph`;
    case "boolean":
      return e.value === 1 ? "yes" : "no";
    default:
      return String(Math.round(e.value));
  }
}

const ev = (o: Observation, key: string) => o.evidence.find((e) => e.key === key) ?? { value: null, unit: "" };
const windowName = (o: Observation) => (o.window.kind === "session" ? "the whole session" : `the drill “${o.window.label ?? "unnamed"}”`);

/** The observation as one plain sentence. It says what the data shows; it never suggests a cause. */
export function observationText(o: Observation): string {
  switch (o.rule) {
    case "data.none":
      return "No usable movement data in this session. Every value for this athlete is unknown, not zero.";
    case "data.partial": {
      const gaps = ev(o, "gaps").value ?? 0;
      const where = gaps === 0 ? "the missing time is at the start or the end" : `${gaps} ${gaps === 1 ? "break" : "breaks"}, the longest ${fmtEvidence(ev(o, "longestGap"))}`;
      return `Movement data for ${fmtEvidence(ev(o, "coverage"))} of the session (${where}). Totals such as distance cover only the measured part.`;
    }
    case "data.low_rate":
      return `About ${fmtEvidence(ev(o, "effectiveHz"))} of usable samples. Below ${OBS.lowRateHz} Hz, short sprints can be missed or merged, peak speeds can read low, and accelerations are not computed.`;
    case "hr.partial":
      return `Heart rate for ${fmtEvidence(ev(o, "hrCoverage"))} of the session. Heart-rate summaries describe only the part with readings and are flagged PARTIAL.`;
    case "sprint.peak_decline":
      return `In ${windowName(o)}, the median peak speed of the later sprints was ${fmtEvidence(ev(o, "dropShare"))} lower than that of the earlier ones (${fmtEvidence(ev(o, "earlier"))} → ${fmtEvidence(ev(o, "later"))}, ${ev(o, "reps").value} sprints).`;
    case "group.few_full":
      return `${ev(o, "full").value} of ${ev(o, "registered").value} athletes have movement data for at least ${pctOf(OBS.fullCoverage)} of ${windowName(o)}. Group summaries for this window rest on fewer athletes than were registered.`;
  }
}

/** Each rule in words: what it looks at, when it fires, what it does not mean. Mirrors docs/observations.md. */
export const RULE_TEXT: Record<RuleId, { short: string; when: string; notMeaning: string }> = {
  "data.none": {
    short: "No movement data",
    when: "An athlete's device is registered but no usable position or speed arrived for the whole session.",
    notMeaning: "It does not say whether the athlete took part; the device may have been off, out of range or not worn.",
  },
  "data.partial": {
    short: "Partial movement data",
    when: `Movement data covers less than ${pctOf(OBS.fullCoverage)} of the whole session (but more than none).`,
    notMeaning: "Lower totals for this athlete can come from the missing time, not from doing less.",
  },
  "data.low_rate": {
    short: "Low sampling rate",
    when: `Fewer than ${OBS.lowRateHz} usable movement samples per second of measured time.`,
    notMeaning: "Values are not wrong, but short efforts and peaks are poorly resolved.",
  },
  "hr.partial": {
    short: "Partial heart rate",
    when: `A device that reports heart rate covers less than ${pctOf(OBS.hrCoverage)} of the whole session with heart rate.`,
    notMeaning: "It says nothing about the athlete's heart; it is about the readings.",
  },
  "sprint.peak_decline": {
    short: "Peak sprint speed fell across repetitions",
    when: `In one marked drill with at least ${OBS.sprintMinReps} sprints, the median peak speed of the later half of the sprints is at least ${pctOf(OBS.sprintDropShare)} and ${mpsToMph(OBS.sprintDropMps).toFixed(1)} mph lower than that of the earlier half. Only checked with full data at ${OBS.lowRateHz} Hz or more.`,
    notMeaning: "It does not say why. Effort, the drill's design, rest, the route or the device can all change peak speed. It is not a fatigue, fitness or injury assessment.",
  },
  "group.few_full": {
    short: "Group summaries rest on few athletes",
    when: `Fewer than ${pctOf(OBS.groupFullShare)} of the registered athletes have movement data for at least ${pctOf(OBS.fullCoverage)} of a window.`,
    notMeaning: "Medians and intervals for this window describe the athletes with data, not necessarily the whole group.",
  },
};

export const NOT_CHECKED_TEXT: Record<NotChecked, string> = {
  no_drills: "no drill was marked in this session",
  no_movement_data: "no movement data",
  partial_data: "data for less than 90 % of the drill (sprints could be missing)",
  low_rate: `below ${OBS.lowRateHz} Hz (peaks poorly resolved)`,
  few_sprints: `fewer than ${OBS.sprintMinReps} sprints in the drill`,
  no_hr_sensor: "no heart-rate sensor",
  truncated: "too much data: the window's later samples were not read (a computation limit, not missing readings)",
};

/** "12 athletes: no movement data (2) · below 5 Hz (10)". */
export const fmtNotChecked = (xs: { reason: NotChecked; count: number }[]) => (xs.length ? xs.map((x) => `${NOT_CHECKED_TEXT[x.reason]} (${x.count})`).join(" · ") : "none");

/** Where the supporting data of an observation can be seen. */
export function observationLinks(o: Observation, theme: string): { href: string; label: string; tip: string }[] {
  const metrics = { href: `/sessions/${o.sessionId}/metrics?${new URLSearchParams({ window: o.window.id, theme })}`, label: "Metrics for this window", tip: "Metrics: every athlete's values in this window, with data quality" };
  if (!o.subject) return [metrics, { href: `/sessions/${o.sessionId}/team?theme=${theme}`, label: "Team report", tip: "Team report: participation and group summaries for this session" }];
  const q = new URLSearchParams({ session: o.sessionId, window: o.window.id, theme });
  // P06-M01: the replay of the same window, with the athlete isolated and charted.
  const r = new URLSearchParams({ ...(o.window.id === "session" ? {} : { drill: o.window.id }), focus: o.subject.deviceId, theme });
  return [
    { href: `/athletes/${encodeURIComponent(o.subject.athleteId)}?${q}`, label: "Timeline", tip: `Timeline: ${o.subject.athleteLabel}'s speed, heart rate, drills and sprints through this session` },
    metrics,
    { href: `/sessions/${o.sessionId}/replay?${r}`, label: "Replay", tip: `Replay: watch ${o.window.id === "session" ? "this session" : "this drill"} on the field with #${o.subject.marker} isolated and charted` },
  ];
}
