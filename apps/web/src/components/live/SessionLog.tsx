"use client";

import { CoachOnly } from "@/components/account/CoachOnly";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import type { SessionEvent } from "@kinetics/telemetry";
import { addSessionEvent } from "@/app/actions";
import { fmtTime } from "@/lib/format";
import { currentDrill, eventText, fmtElapsed } from "@/lib/live-view";
import type { DeviceView } from "@/lib/live-state";

/*
 * P04-M01: drill information and event marking. Events sit on the session's data
 * timeline: a mark is placed at the newest sample time on this screen (`dataTime`),
 * so it lines up with what the coach was looking at, also for simulated sessions
 * whose clock runs behind the wall clock.
 */

const btn = "min-h-11 rounded-full px-4 text-sm font-semibold disabled:opacity-50";
const outline = { border: "var(--border-w) solid var(--border)", color: "var(--text)" } as const;
const input = "min-h-11 rounded-full px-4 text-sm min-w-0";
const inputStyle = { border: "var(--border-w) solid var(--border)", background: "var(--surface)", color: "var(--text)" } as const;

export function SessionLog(p: {
  sessionId: string;
  events: SessionEvent[];
  ended: boolean;
  /** Newest device time received (ms), or null when nothing has arrived yet: the server's time is used then. */
  dataTime: number | null;
  selected: DeviceView | null;
  markerOf: (deviceId: string) => string | null;
  /** Bumped by "Mark #n" in the athlete detail: focuses the note field with that athlete attached. */
  markRequest: number;
  /** The End session control, shown with the drill controls. */
  endControl: ReactNode;
}) {
  const [note, setNote] = useState("");
  const [about, setAbout] = useState(true);
  const [drillName, setDrillName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const noteRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (p.markRequest > 0) noteRef.current?.focus();
  }, [p.markRequest]);
  const drill = currentDrill(p.events);
  const t = () => (p.dataTime === null ? undefined : new Date(p.dataTime).toISOString());

  const send = (input: Parameters<typeof addSessionEvent>[1], done?: () => void) =>
    start(async () => {
      setError(null);
      const r = await addSessionEvent(p.sessionId, input);
      if (r?.error) setError(r.error);
      else done?.();
    });

  const recent = [...p.events].reverse();
  const disabled = p.ended || pending;
  return (
    <section aria-label="Session log" className="card px-4 py-3 flex flex-col gap-3" data-testid="session-log">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold mr-1">Drill</h2>
        {drill ? (
          <>
            <span className="text-sm" data-testid="log-drill">
              <b>{drill.label}</b>
              {drill.source === "simulator" && <span className="muted"> · from the simulator</span>}
            </span>
            <CoachOnly>
              <button type="button" className={btn} style={outline} disabled={disabled} data-tip="End drill: record that this drill ended now, in the session log" onClick={() => send({ kind: "drill_end", label: drill.label, t: t() })}>
                End drill
              </button>
            </CoachOnly>
          </>
        ) : (
          <CoachOnly>
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (drillName.trim()) send({ kind: "drill_start", label: drillName, t: t() }, () => setDrillName(""));
              }}
            >
              <label className="sr-only" htmlFor="drill-name">Drill name</label>
              <input id="drill-name" className={input} style={inputStyle} placeholder="Drill name, e.g. 7-on-7" maxLength={80} value={drillName} onChange={(e) => setDrillName(e.target.value)} disabled={p.ended} />
              <button type="submit" className={btn} style={outline} disabled={disabled || !drillName.trim()} data-tip="Start drill: record that the named drill started now; the Metrics page can then show this drill on its own">Start drill</button>
            </form>
          </CoachOnly>
        )}
        <span className="flex-1" />
        {p.endControl}
      </div>

      <CoachOnly note="Marking moments and drills needs the coach role.">
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            send({ kind: "mark", label: note, deviceId: about && p.selected ? p.selected.deviceId : null, t: t() }, () => setNote(""));
          }}
        >
          <h2 className="text-sm font-semibold mr-1">Mark</h2>
          <label className="sr-only" htmlFor="mark-note">Note for the mark (optional)</label>
          <input
            id="mark-note"
            ref={noteRef}
            className={`${input} flex-1 basis-48`}
            style={inputStyle}
            placeholder="Note (optional), e.g. good break on the ball"
            maxLength={80}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            disabled={p.ended}
          />
          {p.selected && (
            <label className="min-h-11 inline-flex items-center gap-2 text-sm" data-tip={`About #${p.selected.marker}: link the mark to this athlete`}>
              <input type="checkbox" className="w-5 h-5" checked={about} onChange={(e) => setAbout(e.target.checked)} disabled={p.ended} />
              About #{p.selected.marker}
            </label>
          )}
          <button type="submit" className={btn} style={{ background: "var(--accent)", color: "var(--on-accent)" }} disabled={disabled} data-tip="Mark moment: record this moment, with the note, in the session log below">
            Mark moment
          </button>
        </form>
      </CoachOnly>

      {p.ended && <p className="text-xs muted">The session has ended: nothing more can be recorded.</p>}
      {error && <p role="alert" className="text-sm" style={{ color: "var(--attn)" }}>{error}</p>}

      <div role="log" aria-label="Events, newest first" tabIndex={0} className="relative max-h-48 overflow-auto" data-testid="event-list">
      <ol className="text-sm flex flex-col">
        {recent.length === 0 && <li className="muted text-xs">No marks or drills yet.</li>}
        {recent.map((e) => (
          <li key={e.id} className="flex gap-3 py-1" style={{ borderTop: "1px solid var(--border)" }} data-testid="event" data-kind={e.kind}>
            <span className="num muted w-[104px] shrink-0 whitespace-nowrap">{fmtTime(e.t)}</span>
            <span className="min-w-0">
              <span aria-hidden>{e.kind === "mark" ? "⚑ " : e.kind === "drill_start" ? "▶ " : "■ "}</span>
              {eventText(e, p.markerOf)}
              {e.source === "simulator" && <span className="muted text-xs"> · simulator</span>}
            </span>
          </li>
        ))}
      </ol>
      </div>
      <p className="text-xs muted">Times are on the session&apos;s data clock: a mark is placed at the newest data on this screen.</p>
    </section>
  );
}

/** Header chip: the drill running now and how long it has run on the data clock. */
export function DrillChip({ events, dataTime }: { events: SessionEvent[]; dataTime: number | null }) {
  const drill = currentDrill(events);
  if (!drill) return <span className="text-sm muted" data-testid="drill-info">No drill running</span>;
  const elapsed = dataTime === null ? null : dataTime - Date.parse(drill.t);
  return (
    <span className="text-sm rounded-full px-3 py-1 inline-flex gap-1.5 max-w-[260px] min-w-0" style={{ border: "var(--border-w) solid var(--border)" }} data-testid="drill-info" title={drill.label ?? undefined}>
      <span className="muted">Drill</span>
      <b className="truncate">{drill.label}</b>
      {elapsed !== null && elapsed >= 0 && <span className="num whitespace-nowrap">· {fmtElapsed(elapsed)}</span>}
    </span>
  );
}
