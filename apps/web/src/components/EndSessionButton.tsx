"use client";

import { useState, useTransition } from "react";
import { endSession } from "@/app/actions";
import { useCanEdit } from "@/components/account/CoachOnly";

/** Two-step stop: ending a session is irreversible (tracking stops for every device). */
export function EndSessionButton({ sessionId }: { sessionId: string }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const canEdit = useCanEdit();
  const pill = "min-h-11 rounded-full px-4 font-semibold";
  if (!canEdit) return null; // a viewer cannot end a session
  if (!confirming) {
    return (
      <button type="button" className={`${pill} border`} style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={() => setConfirming(true)} data-tip="End session: stop tracking every device. You will be asked to confirm">
        End session
      </button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2" role="group" aria-label="Confirm ending the session">
      <span className="text-sm">End now? Tracking stops for every device and cannot be resumed.</span>
      <button
        type="button"
        disabled={pending}
        className={`${pill} disabled:opacity-60`}
        style={{ background: "var(--down)", color: "var(--on-solid)" }}
        data-tip="Confirm end: stop tracking now. The session cannot be resumed; its data stays for replay and metrics"
        onClick={() =>
          start(async () => {
            const r = await endSession(sessionId);
            if (r?.error) setError(r.error);
            else setConfirming(false);
          })
        }
      >
        {pending ? "Ending…" : "Confirm end"}
      </button>
      <button type="button" className={`${pill} border`} style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={() => { setConfirming(false); setError(null); }} data-tip="Cancel: keep the session running">
        Cancel
      </button>
      {error && <span role="alert" className="text-sm" style={{ color: "var(--down)" }}>{error}</span>}
    </span>
  );
}
