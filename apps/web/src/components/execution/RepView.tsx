"use client";

import { CoachOnly } from "@/components/account/CoachOnly";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { YARD_M } from "@kinetics/field";
import { sideOfTeam, snapStartCheck, type ActionComparison, type Assignment, type PlayerComparison, type PlayRep, type PlayRepResponse, type RepAthlete } from "@kinetics/metrics";
import { playTiming, type PlayDoc } from "@kinetics/playbook";
import { deleteRep, updateRep, type Placement } from "@/app/sessions/play-rep-actions";
import { getJson } from "@/lib/api";
import {
  athleteText,
  clockText,
  dirText,
  drawnAt,
  firstDrawnStartS,
  fmtYd1,
  fromSnapText,
  labelForRealignment,
  offsetText,
  placed,
  recordedAt,
  rebaseDraft,
  repName,
  spotAcrossText,
  spotLineText,
  startText,
  statusText,
  timeDiffText,
  trailOf,
  trailRuns,
  viewBoxOf,
  withinError,
  type RepDraft,
} from "@/lib/execution-view";
import { ConceptField, Segmented, useTheme } from "../concepts/shared";
import { TeamHeader, selectStyle } from "../team/parts";

/*
 * P06-M04: one rep of a drawn play next to what was recorded (docs/design/execution.md). The field
 * shows the drawing (dashed) and the stored positions (solid, with their accuracy band) around the
 * snap; a time control moves both. The table says, per drawn player, how the alignment, the start,
 * the path and each drawn point compare, each with its possible error. The alignment (snap, ball,
 * athletes) can be changed and applied.
 */

const btn = "min-h-11 px-3 rounded-full text-sm font-semibold";
const solid = { background: "var(--accent)", color: "var(--on-accent)" };
const outline = { border: "var(--border-w) solid var(--border)", color: "var(--text)" };
const mono = { fontFamily: "IBM Plex Mono, ui-monospace, monospace", fontWeight: 700 };

type Draft = RepDraft;

const draftOf = (rep: PlayRep): Draft => ({
  snapMs: Date.parse(rep.snapAt),
  spot: rep.spotSource === "coach" ? rep.spot : null,
  dir: rep.dir,
  // In player order, so two drafts with the same assignments compare equal (rebaseDraft sorts the same way).
  assignments: Object.fromEntries(rep.assignments.map((a) => [a.playerId, a.deviceId] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
});

const sameDraft = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);

export function RepView({ sessionId, repId }: { sessionId: string; repId: string }) {
  const [theme, setTheme] = useTheme();
  const router = useRouter();
  const [data, setData] = useState<PlayRepResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [t, setT] = useState(0);
  /** What the first press of Delete armed (see remove). */
  const [confirmFor, setConfirmFor] = useState<string | null>(null);

  /*
   * #80: edits made while an Apply (and the reload after it) is in flight are kept. `submitted` is the draft
   * that was sent, `base` the saved alignment the page last loaded; a reload carries the coach's later
   * changes onto the newly saved alignment instead of replacing them.
   */
  const draftRef = useRef<Draft | null>(null);
  const submittedRef = useRef<Draft | null>(null);
  const baseRef = useRef<{ repId: string; draft: Draft } | null>(null);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  useEffect(() => {
    const ac = new AbortController();
    getJson<PlayRepResponse>(`/v1/sessions/${encodeURIComponent(sessionId)}/plays/${encodeURIComponent(repId)}`, ac.signal).then(
      (d) => {
        const saved = draftOf(d.rep);
        const cur = draftRef.current;
        const base = baseRef.current?.repId === d.rep.id ? baseRef.current.draft : null;
        const from = submittedRef.current ?? base;
        const next = cur && from ? rebaseDraft(cur, from, saved) : saved;
        const pending = !sameDraft(next, saved);
        if (submittedRef.current && pending) setStatus("Applied. Changes you made while it was applying are not applied yet: apply again to compare with them.");
        submittedRef.current = null;
        baseRef.current = { repId: d.rep.id, draft: saved };
        draftRef.current = next;
        setData(d);
        setDraft(next);
        setError(null);
        setBusy(false);
        setConfirmFor(null); // a reload asks again before deleting (audit #73)
      },
      (e) => {
        if (ac.signal.aborted) return;
        submittedRef.current = null;
        setBusy(false);
        setError(
          // Audit #82: the API refuses rather than compare from an incomplete read.
          String(e).includes("422")
            ? "This rep cannot be compared: there is more telemetry around its snap than one read may hold, and an incomplete comparison is not shown."
            : `This rep could not be loaded (${String(e)}).`,
        );
      },
    );
    return () => ac.abort();
  }, [sessionId, repId, reload]);

  const changed = data && draft ? !sameDraft(draft, draftOf(data.rep)) : false;

  const apply = async () => {
    if (!data || !draft) return;
    const p: Placement = {
      label: labelForRealignment(data.rep),
      snapAt: new Date(draft.snapMs).toISOString(),
      spot: draft.spot,
      dir: draft.spot ? draft.dir : null,
      assignments: Object.entries(draft.assignments).map(([playerId, deviceId]): Assignment => ({ playerId, deviceId })),
    };
    setConfirmFor(null);
    setBusy(true);
    setStatus("Comparing…");
    const sent = draft;
    let r: Awaited<ReturnType<typeof updateRep>>;
    try {
      r = await updateRep(sessionId, repId, p, data.rep.version);
    } catch {
      r = { ok: false, error: "No answer from the server, so it is not known whether the alignment was applied. Your changes are still here: apply again." };
    }
    if (!r.ok) {
      // Nothing was saved: the whole draft stays pending (on a conflict, carried onto the newer saved alignment).
      setStatus(r.error);
      if (r.conflict) setReload((n) => n + 1);
      else setBusy(false);
      return;
    }
    // Busy until the comparison is loaded again, so a second Apply cannot go out on the old version.
    submittedRef.current = sent;
    setStatus("Applied. The comparison below uses the new alignment.");
    setReload((n) => n + 1);
  };

  /*
   * The first press arms deletion of exactly what is shown: this rep, at this version, with this draft
   * (audit #73). Any edit, apply, reload or other rep disarms it, and the API deletes only that version.
   */
  const shownKey = data && draft ? JSON.stringify([data.rep.id, data.rep.version, draft]) : null;
  const confirmDelete = confirmFor !== null && confirmFor === shownKey;
  const remove = async () => {
    if (!data || !shownKey) return;
    if (!confirmDelete) {
      setConfirmFor(shownKey);
      return;
    }
    setConfirmFor(null);
    const r = await deleteRep(sessionId, repId, data.rep.version);
    if (!r.ok) {
      setStatus(r.error);
      if (r.conflict) setReload((n) => n + 1);
      return;
    }
    router.push(`/sessions/${sessionId}/plays?theme=${theme}`);
  };

  const rep = data?.rep;
  const c = data?.comparison;
  const athletes = useMemo(() => new Map((data?.athletes ?? []).map((a) => [a.deviceId, a])), [data]);
  const snapIso = rep ? rep.snapAt : null;

  return (
    <div className="concept min-h-full flex-1" data-theme={theme} data-testid="rep-view">
      <TeamHeader title={rep ? repName(rep) : "Rep"} sub={data?.sessionName ?? "Loading…"} synthetic={!!data?.synthetic} theme={theme} setTheme={setTheme} />
      <div className="px-4 pb-4 flex flex-col gap-3">
        {error && <p role="alert">{error}</p>}
        {data && rep && c && draft && (
          <>
            <p className="text-sm max-w-5xl" data-testid="rep-summary">
              <b>{rep.document.name}</b> (version {rep.playVersion}
              {rep.playId === null ? ", since deleted from the playbook" : rep.playChanged ? "; the play has been changed since: this rep keeps the version it was compared with" : ""}).
              Snap <span className="num">{snapIso && clockText(snapIso)}</span>. Ball on the {spotLineText(rep.spot, rep.dir)}, {spotAcrossText(rep.spot, rep.dir)}, offense {dirText(rep.dir)};{" "}
              {rep.spotSource === "fitted"
                ? `fitted from the alignment of ${data.fit?.used ?? 0} athletes${c.spotUncertaintyM !== null ? ` (possible error ± ${fmtYd1(c.spotUncertaintyM)})` : c.spotUncertaintyUnknown ? " (possible error unknown: a device reported no accuracy at the snap, so distances are not given; place the ball by hand to compare)" : ""}.`
                : "placed by hand."}{" "}
              {rep.assignments.length} of {rep.document.players.length} drawn players have a device.
            </p>

            {noStarts(c, data.params) && (
              <p className="text-sm font-semibold" role="note" data-testid="rep-no-starts">
                ⚠ None of the routes or blocks drawn to start at the snap started from standing within a second of this snap: it may not be the snap of this
                play (a huddle breaking, a walk back, another drill). Check the snap below or in the replay.
              </p>
            )}
            <section className="card p-3 flex flex-col gap-2" aria-labelledby="rv-field">
              <h2 id="rv-field" className="sr-only">
                Field
              </h2>
              <RepField doc={rep.document} rep={rep} c={c} t={t} />
              <TimeBar fromS={c.fromS} toS={c.toS} t={t} setT={setT} />
              <p className="text-xs muted" data-testid="rep-legend">
                Dashed: the drawing, placed where the ball was. Solid: each moving player’s stored positions from just before their drawn movement up to the time shown, with a pale band as wide as the device’s
                typical accuracy (no band when the device did not report it). The line breaks where the device sent no position for longer than three of its usual
                intervals (at least 2 s); a lone position between breaks is a dot. ○ △ drawn players at the time shown; ● the stored position nearest that time (within 0.5 s; none when there is
                none: nothing is interpolated). A thin line joins the two.
              </p>
            </section>

            <ResultsTable doc={rep.document} c={c} athletes={athletes} params={data.params} />

            <CoachOnly note="Adjusting or deleting this comparison needs the coach role.">
              <AdjustPanel
                doc={rep.document}
                rep={rep}
                draft={draft}
                setDraft={setDraft}
                athletes={data.athletes}
                changed={changed}
                busy={busy}
                apply={apply}
                discard={() => setDraft(draftOf(rep))}
                status={status}
                remove={remove}
                confirmDelete={confirmDelete}
              />
            </CoachOnly>

            <Limits params={data.params} />
          </>
        )}
      </div>
      <nav aria-label="Other views" className="flex flex-wrap gap-2 px-4 pb-4 text-sm">
        <Link href={`/sessions/${sessionId}/plays?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline font-semibold" style={{ color: "var(--text)" }} data-tip="Plays run: every rep compared in this session, and finding more" data-testid="rep-back">
          Plays run
        </Link>
        {rep && c && (
          <Link
            href={`/sessions/${sessionId}/replay?theme=${theme}`}
            className="min-h-11 inline-flex items-center px-3 rounded-full no-underline"
            style={{ color: "var(--text-2)" }}
            data-tip="Replay: play back the session with every athlete"
          >
            Replay
          </Link>
        )}
        {rep?.playId && (
          <Link href={`/playbook/plays/${rep.playId}?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Open the play in the playbook (its current version)">
            Open the play
          </Link>
        )}
      </nav>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Field

function Shape({ side, x, y, r, fill, stroke, sw }: { side: "offense" | "defense"; x: number; y: number; r: number; fill: string; stroke: string; sw: number }) {
  if (side === "offense") return <circle cx={x} cy={y} r={r} fill={fill} stroke={stroke} strokeWidth={sw} />;
  const h = r * 1.15;
  return <path d={`M ${x} ${y - h} L ${x + h} ${y + h * 0.75} L ${x - h} ${y + h * 0.75} Z`} fill={fill} stroke={stroke} strokeWidth={sw} strokeLinejoin="round" />;
}

function RepField({ doc, rep, c, t }: { doc: PlayDoc; rep: PlayRep; c: PlayRepResponse["comparison"]; t: number }) {
  const vb = useMemo(() => viewBoxOf(doc, rep, c), [doc, rep, c]);
  const timing = useMemo(() => playTiming(doc), [doc]);
  const drawn = drawnAt(doc, rep, t);
  const byPlayer = new Map(c.players.map((p) => [p.playerId, p]));
  const shown = c.players.filter((p) => p.recorded.length > 0).length;
  const label = `Field around the play: the drawing of ${doc.name} placed at the ball, and the stored positions of ${shown} athletes, at ${fromSnapText(t)}. The table below gives the comparison.`;
  return (
    <div className="mx-auto w-full max-w-4xl" data-testid="rep-field" data-t={t.toFixed(1)}>
      <ConceptField tone="rich" label={label} viewBox={vb} numbers>
        {/* Line of scrimmage, and the ball */}
        <line x1={rep.spot.x} x2={rep.spot.x} y1={-4} y2={60} stroke="var(--r-line)" strokeWidth={0.25} strokeDasharray="1 0.8" opacity={0.8} />
        <ellipse cx={rep.spot.x} cy={rep.spot.y} rx={0.55} ry={0.35} fill="var(--r-mk-fill)" stroke="var(--r-mk-ring)" strokeWidth={0.15} />
        {/* Recorded: bands, then paths. A trail starts just before the player's first DRAWN movement, whether or not
            the player is compared (#75), and breaks where the device was silent (#74): nothing is drawn across a gap. */}
        <g aria-hidden>
          {c.players.map((p) => {
            const trail = trailOf(p.recorded, firstDrawnStartS(timing, p.playerId), t);
            if (trail.length === 0) return null;
            const runs = trailRuns(trail, p.intervalS);
            // The band is as wide as the typical accuracy either side; none when the accuracy is unknown.
            const band = p.medianAccM === null ? 0 : p.medianAccM * 2;
            return (
              <g key={p.playerId} data-testid="rep-recorded" data-player={p.playerId} data-runs={runs.length} data-band={band > 0 ? band.toFixed(2) : "none"}>
                {runs.map((run, i) => {
                  if (run.length === 1) {
                    // An isolated fix: a dot (with its accuracy as a disc), never a line.
                    const q = run[0]!;
                    return (
                      <g key={i} data-testid="rep-fix" data-t={q.t.toFixed(2)}>
                        {band > 0 && <circle cx={q.x} cy={q.y} r={band / 2} fill="var(--r-cover)" fillOpacity={0.08} data-testid="rep-band" />}
                        <circle cx={q.x} cy={q.y} r={0.3} fill="var(--trail)" stroke="var(--r-surround)" strokeOpacity={0.5} strokeWidth={0.15} />
                      </g>
                    );
                  }
                  const d = `M ${run.map((r) => `${r.x} ${r.y}`).join(" L ")}`;
                  return (
                    <g key={i} data-testid="rep-segment" data-from={run[0]!.t.toFixed(2)} data-to={run[run.length - 1]!.t.toFixed(2)}>
                      {band > 0 && <path d={d} fill="none" stroke="var(--r-cover)" strokeOpacity={0.08} strokeWidth={band} strokeLinecap="round" strokeLinejoin="round" data-testid="rep-band" />}
                      <path d={d} fill="none" stroke="var(--r-surround)" strokeOpacity={0.5} strokeWidth={0.4} strokeLinejoin="round" />
                      <path d={d} fill="none" stroke="var(--trail)" strokeWidth={0.2} strokeLinejoin="round" data-testid="rep-line" />
                    </g>
                  );
                })}
              </g>
            );
          })}
        </g>
        {/* Drawn paths */}
        <g aria-hidden data-testid="rep-drawn">
          {timing.actions.map((a) => {
            const pts = a.path.map((q) => placed(q, rep));
            const d = `M ${pts.map((q) => `${q.x} ${q.y}`).join(" L ")}`;
            const last = pts[pts.length - 1]!;
            return (
              <g key={a.actionId}>
                <path d={d} fill="none" stroke="var(--r-surround)" strokeOpacity={0.6} strokeWidth={0.55} strokeDasharray="1.1 0.7" />
                <path d={d} fill="none" stroke="var(--r-line)" strokeWidth={0.25} strokeDasharray="1.1 0.7" />
                {a.kind === "block" ? (
                  <line x1={last.x} y1={last.y - 0.8} x2={last.x} y2={last.y + 0.8} stroke="var(--r-line)" strokeWidth={0.3} />
                ) : (
                  <circle cx={last.x} cy={last.y} r={0.35} fill="var(--r-line)" />
                )}
              </g>
            );
          })}
        </g>
        {/* Players at time t: drawn (hollow), recorded (filled), joined */}
        <g aria-hidden>
          {doc.players.map((pl) => {
            const q = drawn.get(pl.id)!;
            const cmp = byPlayer.get(pl.id);
            const r = cmp ? recordedAt(cmp.recorded, t) : null;
            return (
              <g key={pl.id} data-testid="rep-player" data-player={pl.id} data-recorded={r ? "yes" : "no"}>
                {r && <line x1={q.x} y1={q.y} x2={r.x} y2={r.y} stroke="var(--r-line)" strokeWidth={0.12} />}
                <Shape side={pl.side} x={q.x} y={q.y} r={0.95} fill="none" stroke="var(--r-line)" sw={0.22} />
                <text x={q.x} y={q.y - 1.5} fontSize={1.5} textAnchor="middle" fill="var(--r-num)" stroke="var(--r-surround)" strokeWidth={0.45} paintOrder="stroke" style={mono}>
                  {pl.label}
                </text>
                {r && <Shape side={pl.side} x={r.x} y={r.y} r={0.7} fill="var(--trail)" stroke="var(--r-mk-fill)" sw={0.15} />}
              </g>
            );
          })}
        </g>
      </ConceptField>
    </div>
  );
}

function TimeBar({ fromS, toS, t, setT }: { fromS: number; toS: number; t: number; setT: (v: number) => void }) {
  const [playing, setPlaying] = useState(false);
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  useEffect(() => {
    if (!playing) return;
    let last: number | null = null;
    let raf = 0;
    const step = (now: number) => {
      const dt = last === null ? 0 : (now - last) / 1000;
      last = now;
      const next = tRef.current + dt;
      if (next >= toS) {
        setT(toS);
        setPlaying(false);
        return;
      }
      tRef.current = next;
      setT(next);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, toS, setT]);
  const go = (v: number) => {
    setPlaying(false);
    setT(Math.max(fromS, Math.min(toS, v)));
  };
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="rep-time">
      <button
        type="button"
        className={btn}
        style={solid}
        onClick={() => {
          if (playing) return setPlaying(false);
          if (tRef.current >= toS - 0.05) {
            tRef.current = fromS;
            setT(fromS);
          }
          setPlaying(true);
        }}
        data-testid="rep-play"
        data-tip={playing ? "Pause" : "Play: move the drawing and the stored positions together, in real time"}
      >
        {playing ? "Pause" : "▶ Play"}
      </button>
      {[
        { label: "Start", v: fromS, tip: "Go to the start of the compared window, before any motion" },
        { label: "Snap", v: 0, tip: "Go to the snap" },
        { label: "+1 s", v: 1, tip: "Go to one second after the snap" },
        { label: "+2 s", v: 2, tip: "Go to two seconds after the snap" },
      ].map((m) => (
        <button key={m.label} type="button" className={btn} style={outline} onClick={() => go(m.v)} data-testid={`rep-go-${m.label}`} data-tip={m.tip}>
          {m.label}
        </button>
      ))}
      <label className="flex items-center gap-2 text-sm flex-1 min-w-[200px]">
        <span className="sr-only">Time from the snap</span>
        <input
          type="range"
          min={fromS}
          max={toS}
          step={0.1}
          value={t}
          onChange={(e) => go(Number(e.target.value))}
          className="flex-1 min-h-11"
          aria-valuetext={fromSnapText(t)}
          data-testid="rep-slider"
          data-tip="Time: drag, or use the arrow keys, to move through the rep (0.1 s per step)"
        />
        <span className="num w-16 text-right" aria-live="off" data-testid="rep-t">
          {fromSnapText(t)}
        </span>
      </label>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Results

/**
 * True when routes or blocks drawn to start at the snap were compared and none of them started from
 * standing within `startWindowS` of the snap. Later (delayed) movements never count (#79).
 */
function noStarts(c: PlayRepResponse["comparison"], params: PlayRepResponse["params"]): boolean {
  const k = snapStartCheck(c, params);
  return k.tested > 0 && k.startedNearSnap === 0;
}

function PointsCell({ a, u }: { a: ActionComparison; u: number | null }) {
  return (
    <ul className="flex flex-col gap-0.5">
      {a.points.map((p) => (
        <li key={p.index} data-testid="rep-point" data-reached={p.reached ? "yes" : "no"}>
          <span className="muted">{p.index === a.points.length - 1 ? "End" : `Point ${p.index + 1}`}:</span>{" "}
          {p.closestM === null ? (
            "no stored position after the previous point"
          ) : p.reached ? (
            <>
              closest {fmtYd1(p.closestM)} ({offsetText(p.alongM, p.acrossM)}){withinError(p.closestM, u) ? ", within the possible error" : ""}, {timeDiffText(p.closestS! - p.plannedS)}
            </>
          ) : (
            <>✕ not reached: closest {fmtYd1(p.closestM)} ({offsetText(p.alongM, p.acrossM)})</>
          )}
        </li>
      ))}
    </ul>
  );
}

function ResultsTable({ doc, c, athletes, params }: { doc: PlayDoc; c: PlayRepResponse["comparison"]; athletes: Map<string, RepAthlete>; params: PlayRepResponse["params"] }) {
  const moves = useMemo(() => new Set(playTiming(doc).actions.map((a) => a.playerId)), [doc]);
  const kind = (k: ActionComparison["kind"]) => (k === "route" ? "Route" : k === "block" ? "Block" : "Motion");
  return (
    <section className="card p-3 flex flex-col gap-2" aria-labelledby="rv-res">
      <h2 id="rv-res" className="font-semibold">
        Drawn and recorded, player by player
      </h2>
      <p className="text-xs muted">
        Offsets are from the offense’s point of view: downfield or upfield, the offense’s left or right. ± is the possible error of each distance
        (the device’s typical accuracy{c.spotSource === "fitted" ? ", plus the fitted ball spot’s" : ""}); a distance within it may be no difference at all.
        Times are from the snap you set.
      </p>
      {/* A list rather than a table, so a phone can stack each player (the column labels show on narrow screens). */}
      <div className="hidden md:grid grid-cols-[7rem_11rem_minmax(9rem,14rem)_1fr_5rem] gap-x-3 text-left muted text-xs font-semibold" aria-hidden>
        <span>Drawn</span>
        <span>Athlete</span>
        <span>Lined up</span>
        <span>Movement</span>
        <span>±</span>
      </div>
      <ul className="text-sm" data-testid="rep-results">
        {c.players.map((p: PlayerComparison) => {
          const glyph = p.side === "offense" ? "○" : "△";
          const msg = statusText(p, params, moves.has(p.playerId));
          const lab = (t: string) => <span className="md:sr-only label text-xs muted">{t}: </span>;
          return (
            <li
              key={p.playerId}
              className="grid grid-cols-[auto_1fr] md:grid-cols-[7rem_11rem_minmax(9rem,14rem)_1fr_5rem] gap-x-3 gap-y-1 py-2 md:py-1.5"
              style={{ borderTop: "1px solid var(--border)" }}
              data-testid="rep-row"
              data-status={p.status}
              data-label={p.label}
            >
              <span className="font-semibold whitespace-nowrap">
                <span aria-hidden>{glyph} </span>
                {p.label}
                <span className="sr-only"> ({p.side})</span>
              </span>
              <span>
                <span className="sr-only">Athlete: </span>
                {p.deviceId ? athleteText(athletes.get(p.deviceId)) : <span className="muted">no device</span>}
              </span>
              {p.status !== "compared" ? (
                <span className="muted col-span-2 md:col-span-3">{msg}</span>
              ) : (
                <>
                  <span className="col-span-2 md:col-span-1">
                    {lab("Lined up")}
                    {p.alignment.distanceM === null ? (
                      "no stored position at the snap"
                    ) : (
                      <>
                        {offsetText(p.alignment.alongM, p.alignment.acrossM)}
                        {withinError(p.alignment.distanceM, p.uncertaintyM) ? <span className="muted"> (within the possible error)</span> : ""}
                      </>
                    )}
                  </span>
                  <div className="col-span-2 md:col-span-1">
                    {p.actions.length === 0 ? (
                      <span className="muted">Nothing drawn after the alignment.</span>
                    ) : (
                      <ul className="flex flex-col gap-1.5">
                        {p.actions.map((a) => (
                          <li key={a.actionId} data-testid="rep-action">
                            <b>{kind(a.kind)}</b>{" "}
                            <span className="muted">
                              (drawn {fromSnapText(a.plannedStartS)} to {fromSnapText(a.plannedEndS)})
                            </span>
                            {a.kind !== "motion" && <div>Started: {startText(a)}</div>}
                            <div>
                              Path: {a.pathMedianM === null ? "no stored positions" : `typically ${fmtYd1(a.pathMedianM)} from the drawn line, 90 % within ${fmtYd1(a.pathP90M)}`}{" "}
                              <span className="muted">({a.samples} positions)</span>
                            </div>
                            <PointsCell a={a} u={p.uncertaintyM} />
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <span className="col-span-2 md:col-span-1 num">
                    {lab("±")}
                    {fmtYd1(p.uncertaintyM)}
                    <span className="muted text-xs md:block"> {p.intervalS !== null ? `every ${p.intervalS < 1 ? p.intervalS.toFixed(1) : Math.round(p.intervalS)} s` : ""}</span>
                  </span>
                </>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-xs muted">
        “Closest” is where the athlete came nearest to a drawn point after the previous one, and when; “not reached” means never within{" "}
        {fmtYd1(params.reachM)} plus the possible error. “Started” is when the athlete went from standing to moving. Timing is only as exact as the
        snap and the device’s rate (shown under ±).
      </p>
      {doc.players.length > c.players.filter((p) => p.status === "compared").length && (
        <p className="text-xs muted">Drawn players without a compared device are not guessed: their drawing is shown alone.</p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Alignment

function AdjustPanel(p: {
  doc: PlayDoc;
  rep: PlayRep;
  draft: Draft;
  setDraft: (d: Draft) => void;
  athletes: RepAthlete[];
  changed: boolean;
  busy: boolean;
  apply: () => void;
  discard: () => void;
  status: string;
  remove: () => void;
  confirmDelete: boolean;
}) {
  const { draft, setDraft } = p;
  const nudgeSnap = (ds: number) => setDraft({ ...draft, snapMs: draft.snapMs + ds * 1000 });
  const spot = draft.spot ?? p.rep.spot;
  const move = (along: number, across: number) => setDraft({ ...draft, spot: { x: spot.x + draft.dir * along * YARD_M, y: spot.y + draft.dir * across * YARD_M } });
  const used = new Set(Object.values(draft.assignments));
  return (
    <section className="card p-3 flex flex-col gap-3" aria-labelledby="rv-adj" data-testid="rep-adjust">
      <h2 id="rv-adj" className="font-semibold">
        Alignment: snap, ball and athletes
      </h2>
      <div className="flex flex-wrap items-center gap-2">
        <span className="label text-xs muted w-14">Snap</span>
        <span className="num font-semibold min-w-[7rem]" data-testid="adj-snap">
          {clockText(new Date(draft.snapMs).toISOString())}
        </span>
        {[-1, -0.1, 0.1, 1].map((d) => (
          <button key={d} type="button" className={btn} style={outline} onClick={() => nudgeSnap(d)} data-testid={`adj-snap-${d}`} data-tip={`Move the snap ${Math.abs(d)} s ${d < 0 ? "earlier" : "later"}`}>
            {d < 0 ? "−" : "+"}
            {Math.abs(d)} s
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="label text-xs muted w-14">Ball</span>
        <Segmented
          label="Ball spot"
          options={[
            { id: "fitted", label: "Fitted", tip: "Fitted: place the ball where the athletes’ alignment at the snap fits the drawing best (least squares), and the direction their movement fits" },
            { id: "coach", label: "By hand", tip: "By hand: place the ball yourself, then move it a yard at a time" },
          ]}
          value={draft.spot ? "coach" : "fitted"}
          onChange={(v) => setDraft({ ...draft, spot: v === "coach" ? { ...p.rep.spot } : null, dir: p.rep.dir })}
        />
        {draft.spot && (
          <>
            {[
              { l: "1 yd downfield", a: 1, c: 0 },
              { l: "1 yd upfield", a: -1, c: 0 },
              { l: "1 yd left", a: 0, c: -1 },
              { l: "1 yd right", a: 0, c: 1 },
            ].map((m) => (
              <button key={m.l} type="button" className={btn} style={outline} onClick={() => move(m.a, m.c)} data-tip={`Move the ball ${m.l} (from the offense’s view)`}>
                {m.l}
              </button>
            ))}
            <button type="button" className={btn} style={outline} onClick={() => setDraft({ ...draft, dir: draft.dir === 1 ? -1 : 1 })} data-testid="adj-flip" data-tip="Flip: the offense attacked the other end zone">
              Flip direction
            </button>
          </>
        )}
        <span className="text-sm muted" data-testid="adj-ball">
          {draft.spot ? `${spotLineText(draft.spot, draft.dir)}, ${spotAcrossText(draft.spot, draft.dir)}, ${dirText(draft.dir)}` : "from the athletes’ alignment"}
        </span>
      </div>
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Who wore which device (scrolls sideways on narrow screens)">
        <table className="text-sm">
          <caption className="text-left label text-xs muted pb-1">Who wore which device</caption>
          <tbody>
            {p.doc.players.map((pl) => (
              <tr key={pl.id}>
                <th scope="row" className="pr-3 py-0.5 text-left font-semibold whitespace-nowrap">
                  <span aria-hidden>{pl.side === "offense" ? "○" : "△"} </span>
                  {pl.label}
                </th>
                <td className="py-0.5">
                  <select
                    className="min-h-11 rounded-full px-3 text-sm max-w-[18rem]"
                    style={selectStyle}
                    value={draft.assignments[pl.id] ?? ""}
                    aria-label={`Device of ${pl.label} (${pl.side})`}
                    onChange={(e) => {
                      const next = { ...draft.assignments };
                      if (e.target.value) next[pl.id] = e.target.value;
                      else delete next[pl.id];
                      setDraft({ ...draft, assignments: next });
                    }}
                    data-testid="assign-select"
                    data-tip="Device: the athlete who played this drawn player, or not tracked"
                  >
                    <option value="">Not tracked</option>
                    {p.athletes.map((a) => {
                      // A device registered to Offense or Defense cannot play a drawn player of the other side.
                      const side = sideOfTeam(a.team);
                      const otherSide = side !== null && side !== pl.side;
                      return (
                        <option key={a.deviceId} value={a.deviceId} disabled={otherSide || (used.has(a.deviceId) && draft.assignments[pl.id] !== a.deviceId)}>
                          #{a.marker} {a.athleteLabel}
                          {otherSide ? ` (${a.team})` : ""}
                        </option>
                      );
                    })}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={btn}
          style={solid}
          onClick={p.apply}
          disabled={!p.changed || p.busy}
          aria-disabled={!p.changed || p.busy || undefined}
          data-testid="rep-apply"
          data-tip={p.changed ? "Apply: save this alignment and compare again" : "Apply: nothing changed yet"}
        >
          Apply and compare
        </button>
        <button type="button" className={btn} style={outline} onClick={p.discard} disabled={!p.changed} data-tip="Discard: go back to the saved alignment">
          Discard changes
        </button>
        <span className="flex-1" />
        <button type="button" className={btn} style={outline} onClick={p.remove} data-testid="rep-delete" data-tip={p.confirmDelete ? "Delete: press again to delete this rep (the telemetry is kept)" : "Delete this rep (the telemetry is kept)"}>
          {p.confirmDelete ? "Press again to delete" : "Delete rep"}
        </button>
      </div>
      <p className="text-sm" aria-live="polite" data-testid="rep-status">
        {p.status || (p.changed ? "Changed: apply to compare again." : "")}
      </p>
    </section>
  );
}

function Limits({ params }: { params: PlayRepResponse["params"] }) {
  return (
    <section className="card p-3 text-sm flex flex-col gap-1" aria-labelledby="rv-lim">
      <h2 id="rv-lim" className="font-semibold">
        What this comparison can and cannot tell you
      </h2>
      <ul className="list-disc pl-5 flex flex-col gap-1 muted">
        <li>It compares movement only. There is no ball, so it says nothing about a catch, a throw or who had the ball; athletes without devices and opponents are not in the data and are not guessed.</li>
        <li>The drawing’s speeds are the coach’s plan, drawn at a constant speed from a standing start. Real athletes accelerate, so arriving later than drawn is expected and is not a fault.</li>
        <li>Positions come from the devices: consumer GPS is good to a few metres at best. Each distance carries its possible error (±); athletes whose typical accuracy is worse than {params.compareMaxAccuracyM} m are not compared.</li>
        <li>A fitted ball spot is the best fit to the athletes’ alignment: if everyone lined up a yard deep, it hides that. Place the ball by hand to see it.</li>
        <li>The suggested snap is when the athletes started moving, which follows the real snap. Timing is only as exact as the snap you set and the device’s rate.</li>
        <li>This is a description of one rep, not a grade of an athlete. Nothing here is medical or a measure of effort.</li>
      </ul>
    </section>
  );
}
