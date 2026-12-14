/** A terminal command to copy: one wide read-only input row with a short prompt. Focus selects the whole command. */
export function CommandLine({ command, label }: { command: string; label: string }) {
  return (
    <div className="cmd" data-testid="command-line">
      <span aria-hidden="true">$</span>
      <input
        readOnly
        value={command}
        aria-label={label}
        title="Select and copy this command, then run it in a terminal"
        onFocus={(e) => e.currentTarget.select()}
        spellCheck={false}
      />
    </div>
  );
}
