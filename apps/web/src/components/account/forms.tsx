"use client";

import type { ReactNode } from "react";

/** Shared pieces of the sign-in, setup, account and administration forms. */
export const inputCls = "min-h-11 rounded-xl border px-3 w-full";
export const inputStyle = { background: "var(--surface)", borderColor: "var(--border)", color: "var(--text)" };
export const primaryCls = "min-h-11 rounded-full px-5 font-semibold disabled:opacity-60";
export const primaryStyle = { background: "var(--accent)", color: "var(--on-accent)" };
export const secondaryCls = "min-h-11 rounded-full border px-4 font-semibold disabled:opacity-60";
export const secondaryStyle = { borderColor: "var(--border)", color: "var(--text)" };
export const cardCls = "rounded-2xl border p-4 flex flex-col gap-3";
export const cardStyle = { background: "var(--surface)", borderColor: "var(--border)" };

export function Field({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-semibold text-sm min-w-0 [overflow-wrap:anywhere]">{label}</label>
      {children}
      {hint && <p id={`${id}-hint`} className="text-xs" style={{ color: "var(--text-2)" }}>{hint}</p>}
    </div>
  );
}

export function FormError({ text }: { text: string | null }) {
  if (!text) return null;
  return <p role="alert" className="text-sm" style={{ color: "var(--down)" }}>⚠ {text}</p>;
}

export const PASSWORD_HINT =
  "15–128 characters. No special-character rules — a few unrelated words make a strong password. Common passwords and values derived from your username or organization are rejected. A password manager is welcome.";

export const USERNAME_HINT =
  "3–40 characters, starting with a letter or digit; letters, digits, dot, dash or underscore. No email address is needed.";

