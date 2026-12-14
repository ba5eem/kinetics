import { hrProvenance, type StoredSample } from "@kinetics/telemetry";

/** The visible statement required wherever simulated heart rate can appear (P03-M03, docs/physiology.md). */
export const HR_DISCLAIMER =
  "Heart rate in this session is simulated by a model, not measured from anyone. It is illustrative and unvalidated: never use it for medical, clinical or safety decisions.";

/** A short non-colour label after a heart-rate value: "sim" (synthetic model) or "test" (test signal). */
export function HrTag({ sample }: { sample: Pick<StoredSample, "hr" | "hrSource" | "synthetic"> | null }) {
  const p = sample ? hrProvenance(sample) : null;
  if (p === null || p === "measured") return null;
  const text = p === "synthetic" ? "sim" : "test";
  const title = p === "synthetic" ? "Simulated heart rate (synthetic physiology model)" : "Test signal, not physiology";
  return (
    <span className="ml-1 text-[10px] font-bold uppercase tracking-wider" style={{ color: "var(--text-2)" }} title={title} data-testid="hr-tag">
      <span aria-hidden="true">{text}</span>
      <span className="sr-only">{title}</span>
    </span>
  );
}

/** The disclaimer line shown under a page header when a session can contain simulated heart rate. */
export function HrDisclaimer() {
  return (
    <p role="note" className="text-xs px-1" style={{ color: "var(--text-2)" }} data-testid="hr-disclaimer">
      <strong style={{ color: "var(--text)" }}>SIMULATED HEART RATE.</strong> {HR_DISCLAIMER}
    </p>
  );
}

/** True when the session is synthetic and any device can report heart rate, or any value shown is simulated. */
export function showsSimulatedHr(
  synthetic: boolean | undefined,
  devices: { capabilities: { hr: boolean }; latest?: Pick<StoredSample, "hr" | "hrSource" | "synthetic"> | null }[],
): boolean {
  return devices.some(
    (d) => (synthetic === true && d.capabilities.hr) || (d.latest != null && hrProvenance(d.latest) === "synthetic"),
  );
}
