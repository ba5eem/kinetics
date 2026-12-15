"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import type { AttendanceStatus, SessionSheet } from "@kinetics/telemetry";
import { addNote, addParticipant, addSubstitution, deleteNote, deleteSubstitution, recordAttendance } from "@/app/teams/actions";
import { CoachOnly, useCanEdit } from "@/components/account/CoachOnly";
import { getJson } from "@/lib/api";
import { fmtSessionSpan, fmtTime } from "@/lib/format";
import { ATTENDANCE, KIND_LABEL, attendanceSummary, rosterLabels, substitutionInstant, substitutionTimeText } from "@/lib/teams";
import { Card, ErrorText, Field, fieldStyle, inputCls, primaryCls, secondaryCls } from "../lab/ui";
import { SyntheticChip } from "../SyntheticChip";
import { TeamsHeader, TeamsNotice } from "./shared";

/** A copy of `m` without `key`. */
function without<T>(m: Record<string, T>, key: string): Record<string, T> {
  const next = { ...m };
  delete next[key];
  return next;
}

/** #124: true when `id` is selected but is not among `choices` (the athlete left the list since it was chosen). */
function missingChoice(id: string, choices: readonly { athleteId: string }[]): boolean {
  return id !== "" && !choices.some((c) => c.athleteId === id);
}

/** P07-M02: the record a coach keeps for one practice or game: attendance, notes, substitutions and drills. */
/** The clock when a substitution is submitted (read in the submit handler, never during render). */
const submitTime = (): number => Date.now();

export function SessionSheetView({ sessionId }: { sessionId: string }) {
  const canEdit = useCanEdit();
  const [sheet, setSheet] = useState<SessionSheet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [note, setNote] = useState({ athleteId: "", body: "" });
  const [sub, setSub] = useState({ inId: "", outId: "", time: "" });
  const [pending, run] = useTransition();
  // #108: attendance shown as saved is only what the server acknowledged. A choice being sent is shown apart,
  // and a refused or uncertain one is reported on its row (or above the table when the athlete is gone).
  const [attSending, setAttSending] = useState<Record<string, AttendanceStatus | null>>({});
  const [attProblem, setAttProblem] = useState<Record<string, { name: string; text: string }>>({});
  // #122: attendance is not part of the shared pending state, so the radios are never disabled under the keyboard
  // (a disabled focused radio drops focus to the page). One request per athlete at a time: a newer choice made while
  // one is being saved waits and is sent next, so the last choice is the one stored.
  const attBusy = useRef(new Set<string>());
  const attQueued = useRef(new Map<string, AttendanceStatus | null>());
  // #122: when a refused athlete's row disappears and focus fell to the page, focus moves to the message about it.
  const focusGone = useRef<string | null>(null);
  // #124: the label each selected athlete had when chosen, so a selection whose athlete left the record is still named.
  const [chosenLabels, setChosenLabels] = useState<Record<string, string>>({});
  useEffect(() => {
    const id = focusGone.current;
    if (!id) return;
    focusGone.current = null;
    const el = document.getElementById(`att-gone-${id}`);
    if (el && (!document.activeElement || document.activeElement === document.body)) el.focus();
  });

  const load = useCallback(
    (signal?: AbortSignal) =>
      getJson<SessionSheet>(`/v1/sessions/${encodeURIComponent(sessionId)}/sheet`, signal).then(setSheet, (e: Error) => {
        if (!signal?.aborted) setError(e.message.startsWith("404") ? "This session does not exist, or belongs to another organization." : `Cannot load the session record (${e.message}).`);
      }),
    [sessionId],
  );
  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal);
    return () => ac.abort();
  }, [load]);

  if (!sheet) return <main className="p-6">{error ? <ErrorText>{error}</ErrorText> : <p>Loading session record…</p>}</main>;
  const { session, team, season, roster } = sheet;
  // #114: labels that tell athletes with the same name and number apart, everywhere on this page.
  const labels = rosterLabels([...roster, ...sheet.notInSession]);
  const label = (e: (typeof roster)[number]) => labels.get(e.athleteId) ?? e.displayName;
  const remember = (id: string) => {
    const l = labels.get(id);
    if (id && l) setChosenLabels((m) => (m[id] === l ? m : { ...m, [id]: l }));
  };
  const nameOf = (id: string | null) => {
    const e = id ? roster.find((r) => r.athleteId === id) : undefined;
    return e ? label(e) : id ? "Removed athlete" : "—";
  };
  const act = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, done?: string) =>
    run(async () => {
      setError(null);
      setStatus(null);
      const r = await fn();
      if (!r.ok) return setError(r.error);
      await load();
      if (done) setStatus(done);
    });
  const setAttendance = (athleteId: string, s: AttendanceStatus | null, name: string) => {
    setAttSending((m) => ({ ...m, [athleteId]: s }));
    setAttProblem((m) => without(m, athleteId));
    if (attBusy.current.has(athleteId)) {
      attQueued.current.set(athleteId, s);
      return;
    }
    void sendAttendance(athleteId, s, name);
  };
  const sendAttendance = async (athleteId: string, s: AttendanceStatus | null, name: string): Promise<void> => {
    attBusy.current.add(athleteId);
    let problem: string | null = null;
    try {
      const r = await recordAttendance(session.id, athleteId, s);
      if (r.ok) {
        // Acknowledged: shown as saved even if the refresh below fails.
        setSheet((cur) => {
          if (!cur) return cur;
          const attendance = { ...cur.attendance };
          if (r.data.status) attendance[athleteId] = r.data.status;
          else delete attendance[athleteId];
          return { ...cur, attendance };
        });
      } else problem = `Not saved: ${r.error}`;
    } catch {
      problem = "No answer, so it is not known whether this was saved. The record below is what the server has now.";
    }
    // Reload the authoritative record either way: it keeps changes other coaches made, and drops a refused one.
    try {
      setSheet(await getJson<SessionSheet>(`/v1/sessions/${encodeURIComponent(sessionId)}/sheet`));
    } catch (e) {
      const why = `The record could not be refreshed (${(e as Error).message}); attendance shows what the server last confirmed.`;
      problem = problem ? `${problem.replace(/ The record below is what the server has now\.$/, "")} ${why}` : why;
    }
    attBusy.current.delete(athleteId);
    // A newer choice made meanwhile supersedes this one: send it now.
    if (attQueued.current.has(athleteId)) {
      const next = attQueued.current.get(athleteId)!;
      attQueued.current.delete(athleteId);
      return sendAttendance(athleteId, next, name);
    }
    setAttSending((m) => without(m, athleteId));
    if (problem) {
      focusGone.current = athleteId;
      setAttProblem((m) => ({ ...m, [athleteId]: { name, text: problem } }));
    }
  };
  const counts = attendanceSummary(sheet);
  const goneProblems = Object.entries(attProblem).filter(([id]) => !roster.some((r) => r.athleteId === id));
  const active = roster.filter((e) => e.status === "active");
  // #124: a selection is kept only while its athlete is still a choice. One that left (removed from the record,
  // deactivated, deleted) stays selected but is shown as unavailable and blocks the form until the coach chooses
  // again: what is shown is always what would be sent, and nothing is redirected to the whole session.
  const noteGone = missingChoice(note.athleteId, roster);
  const subInGone = missingChoice(sub.inId, active);
  const subOutGone = missingChoice(sub.outId, active);
  const goneOption = (id: string) => (
    <option value={id} disabled>
      Unavailable: {chosenLabels[id] ?? "an athlete no longer in this record"} (choose again)
    </option>
  );

  return (
    <main className="flex-1 w-full max-w-5xl mx-auto p-6 flex flex-col gap-5 min-w-0 [overflow-wrap:anywhere]">
      <TeamsHeader
        trail={team && season ? [{ href: `/teams/${team.id}`, label: team.name, tip: `${team.name}: this team's seasons` }, { href: `/seasons/${season.id}`, label: season.name, tip: `${season.name}: roster, practices and games` }] : []}
        title={`${KIND_LABEL[session.kind]} record: ${session.name}`}
        chips={<>{session.opponent && <span>vs {session.opponent}</span>}{session.synthetic && <SyntheticChip />}</>}
      />
      {(season || session.synthetic) && <TeamsNotice />}
      <p className="text-sm flex flex-wrap gap-x-4 gap-y-1" style={{ color: "var(--text-2)" }}>
        <span className="num">{fmtSessionSpan(session.startedAt, session.endedAt)}</span>
        <Link href={`/sessions/${session.id}`} className="underline min-h-11 inline-flex items-center" data-tip="Field: open this session's live or final field, metrics and log">Field and metrics</Link>
        <Link href={`/sessions/${session.id}/replay`} className="underline min-h-11 inline-flex items-center" data-tip="Replay: play this session back from its stored data">Replay</Link>
      </p>

      <Card title="Attendance" id="sheet-attendance">
        {!season ? (
          <p className="text-sm" data-testid="no-season">
            {session.kind === "other"
              ? "This session does not belong to a season, so it has no roster. Start practices and games from a season to record attendance."
              : `This ${KIND_LABEL[session.kind].toLowerCase()} no longer belongs to a season: its team or season was deleted, so it has no roster and attendance cannot be recorded. What was recorded before is kept.`}
          </p>
        ) : (
          <>
            {goneProblems.map(([id, p]) => (
              <ErrorText key={id}>
                <span id={`att-gone-${id}`} tabIndex={-1} data-testid="attendance-gone-error">{p.name}: {p.text} This athlete is no longer on the roster.</span>
              </ErrorText>
            ))}
            <p className="text-sm num" data-testid="attendance-summary">
              {ATTENDANCE.map((a) => `${a.label} ${counts[a.status]}`).join(" · ")} · Not recorded {counts.unrecorded}
            </p>
            <p className="text-xs" style={{ color: "var(--text-2)" }}>
              Recorded by a coach; nothing is assumed. “Device in session” only says a device assigned to the athlete was
              registered in this session, not that the athlete attended.
            </p>
            <div className="relative overflow-x-auto" tabIndex={0} role="region" aria-label="Attendance table">
              <table className="w-full text-sm min-w-[640px]">
                <thead>
                  <tr className="text-left" style={{ color: "var(--text-2)" }}>
                    <th className="p-1">Athlete</th>
                    <th className="p-1 w-32">Device in session</th>
                    <th className="p-1">Attendance</th>
                  </tr>
                </thead>
                <tbody>
                  {roster.map((e) => {
                    const current = sheet.attendance[e.athleteId] ?? null;
                    const sending = e.athleteId in attSending ? attSending[e.athleteId]! : undefined;
                    const problem = attProblem[e.athleteId];
                    return (
                      <tr key={e.athleteId} data-testid="attendance-row" data-athlete={e.athleteId} data-saved={current ?? "none"}>
                        <td className="p-1">
                          {label(e)}
                          {e.onRoster === false ? (
                            <span className="text-xs" style={{ color: "var(--text-2)" }}> (no longer on the roster)</span>
                          ) : e.status === "inactive" && <span className="text-xs" style={{ color: "var(--text-2)" }}> (inactive)</span>}
                          {e.late && <span className="text-xs" style={{ color: "var(--text-2)" }}> (added after the session)</span>}
                        </td>
                        <td className="p-1 num">{sheet.devices[e.athleteId]?.join(", ") ?? "—"}</td>
                        <td className="p-1">
                          {canEdit ? (
                            <fieldset className="flex flex-wrap gap-1">
                              <legend className="sr-only">Attendance for {label(e)}</legend>
                              {[...ATTENDANCE, { status: null, label: "Not recorded", code: "–" } as const].map((a) => {
                                const on = current === a.status;
                                const asked = sending !== undefined && sending === a.status && !on;
                                // #122: the choice being saved is the checked radio, so arrow keys continue from it; the saved one keeps its fill.
                                const checked = sending !== undefined ? sending === a.status : on;
                                return (
                                  <label
                                    key={a.label}
                                    className="min-h-11 min-w-11 inline-flex items-center gap-1 rounded-full border px-3 cursor-pointer"
                                    style={{ borderColor: on || asked ? "var(--accent)" : "var(--border)", borderStyle: asked ? "dashed" : "solid", background: on ? "var(--accent)" : "transparent", color: on ? "var(--on-accent)" : "var(--text)", fontWeight: on ? 700 : 400 }}
                                    data-tip={`${a.label}: ${a.status ? `record ${label(e)} as ${a.label.toLowerCase()}` : `clear ${label(e)}'s attendance record`}`}
                                  >
                                    <input type="radio" className="sr-only" name={`att-${e.athleteId}`} value={a.status ?? "none"} checked={checked} onChange={() => setAttendance(e.athleteId, a.status, label(e))} data-testid="attendance-radio" />
                                    <span aria-hidden="true" className="num">{a.code}</span>
                                    <span className="text-xs">{a.label}</span>
                                  </label>
                                );
                              })}
                              {sending !== undefined && (
                                <span className="text-xs self-center" role="status" data-testid="attendance-sending">
                                  Saving “{sending ? ATTENDANCE.find((x) => x.status === sending)!.label : "Not recorded"}”…
                                </span>
                              )}
                              {problem && (
                                <span className="text-xs self-center basis-full" role="alert" data-testid="attendance-row-error">
                                  ⚠ {problem.text}
                                </span>
                              )}
                            </fieldset>
                          ) : (
                            <span>{current ? ATTENDANCE.find((a) => a.status === current)!.label : "Not recorded"}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {sheet.notInSession.length > 0 && (
              <details data-testid="not-in-session">
                <summary className="text-sm min-h-11 inline-flex items-center cursor-pointer">
                  On the roster now but not part of this session&apos;s record ({sheet.notInSession.length})
                </summary>
                <p className="text-xs" style={{ color: "var(--text-2)" }}>
                  They joined the roster after this session ended, so they are not counted here. Add someone only if they took part.
                </p>
                <ul className="flex flex-col divide-y">
                  {sheet.notInSession.map((e) => (
                    <li key={e.athleteId} className="flex flex-wrap items-center gap-3 py-1" data-testid="not-in-session-row">
                      <span className="flex-1 min-w-0">{labels.get(e.athleteId) ?? e.displayName}</span>
                      <CoachOnly>
                        <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)" }} disabled={pending} onClick={() => act(() => addParticipant(session.id, e.athleteId), `${e.displayName} added to this session's record.`)} data-tip={`Add to this session's record: count ${e.displayName} as part of this session so attendance can be recorded`}>
                          Add to this session&apos;s record
                        </button>
                      </CoachOnly>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </Card>

      {session.kind === "game" && (
        <Card title={`Substitutions (${sheet.substitutions.length})`} id="sheet-subs">
          {sheet.substitutions.length === 0 && <p className="text-sm">None recorded.</p>}
          <ul className="flex flex-col divide-y">
            {sheet.substitutions.map((s) => (
              <li key={s.id} data-testid="sub-item" className="flex flex-wrap items-center gap-3 py-2">
                <span className="num">{substitutionTimeText(s.t, session.startedAt)}</span>
                <span><span aria-hidden="true">▲</span> On: {nameOf(s.inAthleteId)}</span>
                <span><span aria-hidden="true">▼</span> Off: {nameOf(s.outAthleteId)}</span>
                <span className="text-xs" style={{ color: "var(--text-2)" }}>by {s.author}</span>
                <span className="flex-1" />
                <CoachOnly>
                  <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)" }} disabled={pending} onClick={() => act(() => deleteSubstitution(session.id, s.id), "Substitution deleted.")} data-tip="Delete: remove this substitution from the record">Delete</button>
                </CoachOnly>
              </li>
            ))}
          </ul>
          {/* Audit #118: a game whose season was deleted has no roster to choose from, so no form is offered. */}
          {!season ? (
            <p className="text-sm" data-testid="sub-unavailable">No roster: substitutions cannot be recorded for a game without a season. Recorded ones are kept above.</p>
          ) : (
          <CoachOnly note="Recording substitutions needs the coach role.">
            <form
              className="flex flex-wrap items-end gap-3"
              aria-label="Record a substitution"
              onSubmit={(e) => {
                e.preventDefault();
                if (subInGone || subOutGone) return setError("Substitution: an athlete you chose is no longer available. Choose again.");
                // Audit #113: a typed time is placed within the game (the next day for a game past midnight);
                // after the game a time is required, since "now" is not in it.
                if (!sub.time.trim() && session.endedAt) return setError("This game has ended: give the time of the substitution, within the game.");
                const placed = sub.time.trim() ? substitutionInstant(session.startedAt, session.endedAt, submitTime(), sub.time) : undefined;
                if (placed === null) return setError("Time: use hours and minutes, e.g. 19:30.");
                if (placed && !placed.ok) return setError(placed.error);
                const t = placed?.t;
                // #115: the fields are locked while it is sent; the form clears only if it still holds what was sent.
                const sent = { ...sub };
                act(async () => {
                  const r = await addSubstitution(session.id, { inAthleteId: sent.inId || null, outAthleteId: sent.outId || null, ...(t ? { t } : {}) });
                  if (r.ok) setSub((cur) => (cur.inId === sent.inId && cur.outId === sent.outId && cur.time === sent.time ? { inId: "", outId: "", time: "" } : cur));
                  return r;
                }, `Substitution recorded: on ${nameOf(sent.inId || null)}, off ${nameOf(sent.outId || null)}.`);
              }}
            >
              <Field label="On" htmlFor="sub-in" className="w-56 max-w-full">
                <select id="sub-in" disabled={pending} className={inputCls} style={fieldStyle} value={sub.inId} onChange={(e) => { remember(e.target.value); setSub({ ...sub, inId: e.target.value }); }} data-tip="On: the athlete who came onto the field">
                  <option value="">—</option>
                  {subInGone && goneOption(sub.inId)}
                  {active.map((e) => <option key={e.athleteId} value={e.athleteId}>{label(e)}</option>)}
                </select>
              </Field>
              <Field label="Off" htmlFor="sub-out" className="w-56 max-w-full">
                <select id="sub-out" disabled={pending} className={inputCls} style={fieldStyle} value={sub.outId} onChange={(e) => { remember(e.target.value); setSub({ ...sub, outId: e.target.value }); }} data-tip="Off: the athlete who left the field">
                  <option value="">—</option>
                  {subOutGone && goneOption(sub.outId)}
                  {active.map((e) => <option key={e.athleteId} value={e.athleteId}>{label(e)}</option>)}
                </select>
              </Field>
              <Field label={session.endedAt ? "Time" : "Time (optional)"} htmlFor="sub-time" className="w-36" hint={session.endedAt ? "within the game" : "blank = now"}>
                <input id="sub-time" type="time" step={1} required={!!session.endedAt} readOnly={pending} className={inputCls} style={fieldStyle} value={sub.time} onChange={(e) => setSub({ ...sub, time: e.target.value })} />
              </Field>
              {(subInGone || subOutGone) && (
                <p role="alert" className="basis-full text-sm" data-testid="sub-gone">
                  ⚠ {[subInGone && "On", subOutGone && "Off"].filter(Boolean).join(" and ")}: the athlete you chose is no longer active in this record. Choose again (or —) before recording.
                </p>
              )}
              <button type="submit" disabled={pending || subInGone || subOutGone || (!sub.inId && !sub.outId) || sub.inId === sub.outId} className={primaryCls + " mb-5"} style={{ background: "var(--accent)", color: "var(--on-accent)" }} data-tip="Record substitution: store who came on and who went off, at the time given (or now)">
                Record substitution
              </button>
            </form>
          </CoachOnly>
          )}
        </Card>
      )}

      <Card title={`Notes (${sheet.notes.length})`} id="sheet-notes">
        <p className="text-xs rounded-xl px-3 py-2" style={{ color: "var(--warn-fg)", background: "var(--warn-bg)" }}>
          Coaching notes only. Do not record health, injury or medical information: Kinetics is not a medical record.
        </p>
        {sheet.notes.length === 0 && <p className="text-sm">No notes.</p>}
        <ul className="flex flex-col divide-y">
          {sheet.notes.map((n) => (
            <li key={n.id} data-testid="note-item" className="flex flex-wrap items-start gap-3 py-2">
              <span className="font-semibold w-48 max-w-full">{n.athleteId ? nameOf(n.athleteId) : "Whole session"}</span>
              <span className="flex-1 basis-52 min-w-0 whitespace-pre-wrap">{n.body}</span>
              <span className="text-xs" style={{ color: "var(--text-2)" }}>{n.author} · {fmtTime(n.createdAt)}</span>
              <CoachOnly>
                <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)" }} disabled={pending} onClick={() => act(() => deleteNote(session.id, n.id), "Note deleted.")} data-tip="Delete: remove this note">Delete</button>
              </CoachOnly>
            </li>
          ))}
        </ul>
        <CoachOnly note="Adding notes needs the coach role.">
          <form
            className="flex flex-wrap items-end gap-3"
            aria-label="Add a note"
            onSubmit={(e) => {
              e.preventDefault();
              if (noteGone) return setError("Note: the athlete it was about is no longer in this record. Choose who it is about.");
              // #115: the note is locked while it is sent; the text box clears only if it still holds what was sent.
              const sent = { ...note };
              act(async () => {
                const r = await addNote(session.id, sent.athleteId || null, sent.body.trim());
                if (r.ok) setNote((cur) => (cur.body === sent.body ? { athleteId: cur.athleteId, body: "" } : cur));
                return r;
              }, `Note about ${sent.athleteId ? nameOf(sent.athleteId) : "the whole session"} added.`);
            }}
          >
            <Field label="About" htmlFor="note-athlete" className="w-56 max-w-full">
              <select id="note-athlete" disabled={pending} className={inputCls} style={fieldStyle} value={note.athleteId} onChange={(e) => { remember(e.target.value); setNote({ ...note, athleteId: e.target.value }); }} data-tip="About: the whole session, or one athlete on the roster">
                <option value="">Whole session</option>
                {noteGone && goneOption(note.athleteId)}
                {roster.map((e) => <option key={e.athleteId} value={e.athleteId}>{label(e)}</option>)}
              </select>
            </Field>
            <Field label="Note" htmlFor="note-body" className="flex-1 basis-60 min-w-0" hint={`${note.body.length}/500`}>
              <textarea id="note-body" required maxLength={500} rows={2} readOnly={pending} aria-busy={pending} className="min-h-11 rounded-xl border px-3 py-2 w-full" style={fieldStyle} value={note.body} onChange={(e) => setNote({ ...note, body: e.target.value })} />
            </Field>
            {noteGone && (
              <p role="alert" className="basis-full text-sm" data-testid="note-gone">
                ⚠ About: the athlete this note was about is no longer in this session&apos;s record. Your note is kept; choose who it is about (or Whole session) to add it.
              </p>
            )}
            <button type="submit" disabled={pending || noteGone || !note.body.trim()} className={primaryCls + " mb-5"} style={{ background: "var(--accent)", color: "var(--on-accent)" }} data-tip="Add note: store this coaching note with the session">
              Add note
            </button>
          </form>
        </CoachOnly>
      </Card>

      <Card title={`Drills (${sheet.drills.length})`} id="sheet-drills">
        <p className="text-xs" style={{ color: "var(--text-2)" }}>From the drills started and ended on the live session page. A drill ends when the next one starts, when it is ended, or when the session ends: the same windows as the metrics.</p>
        {sheet.drills.length === 0 ? (
          <p className="text-sm">No drills recorded.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {sheet.drills.map((d, i) => (
              <li key={i} data-testid="drill-item" className="flex gap-3">
                <span className="num w-60">{fmtTime(d.start)} – {d.end ? `${fmtTime(d.end)}${d.endedBy === "session_end" ? " (session end)" : ""}` : "running"}</span>
                <span>{d.label}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {error && <ErrorText>{error}</ErrorText>}
      {status && <p role="status" className="text-sm">{status}</p>}
    </main>
  );
}
