export function SyntheticChip({ label = "SYNTHETIC" }: { label?: string }) {
  return (
    <span
      className="text-[11px] font-bold tracking-wider rounded-full px-2.5 py-1"
      style={{ color: "var(--warn-fg)", background: "var(--warn-bg)" }}
    >
      {label}
    </span>
  );
}
