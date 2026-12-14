"use client";

import { useState } from "react";
import { secondaryCls } from "../lab/ui";

/**
 * A destructive button that needs a second press: the first press changes its label to say what will happen.
 * `armedFor` names what the first press was about (e.g. a revision): when it changes, the button disarms, so a
 * second press never confirms something the coach has not seen (audit #112).
 */
export function ConfirmButton({ label, confirmLabel, tip, onConfirm, disabled, armedFor }: { label: string; confirmLabel: string; tip: string; onConfirm: () => void; disabled?: boolean; armedFor?: string | number }) {
  // Armed for one value of `armedFor`: when it changes, the button is no longer armed.
  const [armedAt, setArmedAt] = useState<{ for: string | number | undefined } | null>(null);
  const armed = armedAt !== null && armedAt.for === armedFor;
  const setArmed = (on: boolean) => setArmedAt(on ? { for: armedFor } : null);
  return (
    <button
      type="button"
      className={secondaryCls}
      style={{ borderColor: "var(--down)", color: "var(--down)" }}
      disabled={disabled}
      aria-live="polite"
      data-tip={armed ? `${confirmLabel}: press again to confirm; move away to cancel` : tip}
      onBlur={() => setArmed(false)}
      onClick={() => {
        if (!armed) return setArmed(true);
        setArmed(false);
        onConfirm();
      }}
    >
      {armed ? confirmLabel : label}
    </button>
  );
}
