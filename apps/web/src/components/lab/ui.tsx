import type { ReactNode } from "react";

/** Small shared pieces of the Simulation Lab screens (walking-skeleton styling, light theme). */

export const fieldStyle = { background: "var(--surface)", borderColor: "var(--border)", color: "var(--text)" } as const;
export const inputCls = "min-h-11 rounded-xl border px-3 w-full";
export const secondaryCls = "min-h-11 inline-flex items-center justify-center rounded-full border px-4 font-semibold no-underline disabled:opacity-50";
export const primaryCls = "min-h-11 inline-flex items-center justify-center rounded-full px-5 font-semibold text-white disabled:opacity-60";

export function Card(p: { title: string; step?: string; children: ReactNode; id?: string }) {
  const id = p.id ?? `card-${p.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 rounded-2xl border p-4" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
      <h2 id={id} className="font-semibold flex items-baseline gap-2">
        {p.step && <span className="num text-sm" style={{ color: "var(--text-2)" }}>{p.step}</span>}
        {p.title}
      </h2>
      {p.children}
    </section>
  );
}

export function Field(p: { label: string; htmlFor: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <div className={`flex flex-col gap-1 ${p.className ?? ""}`}>
      <label htmlFor={p.htmlFor} className="text-sm font-semibold">{p.label}</label>
      {p.children}
      {p.hint && <span className="text-xs" style={{ color: "var(--text-2)" }}>{p.hint}</span>}
    </div>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  return <p role="alert" className="text-sm" style={{ color: "var(--down)" }}>{children}</p>;
}

export function Notice() {
  return (
    <p className="text-xs rounded-xl px-3 py-2" style={{ color: "var(--warn-fg)", background: "var(--warn-bg)" }} data-testid="lab-notice">
      <b>SYNTHETIC DATA ONLY.</b> The Simulation Lab creates simulated athletes and devices in new synthetic sessions; it
      never touches a real session. Simulated heart rate is illustrative and unvalidated: never use it for medical,
      clinical or safety decisions.
    </p>
  );
}
