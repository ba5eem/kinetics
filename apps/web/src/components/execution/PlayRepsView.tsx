"use client";

import { CoachOnly } from "@/components/account/CoachOnly";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AttackDir, PlacementFit, PlayRepListResponse, SnapSuggestion, SuggestResponse } from "@kinetics/metrics";
import { createRep, suggestReps, type Placement } from "@/app/sessions/play-rep-actions";
import { getJson } from "@/lib/api";
import { choicePrompt, chosenText, groupPlays } from "@/lib/play-choices";
import { PlayChoiceControls, useChosenPlay, usePlayChoices } from "../playbook/play-choices";
import { assignmentsToSave, clockText, findStatus, matchDistanceText, noMatchText, parsePlaysQuery, placementText, placementToSave, repName, snapStartersText, spotAcrossText, spotLineText, unconfirmedDefenders } from "@/lib/execution-view";
import { useTheme } from "../concepts/shared";
import { TeamHeader, selectStyle } from "../team/parts";

/*
 * P06-M04: the plays run in a session (docs/design/execution.md). The coach picks a play and a
 * drill (or the moment or range chosen in the replay); the app suggests each snap from when the
 * group started moving together, with who wore which device and where the ball was. Choosing
 * "Compare" stores that alignment as a rep and opens the comparison, where every part of it can
 * be changed.
 */

const btn = "min-h-11 px-4 rounded-full text-sm font-semibold";
const solid = { background: "var(--accent)", color: "var(--on-accent)" };
const outline = { border: "var(--border-w) solid var(--border)", color: "var(--text)" };

export function PlayRepsView({ sessionId }: { sessionId: string }) {
  const [theme, setTheme] = useTheme();
  const router = useRouter();
  const search = useSearchParams().toString();
  const fromReplay = useMemo(() => parsePlaysQuery(search), [search]);
  const [data, setData] = useState<PlayRepListResponse | null>(null);
  // Audit #81: the whole playbook as light summaries, a page at a time; the chosen play is read on its own.
  const choices = usePlayChoices();
  const [error, setError] = useState<string | null>(null);
  // A link may name the play (the Simulation Lab's run of a play does).
  const [playId, setPlayId] = useState(() => new URLSearchParams(search).get("play") ?? "");
  const [windowId, setWindowId] = useState<string>("");
  // Suggestions with the exact inputs they were found for (audit #72).
  const [found, setFound] = useState<{ key: string; res: SuggestResponse } | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  // Per suggested snap: the coach confirmed the defenders matched to devices whose side is not recorded.
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});
  // Per suggested snap: a revised fit the API returned because the stored positions no longer give the one shown (#71).
  const [revised, setRevised] = useState<Record<string, PlacementFit>>({});
  // Per snap without an automatic match: the coach's own choice of drawn player, device and direction (#76).
  const [manual, setManual] = useState<Record<string, { playerId: string; deviceId: string; dir: AttackDir | null }>>({});
  /** Bumped whenever the play or the window changes, so a reply to an earlier search is dropped. */
  const searchRef = useRef(0);

  useEffect(() => {
    const ac = new AbortController();
    getJson<PlayRepListResponse>(`/v1/sessions/${encodeURIComponent(sessionId)}/plays`, ac.signal).then(
      (d) => setData(d),
      (e) => !ac.signal.aborted && setError(`The plays of this session could not be loaded (${String(e)}).`),
    );
    return () => ac.abort();
  }, [sessionId]);

  // Default window: the replay's moment or range, else the last drill, else the session.
  useEffect(() => {
    if (!data || windowId) return;
    const t = setTimeout(() => {
      const drills = data.windows.filter((w) => w.kind === "drill");
      setWindowId(fromReplay.at !== null ? "at" : fromReplay.from !== null ? "range" : (drills[drills.length - 1]?.id ?? "session"));
    }, 0);
    return () => clearTimeout(t);
  }, [data, windowId, fromReplay]);

  const chosen = useChosenPlay(playId);
  const play = chosen.play && chosen.play.id === playId ? chosen.play : null;
  const groups = useMemo(() => groupPlays(choices.list.rows ?? []), [choices.list.rows]);
  // A linked play not (yet) in the pages shown is still offered, under its own name.
  const listed = (choices.list.rows ?? []).some((p) => p.id === playId);
  const chosenProblem = chosenText(chosen.state, chosen.error);
  const win = data?.windows.find((w) => w.id === windowId);
  const range =
    windowId === "at" && fromReplay.at !== null
      ? { at: new Date(fromReplay.at).toISOString() }
      : windowId === "range" && fromReplay.from !== null && fromReplay.to !== null
        ? { from: new Date(fromReplay.from).toISOString(), to: new Date(fromReplay.to).toISOString() }
        : win
          ? { from: win.from, to: win.to }
          : null;
  /** The inputs a search uses: suggestions are shown only while these are still the ones selected. */
  const inputsKey = play && range ? JSON.stringify([play.id, range]) : null;
  const shown = found && found.key === inputsKey && found.res.playId === play?.id ? found.res : null;

  /** Forget suggestions and drop any search still running: the play or the window changed. */
  const invalidate = () => {
    searchRef.current++;
    setFound(null);
    setConfirmed({});
    setBusy(false);
    setStatus("");
  };

  /** Searches the selected window, or (audit #82) continues an incomplete search from where it stopped. */
  const find = async (continueFrom?: string) => {
    if (!play || !range || !inputsKey) return;
    const mine = ++searchRef.current;
    setBusy(true);
    setStatus(continueFrom ? "Looking for the next snaps…" : "Looking for snaps…");
    const r = await suggestReps(sessionId, play.id, continueFrom && range.to !== undefined ? { from: continueFrom, to: range.to } : range);
    if (mine !== searchRef.current) return; // a later search or a changed selection replaced this one
    setBusy(false);
    if (!r.ok) {
      setFound(null);
      setStatus(r.error);
      return;
    }
    setFound({ key: inputsKey, res: r.data });
    setConfirmed({});
    setRevised({});
    setManual({});
    setStatus(findStatus(r.data));
  };

  /** The alignment saved for a snap: the fit shown (or a revised one the coach accepted), or the coach's manual match. */
  const placementOf = (s: SnapSuggestion): Placement | null => {
    if (!play) return null;
    const label = `${play.document.name} · ${clockText(s.snapAt)}`;
    if (s.suggestion) {
      const fit = revised[s.snapAt] ?? placementToSave(s, play.document.players, !!confirmed[s.snapAt]);
      const assignments = assignmentsToSave(s, play.document.players, !!confirmed[s.snapAt]);
      // Nothing left to fit (every match was an unconfirmed defender): no impossible fit is sent.
      if (!fit || assignments.length === 0) return null;
      return { label, snapAt: s.snapAt, spot: null, dir: null, assignments, expectFit: { spot: fit.spot, dir: fit.dir } };
    }
    const m = manual[s.snapAt];
    if (!m || !m.playerId || !m.deviceId || m.dir === null) return null;
    return { label, snapAt: s.snapAt, spot: null, dir: m.dir, assignments: [{ playerId: m.playerId, deviceId: m.deviceId }] };
  };

  const compare = async (s: SnapSuggestion, k: number) => {
    const p = placementOf(s);
    if (!play || !shown || !p) return;
    setBusy(true);
    setStatus("Saving the rep…");
    const r = await createRep(sessionId, play.id, shown.playVersion, p);
    setBusy(false);
    if (!r.ok) {
      // The play changed since the search: these suggestions were made for another drawing.
      if (r.playChanged !== undefined) setFound(null);
      if (r.fitChanged) {
        // Evidence changed since the suggestion: show the revised alignment; the coach compares again to accept it.
        setRevised({ ...revised, [s.snapAt]: r.fitChanged });
        setStatus(`Snap ${k + 1}: ${r.error} The revised alignment is shown with the snap; choose Compare again to use it.`);
        return;
      }
      setStatus(`Snap ${k + 1} could not be compared: ${r.error}`);
      return;
    }
    router.push(`/sessions/${sessionId}/plays/${r.data.id}?theme=${theme}`);
  };

  return (
    <div className="concept min-h-full flex-1" data-theme={theme} data-testid="plays-run">
      <TeamHeader title="Plays run" sub={data?.sessionName ?? "Loading session…"} synthetic={!!data?.synthetic} theme={theme} setTheme={setTheme} />
      <div className="px-4 pb-4 flex flex-col gap-3 max-w-6xl">
        <p className="text-sm muted max-w-4xl">
          Compare a play drawn in the playbook with what the athletes’ devices recorded. You choose the play and when it was run; the app suggests the
          snap, who wore which device and where the ball was, and you can change all three. Only movement is compared: the data has no ball, no
          players without devices and no events beyond what was recorded.
        </p>
        {error && <p role="alert">{error}</p>}

        <CoachOnly note="Finding and comparing plays needs the coach role.">
          <section className="card p-3 flex flex-col gap-3" aria-labelledby="rf-h" data-testid="rep-finder">
            <h2 id="rf-h" className="font-semibold">Find a play in this session</h2>
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex flex-col gap-1 text-sm min-w-0 max-w-full">
                <span className="label text-xs muted">Play</span>
                <select
                  className="min-h-11 rounded-full px-3 text-sm font-semibold max-w-full"
                  style={selectStyle}
                  value={playId}
                  onChange={(e) => {
                    setPlayId(e.target.value);
                    invalidate();
                  }}
                  data-testid="rep-play"
                  data-tip="Play: the drawn play to look for, from the playbook"
                >
                  <option value="">{choicePrompt(choices.list)}</option>
                  {playId && !listed && (
                    <option value={playId}>{play ? play.document.name : chosen.state === "loading" ? "Loading the linked play…" : "The linked play"}</option>
                  )}
                  {groups.map((c) => (
                    <optgroup key={c.collectionId} label={c.collectionName}>
                      {c.plays.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm min-w-0 max-w-full">
                <span className="label text-xs muted">When</span>
                <select
                  className="min-h-11 rounded-full px-3 text-sm font-semibold max-w-full"
                  style={selectStyle}
                  value={windowId}
                  onChange={(e) => {
                    setWindowId(e.target.value);
                    invalidate();
                  }}
                  data-testid="rep-window"
                  data-tip="When: where to look for snaps: a drill, the whole session, or the moment or range chosen in the replay"
                >
                  {fromReplay.at !== null && <option value="at">The moment from the replay ({clockText(new Date(fromReplay.at).toISOString())}) as the snap</option>}
                  {fromReplay.from !== null && fromReplay.to !== null && (
                    <option value="range">
                      The range from the replay ({clockText(new Date(fromReplay.from).toISOString())}–{clockText(new Date(fromReplay.to).toISOString())})
                    </option>
                  )}
                  {data?.windows.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.kind === "session" ? "Whole session" : `Drill: ${w.label}`} ({clockText(w.from)}–{w.open ? "now" : clockText(w.to)})
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className={btn}
                style={solid}
                onClick={() => void find()}
                disabled={!play || busy}
                aria-disabled={!play || busy || undefined}
                data-testid="find-snaps"
                data-tip={play ? (windowId === "at" ? "Suggest who wore which device and where the ball was, with this moment as the snap" : "Find snaps: moments in this window when the athletes started moving together after standing") : "Choose a play first"}
              >
                {windowId === "at" ? "Use as the snap" : "Find snaps"}
              </button>
            </div>
            <PlayChoiceControls choices={choices} idPrefix="rep-play" inputClass="min-h-11 rounded-full px-3 text-sm" inputStyle={selectStyle} buttonClass={btn} buttonStyle={outline} />
            {chosenProblem && (
              <p role="alert" className="text-sm flex flex-wrap items-center gap-2" data-testid="rep-play-problem">
                ⚠ {chosenProblem}
                {chosen.state === "error" && (
                  <button type="button" className={btn} style={outline} onClick={chosen.retry} data-tip="Try again: load the chosen play again">Try again</button>
                )}
              </p>
            )}
            <p className="text-sm" aria-live="polite" data-testid="rep-finder-status">
              {status}
            </p>
            {shown?.continueFrom && play && (
              <button
                type="button"
                className="btn self-start min-h-11"
                disabled={busy}
                onClick={() => void find(shown.continueFrom!)}
                data-testid="find-more-snaps"
                data-tip="Search the rest of this window, from where the last search stopped"
              >
                Find the next snaps
              </button>
            )}
            {shown && shown.snaps.length > 0 && play && (
              <ol className="flex flex-col gap-2" data-testid="snap-list" data-play={shown.playId} data-play-version={shown.playVersion}>
                {shown.snaps.map((s, k) => {
                  const pending = s.suggestion ? unconfirmedDefenders(s, play.document.players) : [];
                  const fit = s.suggestion ? (revised[s.snapAt] ?? placementToSave(s, play.document.players, !!confirmed[s.snapAt])) : null;
                  const m = manual[s.snapAt] ?? { playerId: "", deviceId: "", dir: null };
                  const setM = (patch: Partial<typeof m>) => setManual({ ...manual, [s.snapAt]: { ...m, ...patch } });
                  const ready = placementOf(s) !== null;
                  return (
                  <li key={s.snapAt} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" data-testid="snap-candidate">
                    <span className="num font-semibold">{clockText(s.snapAt)}</span>
                    <span className="muted">
                      {snapStartersText(s)}
                      {s.suggestion
                        ? ` · ${s.suggestion.assignments.length} of ${play.document.players.length} drawn players matched to a device, ${matchDistanceText(s.suggestion)}`
                        : ""}
                    </span>
                    {s.suggestion && (
                      <span className="basis-full text-sm" data-testid="snap-placement" data-revised={revised[s.snapAt] ? "yes" : "no"}>
                        {fit
                          ? `${revised[s.snapAt] ? "Revised alignment: " : "Alignment saved with Compare: "}${placementText(fit)}`
                          : "Every match is a defender awaiting confirmation: tick the box below to compare them."}
                      </span>
                    )}
                    {!s.suggestion && (
                      <span className="basis-full text-sm" data-testid="snap-no-match" data-devices={s.devicesAtSnap.length}>
                        {noMatchText(s)}
                        {s.devicesAtSnap.length === 0 && (
                          <>
                            {" "}
                            <Link href={`/sessions/${sessionId}/replay?theme=${theme}`} className="underline" data-tip="Replay: choose another moment or range to look for this play in">
                              Open the replay
                            </Link>
                          </>
                        )}
                      </span>
                    )}
                    {!s.suggestion && s.devicesAtSnap.length > 0 && (
                      <fieldset className="basis-full flex flex-wrap items-end gap-3" data-testid="manual-match">
                        <legend className="sr-only">Match by hand</legend>
                        <label className="flex flex-col gap-1 text-sm">
                          <span className="label text-xs muted">Drawn player</span>
                          <select className="min-h-11 rounded-full px-3 text-sm font-semibold" style={selectStyle} value={m.playerId} onChange={(e) => setM({ playerId: e.target.value })} data-testid="manual-player">
                            <option value="">Choose…</option>
                            {play.document.players.map((p) => (
                              <option key={p.id} value={p.id}>{p.label} ({p.side})</option>
                            ))}
                          </select>
                        </label>
                        <label className="flex flex-col gap-1 text-sm">
                          <span className="label text-xs muted">Device</span>
                          <select className="min-h-11 rounded-full px-3 text-sm font-semibold" style={selectStyle} value={m.deviceId} onChange={(e) => setM({ deviceId: e.target.value })} data-testid="manual-device">
                            <option value="">Choose…</option>
                            {s.devicesAtSnap.map((d) => {
                              const ath = shown.athletes.find((x) => x.deviceId === d);
                              return <option key={d} value={d}>{ath ? `#${ath.marker} ${ath.athleteLabel}` : d}</option>;
                            })}
                          </select>
                        </label>
                        <label className="flex flex-col gap-1 text-sm">
                          <span className="label text-xs muted">Offense attacking</span>
                          <select
                            className="min-h-11 rounded-full px-3 text-sm font-semibold"
                            style={selectStyle}
                            value={m.dir === null ? "" : String(m.dir)}
                            onChange={(e) => setM({ dir: e.target.value === "" ? null : (Number(e.target.value) as AttackDir) })}
                            data-testid="manual-dir"
                            data-tip="Direction: one device cannot show which way the offense attacked; choose it"
                          >
                            <option value="">Choose…</option>
                            <option value="1">the right end zone (→)</option>
                            <option value="-1">the left end zone (←)</option>
                          </select>
                        </label>
                        <span className="text-xs muted basis-full">The ball is placed from that athlete&apos;s position at the snap; the other drawn players stay not tracked. Everything can be changed in the comparison.</span>
                      </fieldset>
                    )}
                    {s.suggestion && s.suggestion.assignments.length > 0 && (
                      <details className="basis-full text-sm" data-testid="snap-mapping">
                        <summary className="cursor-pointer min-h-11 flex items-center">Who the app matched to which device</summary>
                        <ul className="flex flex-wrap gap-x-4 gap-y-1">
                          {s.suggestion.assignments.map((a) => {
                            const pl = play.document.players.find((x) => x.id === a.playerId);
                            const ath = shown.athletes.find((x) => x.deviceId === a.deviceId);
                            const unknownSide = s.suggestion!.sideUnknown.includes(a.playerId);
                            return (
                              <li key={a.playerId} data-testid="snap-pair" data-side-unknown={unknownSide ? "yes" : "no"}>
                                <span aria-hidden>{pl?.side === "defense" ? "△" : "○"} </span>
                                {pl?.label ?? a.playerId} ({pl?.side}) ← {ath ? `#${ath.marker} ${ath.athleteLabel}` : a.deviceId}
                                {unknownSide ? <span className="muted"> · side not recorded</span> : ""}
                              </li>
                            );
                          })}
                        </ul>
                      </details>
                    )}
                    {pending.length > 0 && (
                      <label className="basis-full flex items-center gap-2 text-sm min-h-11">
                        <input
                          type="checkbox"
                          className="h-5 w-5"
                          checked={!!confirmed[s.snapAt]}
                          onChange={(e) => {
                            setConfirmed({ ...confirmed, [s.snapAt]: e.target.checked });
                            // Other assignments, another fit: a revised fit for the old ones no longer applies.
                            const rest = { ...revised };
                            delete rest[s.snapAt];
                            setRevised(rest);
                          }}
                          data-testid="confirm-defenders"
                        />
                        <span>
                          Also track {pending.length} drawn defender{pending.length === 1 ? "" : "s"} matched to devices whose team is not recorded as Offense or
                          Defense (check the list above). Unticked, they stay not tracked.
                        </span>
                      </label>
                    )}
                    <button
                      type="button"
                      className={btn}
                      style={outline}
                      onClick={() => compare(s, k)}
                      disabled={busy || !ready}
                      aria-disabled={busy || !ready || undefined}
                      data-testid="compare-snap"
                      data-tip={ready ? "Compare: save this alignment as a rep and open the comparison, where the snap, the ball and the athletes can be changed" : s.suggestion ? "Compare: confirm the defenders above first" : s.devicesAtSnap.length ? "Compare: choose the drawn player, the device and the direction first" : "Compare: no athlete has a position at this moment"}
                    >
                      Compare
                    </button>
                  </li>
                  );
                })}
              </ol>
            )}
            <p className="text-xs muted">
              A suggested snap is when the athletes the play has moving at the snap (at least {shown?.minStarted ?? "a few"}) started from standing within one
              second of each other. It follows the real snap by their reaction, and it can be a false start, a huddle breaking or another drill: a real rep usually lines up closer to the drawing. Check it in the comparison.
            </p>
          </section>
        </CoachOnly>

        <section className="card p-3 flex flex-col gap-2" aria-labelledby="rl-h">
          <h2 id="rl-h" className="font-semibold">Reps compared ({data?.reps.length ?? 0})</h2>
          {data && data.reps.length === 0 && <p className="text-sm muted">None yet. Find a play above.</p>}
          {data && data.reps.length > 0 && (
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Reps compared (scrolls sideways on narrow screens)">
              <table className="w-full text-sm" data-testid="rep-list">
                <thead>
                  <tr className="text-left muted text-xs">
                    <th className="py-1 pr-3 font-semibold">Rep</th>
                    <th className="py-1 pr-3 font-semibold">Snap</th>
                    <th className="py-1 pr-3 font-semibold">Athletes</th>
                    <th className="py-1 pr-3 font-semibold">Ball</th>
                    <th className="py-1 pr-3 font-semibold">Play</th>
                  </tr>
                </thead>
                <tbody>
                  {data.reps.map((r) => (
                    <tr key={r.id} style={{ borderTop: "1px solid var(--border)" }}>
                      <td className="py-1 pr-3">
                        <Link href={`/sessions/${sessionId}/plays/${r.id}?theme=${theme}`} className="min-h-11 min-w-11 inline-flex items-center font-semibold" data-testid="rep-link" data-tip="Open the comparison of this rep">
                          {repName(r)}
                        </Link>
                      </td>
                      <td className="py-1 pr-3 num">{clockText(r.snapAt)}</td>
                      <td className="py-1 pr-3 num">
                        {r.assignments.length} of {r.document.players.length}
                      </td>
                      <td className="py-1 pr-3">
                        {spotLineText(r.spot, r.dir)}, {spotAcrossText(r.spot, r.dir)} {r.dir === 1 ? "→" : "←"} <span className="muted">({r.spotSource === "fitted" ? "fitted" : "placed by hand"})</span>
                      </td>
                      <td className="py-1 pr-3">
                        {r.document.name} <span className="muted">v{r.playVersion}{r.playId === null ? " · deleted from the playbook" : r.playChanged ? " · changed since" : ""}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
      <nav aria-label="Other views" className="flex flex-wrap gap-2 px-4 pb-4 text-sm">
        <Link href={`/sessions/${sessionId}/replay?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline font-semibold" style={{ color: "var(--text)" }} data-tip="Replay: play back this session; choose a moment or a range there to look for a play in it">
          Replay
        </Link>
        <Link href={`/playbook?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Playbook: draw or change plays">
          Playbook
        </Link>
        <Link href={`/sessions/${sessionId}/spatial?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Spatial: heatmap, regions, spacing and routes for this session">
          Spatial
        </Link>
        <Link href={`/sessions/${sessionId}?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Session: go back to this session's page">
          Session
        </Link>
      </nav>
    </div>
  );
}
