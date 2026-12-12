"use client";

import { useState } from "react";
import { secondaryCls } from "../lab/ui";

/** A destructive button that needs a second press: the first press changes its label to say what will happen. */
export function ConfirmButton({ label, confirmLabel, tip, onConfirm, disabled }: { label: string; confirmLabel: string; tip: string; onConfirm: () => void; disabled?: boolean }) {
  const [armed, setArmed] = useState(false);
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
