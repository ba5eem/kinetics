"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import type { ExistingAthlete, RosterEntry, SeasonDetail, SeasonSession, SeasonSessionsPage } from "@kinetics/telemetry";
import { addToRoster, deleteSeason, fillSynthetic, removeFromRoster, startSeasonSession, updateRoster } from "@/app/teams/actions";
import { CoachOnly, useCanEdit } from "@/components/account/CoachOnly";
import { getJson } from "@/lib/api";
import { fmtDateTime, fmtTime } from "@/lib/format";
import { ATTENDANCE, KIND_LABEL, mergeSessionPages, parsePositions, positionsText, positionsToSend, schoolRefProblem, seasonDates } from "@/lib/teams";
import { Card, ErrorText, Field, fieldStyle, inputCls, primaryCls, secondaryCls } from "../lab/ui";
import { SyntheticChip } from "../SyntheticChip";
import { ConfirmButton } from "./ConfirmButton";
import { TeamsHeader, TeamsNotice } from "./shared";
import { FieldPicker } from "../fields/FieldPicker";

const cell = "min-h-11 rounded-lg border px-2 w-full";

interface Row { displayName: string; jersey: string; positions: string; deviceId: string; status: "active" | "inactive" }
const rowOf = (e: RosterEntry): Row => ({ displayName: e.displayName, jersey: e.jersey ?? "", positions: positionsText(e.positions), deviceId: e.deviceId ?? "", status: e.status });
const blank = { schoolRef: "", displayName: "", jersey: "", positions: "", deviceId: "" };
const sameDraft = (a: typeof blank, b: typeof blank) => (Object.keys(blank) as (keyof typeof blank)[]).every((k) => a[k] === b[k]);
const sameRow = (a: Row, b: Row) => a.displayName === b.displayName && a.jersey === b.jersey && a.positions === b.positions && a.deviceId === b.deviceId && a.status === b.status;

/**
 * A roster edit in progress, with the versions it was based on (audit #109, #111): the entry's version, and the
 * shared athlete record's version and name. A name change renames the athlete on every roster that shares them,
 * so with more than one roster it needs a second, explicit press.
 */
interface Editing { athleteId: string; row: Row; version: number; athleteVersion: number; name: string; rosters: number; confirmRename: boolean; positions: string[] }
const editingOf = (e: RosterEntry): Editing => ({
  athleteId: e.athleteId, row: rowOf(e), positions: e.positions, version: e.version, athleteVersion: e.athleteVersion, name: e.displayName, rosters: e.rosters, confirmRename: false,
});

/** P07-M02: a season's roster, device assignments, practices and games. */
export function SeasonView({ id }: { id: string }) {
  const router = useRouter();
  const canEdit = useCanEdit();
  const [detail, setDetail] = useState<SeasonDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  // Audit #111: the school ID typed is already known under another name; the coach chooses which name stands.
  const [known, setKnown] = useState<ExistingAthlete | null>(null);
  const [add, setAdd] = useState(blank);
  const [fill, setFill] = useState("11");
  const [start, setStart] = useState({ kind: "practice" as "practice" | "game", name: "", opponent: "", fieldId: "" });
  const [fieldRefresh, setFieldRefresh] = useState(0);
  const [pending, run] = useTransition();
  // Audit #119: the practices and games shown (the newest page, then older pages on request) and the next cursor.
  const [older, setOlder] = useState<{ sessions: SeasonSession[]; next: string | null } | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);

  const load = useCallback(
    (signal?: AbortSignal) =>
      getJson<SeasonDetail>(`/v1/seasons/${encodeURIComponent(id)}`, signal).then((d) => {
        setDetail(d);
        // Older pages already loaded stay; the fresh newest page goes first (no repeats, no gaps).
        setOlder((o) => (o ? { ...o, sessions: mergeSessionPages(d.sessions, o.sessions) } : o));
      }, (e: Error) => {
        if (!signal?.aborted) setError(e.message.startsWith("404") ? "This season does not exist, or belongs to another organization." : `Cannot load the season (${e.message}).`);
      }),
    [id],
  );
  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal);
    return () => ac.abort();
  }, [load]);

  if (!detail) return <main className="p-6">{error ? <ErrorText>{error}</ErrorText> : <p>Loading season…</p>}</main>;
  const { team, season, roster } = detail;
  const sessions = older ? older.sessions : detail.sessions;
  const sessionsNext = older ? older.next : detail.sessionsNext;
  const showMore = async () => {
    if (!sessionsNext) return;
    setMoreBusy(true);
    try {
      const r = await getJson<SeasonSessionsPage>(`/v1/seasons/${encodeURIComponent(id)}/sessions?after=${encodeURIComponent(sessionsNext)}`);
      setOlder({ sessions: mergeSessionPages(sessions, r.sessions), next: r.next });
    } catch (e) {
      setError(`Cannot load older practices and games (${(e as Error).message}).`);
    } finally {
      setMoreBusy(false);
    }
  };
  /** Applies a conflict's stored entry to the draft: newer versions, the coach's typed values kept. */
  const rebase = (current: unknown) => {
    const c = current as Partial<RosterEntry> | undefined;
    if (!c || typeof c.version !== "number") return;
    setEditing((ed) => (ed && (c.athleteId === undefined || ed.athleteId === c.athleteId) ? { ...ed, version: c.version!, athleteVersion: c.athleteVersion ?? ed.athleteVersion, name: c.displayName ?? ed.name, rosters: c.rosters ?? ed.rosters, confirmRename: false } : ed));
  };
  const act = (fn: () => Promise<{ ok: true } | { ok: false; error: string; code?: string }>, done?: string) =>
    run(async () => {
      setError(null);
      setStatus(null);
      const r = await fn();
      if (!r.ok) {
        // A conflict (audit #109, #111): show what is stored now; drafts in progress stay.
        if (r.code && /_changed$|_needs_confirmation$|_name_differs$/.test(r.code)) await load();
        return setError(r.error);
      }
      await load();
      if (done) setStatus(done);
    });
  const devices = roster.filter((e) => e.deviceId && e.status === "active").length;

  return (
    <main className="flex-1 w-full max-w-6xl mx-auto p-6 flex flex-col gap-5 min-w-0 [overflow-wrap:anywhere]">
      <TeamsHeader
        trail={[{ href: `/teams/${team.id}`, label: team.name, tip: `${team.name}: this team's seasons and settings` }]}
        title={`${season.name}`}
        chips={<><span className="num text-sm" style={{ color: "var(--text-2)" }}>{seasonDates(season)}</span>{team.synthetic && <SyntheticChip />}</>}
      />
      <TeamsNotice />

      <Card title={`Roster (${roster.length})`} id="season-roster">
        <p className="text-xs" style={{ color: "var(--text-2)" }}>
          A device assigned here is bound to its athlete in this season’s practices and games: the athlete’s name, jersey and
          first position replace what the device sends. {devices} of {roster.length} athletes have an active device assignment.
        </p>
        {roster.length === 0 ? (
          <p className="text-sm">No athletes on this roster yet.</p>
        ) : (
          <div className="relative overflow-x-auto" tabIndex={0} role="region" aria-label="Roster table">
            <table className="w-full text-sm min-w-[820px]">
              <thead>
                <tr className="text-left" style={{ color: "var(--text-2)" }}>
                  <th className="p-1 w-16">No.</th>
                  <th className="p-1">Name</th>
                  <th className="p-1 w-32">School ID</th>
                  <th className="p-1 w-32">Positions</th>
                  <th className="p-1 w-36">Device</th>
                  <th className="p-1 w-28">Status</th>
                  {canEdit && <th className="p-1 w-56"><span className="sr-only">Actions</span></th>}
                </tr>
              </thead>
              <tbody>
                {roster.map((e) =>
                  editing?.athleteId === e.athleteId ? (
                    <tr key={e.athleteId} data-testid="roster-row" className="align-top">
                      <td className="p-1"><input readOnly={pending} aria-label="Jersey number" inputMode="numeric" maxLength={3} className={cell + " num"} style={fieldStyle} value={editing.row.jersey} onChange={(x) => setEditing({ ...editing, row: { ...editing.row, jersey: x.target.value } })} /></td>
                      <td className="p-1">
                        <input readOnly={pending} aria-label="Name" maxLength={60} className={cell} style={fieldStyle} value={editing.row.displayName} onChange={(x) => setEditing({ ...editing, confirmRename: false, row: { ...editing.row, displayName: x.target.value } })} />
                        {editing.rosters > 1 && editing.row.displayName.trim() !== editing.name && (
                          <p className="text-xs pt-1" style={{ color: "var(--text-2)" }}>
                            Shared with {editing.rosters - 1} other {editing.rosters === 2 ? "roster" : "rosters"}: saving renames “{editing.name}” there too.
                          </p>
                        )}
                      </td>
                      <td className="p-1 num">{e.schoolRef}</td>
                      <td className="p-1"><input readOnly={pending} aria-label="Positions" className={cell} style={fieldStyle} value={editing.row.positions} onChange={(x) => setEditing({ ...editing, row: { ...editing.row, positions: x.target.value } })} /></td>
                      <td className="p-1"><input readOnly={pending} aria-label="Device ID" maxLength={64} className={cell + " num"} style={fieldStyle} value={editing.row.deviceId} onChange={(x) => setEditing({ ...editing, row: { ...editing.row, deviceId: x.target.value } })} /></td>
                      <td className="p-1">
                        <select aria-label="Status" disabled={pending} className={cell} style={fieldStyle} value={editing.row.status} onChange={(x) => setEditing({ ...editing, row: { ...editing.row, status: x.target.value as Row["status"] } })} data-tip="Status: an inactive athlete stays on the roster, but their device is not bound to them">
                          <option value="active">Active</option>
                          <option value="inactive">Inactive</option>
                        </select>
                      </td>
                      <td className="p-1 flex flex-wrap gap-1">
                        <button
                          type="button"
                          className={secondaryCls}
                          style={{ borderColor: "var(--border)" }}
                          disabled={pending}
                          aria-live="polite"
                          data-tip={editing.confirmRename ? `Rename everywhere: press again to rename this athlete on all ${editing.rosters} rosters` : "Save: store this athlete's name, number, positions, device and status"}
                          onClick={() => {
                            const r = editing.row;
                            const renamed = r.displayName.trim() !== editing.name;
                            if (renamed && editing.rosters > 1 && !editing.confirmRename) return setEditing({ ...editing, confirmRename: true });
                            // #115: the editor is locked while it saves, and the answer closes only this athlete's editor
                            // still holding what was sent (never another row's editor opened meanwhile).
                            const sent = editing;
                            act(async () => {
                              const out = await updateRoster(season.id, e.athleteId, {
                                version: sent.version,
                                ...(renamed ? { displayName: r.displayName.trim(), athleteVersion: sent.athleteVersion } : {}),
                                jersey: r.jersey.trim() || null, positions: positionsToSend(r.positions, sent.positions), deviceId: r.deviceId.trim() || null, status: r.status,
                              });
                              if (out.ok) setEditing((cur) => (cur && cur.athleteId === sent.athleteId && sameRow(cur.row, sent.row) ? null : cur));
                              // Changed by someone else meanwhile: the draft stays, now based on what is stored (shown in the error and the reloaded roster).
                              else if (out.current) rebase(out.current);
                              return out;
                            }, `Saved ${r.jersey.trim() ? `#${r.jersey.trim()} ` : ""}${r.displayName.trim()}.`);
                          }}
                        >
                          {editing.confirmRename ? "Rename everywhere" : "Save"}
                        </button>
                        <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)" }} disabled={pending} onClick={() => setEditing(null)} data-tip="Cancel: leave this athlete unchanged">Cancel</button>
                      </td>
                    </tr>
                  ) : (
                    <tr key={e.athleteId} data-testid="roster-row" style={e.status === "inactive" ? { color: "var(--text-2)" } : undefined}>
                      <td className="p-1 num font-semibold">{e.jersey ?? "—"}</td>
                      <td className="p-1">{e.displayName}</td>
                      <td className="p-1 num">{e.schoolRef}</td>
                      <td className="p-1">{positionsText(e.positions) || "—"}</td>
                      <td className="p-1 num">{e.deviceId ?? "none"}</td>
                      <td className="p-1">{e.status === "active" ? "Active" : "Inactive"}</td>
                      {canEdit && (
                        <td className="p-1 flex flex-wrap gap-1">
                          <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)" }} disabled={pending} onClick={() => setEditing(editingOf(e))} data-tip={`Edit: change ${e.displayName}'s name, number, positions, device or status`}>Edit</button>
                          <ConfirmButton
                            label="Remove"
                            confirmLabel="Press again"
                            tip={`Remove: take ${e.displayName} off this season's roster; their other seasons and session records stay`}
                            disabled={pending}
                            armedFor={e.version}
                            onConfirm={() => act(() => removeFromRoster(season.id, e.athleteId, e.version), "Removed from the roster.")}
                          />
                        </td>
                      )}
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        )}
        <CoachOnly note="Changing the roster needs the coach role.">
          <form
            className="flex flex-wrap items-end gap-2 pt-2"
            aria-label="Add an athlete"
            onSubmit={(ev) => {
              ev.preventDefault();
              const problem = schoolRefProblem(add.schoolRef);
              if (problem) return setError(problem);
              // #115: the fields are locked while it is sent; the form clears only if it still holds what was sent.
              const sent = { ...add };
              act(async () => {
                setKnown(null);
                const r = await addToRoster(season.id, {
                  schoolRef: sent.schoolRef.trim(), displayName: sent.displayName.trim(), jersey: sent.jersey.trim() || null, positions: parsePositions(sent.positions), deviceId: sent.deviceId.trim() || null,
                });
                if (r.ok) setAdd((cur) => (sameDraft(cur, sent) ? blank : cur));
                else if (r.code === "athlete_name_differs" && r.current) setKnown(r.current as ExistingAthlete);
                return r;
              }, `Added ${sent.displayName.trim()} to the roster.`);
            }}
          >
            <Field label="School ID" htmlFor="add-ref" className="w-36" hint="the school's own ID">
              <input id="add-ref" readOnly={pending} required maxLength={32} className={inputCls} style={fieldStyle} value={add.schoolRef} onChange={(e) => setAdd({ ...add, schoolRef: e.target.value })} />
            </Field>
            <Field label="Name" htmlFor="add-name" className="flex-1 basis-40 min-w-0" hint="as the coach knows them">
              <input id="add-name" readOnly={pending} required maxLength={60} className={inputCls} style={fieldStyle} value={add.displayName} onChange={(e) => setAdd({ ...add, displayName: e.target.value })} />
            </Field>
            <Field label="No." htmlFor="add-jersey" className="w-20" hint="optional">
              <input id="add-jersey" readOnly={pending} inputMode="numeric" maxLength={3} className={inputCls + " num"} style={fieldStyle} value={add.jersey} onChange={(e) => setAdd({ ...add, jersey: e.target.value })} />
            </Field>
            <Field label="Positions" htmlFor="add-pos" className="w-32" hint="e.g. WR, KR (WR/KR is one code)">
              <input id="add-pos" readOnly={pending} className={inputCls} style={fieldStyle} value={add.positions} onChange={(e) => setAdd({ ...add, positions: e.target.value })} />
            </Field>
            <Field label="Device" htmlFor="add-device" className="w-36" hint="optional">
              <input id="add-device" readOnly={pending} maxLength={64} className={inputCls + " num"} style={fieldStyle} value={add.deviceId} onChange={(e) => setAdd({ ...add, deviceId: e.target.value })} placeholder="phantom-12" />
            </Field>
            <button type="submit" disabled={pending || !add.schoolRef.trim() || !add.displayName.trim()} className={primaryCls + " mb-5"} style={{ background: "var(--accent)", color: "var(--on-accent)" }} data-tip="Add athlete: put this athlete on the roster; a school ID the organization already knows adds that same athlete">
              Add athlete
            </button>
          </form>
          {known && known.schoolRef === add.schoolRef.trim() && (
            <div role="group" aria-label="Name for a known school ID" className="flex flex-wrap items-center gap-2 text-sm">
              <span>
                School ID <b className="num">{known.schoolRef}</b> is already “{known.displayName}” ({known.rosters} {known.rosters === 1 ? "roster" : "rosters"}). Add them as:
              </span>
              <button
                type="button" className={secondaryCls} style={{ borderColor: "var(--border)" }} disabled={pending}
                data-tip={`Keep “${known.displayName}”: add the known athlete under the name they already have`}
                onClick={() => act(async () => {
                  const r = await addToRoster(season.id, {
                    schoolRef: known.schoolRef, displayName: known.displayName, jersey: add.jersey.trim() || null, positions: parsePositions(add.positions), deviceId: add.deviceId.trim() || null, existing: "keep",
                  });
                  if (r.ok) { setAdd((cur) => (cur.schoolRef.trim() === known.schoolRef ? blank : cur)); setKnown(null); }
                  else if (r.code === "athlete_changed" && r.current) setKnown(r.current as ExistingAthlete);
                  return r;
                }, "Added to the roster.")}
              >
                Keep “{known.displayName}”
              </button>
              <button
                type="button" className={secondaryCls} style={{ borderColor: "var(--border)" }} disabled={pending || !add.displayName.trim()}
                data-tip={`Rename everywhere: add them and rename “${known.displayName}” to “${add.displayName.trim()}” on every roster`}
                onClick={() => act(async () => {
                  const r = await addToRoster(season.id, {
                    schoolRef: known.schoolRef, displayName: add.displayName.trim(), jersey: add.jersey.trim() || null, positions: parsePositions(add.positions), deviceId: add.deviceId.trim() || null,
                    existing: "rename", athleteVersion: known.athleteVersion,
                  });
                  if (r.ok) { setAdd((cur) => (cur.schoolRef.trim() === known.schoolRef ? blank : cur)); setKnown(null); }
                  else if (r.code === "athlete_changed" && r.current) setKnown(r.current as ExistingAthlete);
                  return r;
                }, "Added to the roster and renamed.")}
              >
                Rename to “{add.displayName.trim()}” everywhere
              </button>
            </div>
          )}
          <div className="flex flex-wrap items-end gap-2">
            {(() => {
              const trimmed = fill.trim();
              const whole = /^\d+$/.test(trimmed) ? Number(trimmed) : null;
              const validFill = whole !== null && whole >= 1 && whole <= 60;
              const fillProblem = trimmed === "" ? "Enter a whole number between 1 and 60." : !validFill ? "Enter a whole number between 1 and 60 (no decimals)." : null;
              return (
                <>
                  <Field label="Synthetic athletes" htmlFor="fill-count" className="w-40">
                    <input
                      id="fill-count"
                      type="number"
                      min={1}
                      max={60}
                      step={1}
                      aria-invalid={!!fillProblem}
                      aria-describedby={fillProblem ? "fill-count-err" : undefined}
                      className={inputCls + " num"}
                      style={fieldStyle}
                      value={fill}
                      onChange={(e) => setFill(e.target.value)}
                    />
                  </Field>
                  <button
                    type="button"
                    className={secondaryCls}
                    style={{ borderColor: "var(--border)" }}
                    disabled={pending || !validFill}
                    data-tip="Fill with synthetic athletes: add this many synthetic athletes, each assigned the next free phantom device (phantom-01…) so the phantom simulator plays them"
                    onClick={() => {
                      if (fillProblem || whole === null) return setError(fillProblem ?? "Enter a whole number between 1 and 60.");
                      act(() => fillSynthetic(season.id, whole), "Synthetic athletes added.");
                    }}
                  >
                    Fill with synthetic athletes
                  </button>
                  {fillProblem && (
                    <p id="fill-count-err" role="alert" className="text-xs w-full" style={{ color: "var(--down)" }}>
                      {fillProblem}
                    </p>
                  )}
                </>
              );
            })()}
          </div>
        </CoachOnly>
      </Card>

      <Card title={`Practices and games (${detail.sessionsTotal})`} id="season-sessions">
        {sessions.length === 0 && <p className="text-sm">None yet.</p>}
        {sessions.length > 0 && sessions.length < detail.sessionsTotal && (
          <p className="text-sm" data-testid="season-sessions-range" style={{ color: "var(--text-2)" }}>Showing the newest {sessions.length} of {detail.sessionsTotal}.</p>
        )}
        <ul className="flex flex-col divide-y">
          {sessions.map((s) => (
            <li key={s.id} data-testid="season-session" className="flex flex-wrap items-center gap-3 py-2">
              <span className="text-[11px] font-bold tracking-wider rounded-full border px-2.5 py-1" style={{ borderColor: "var(--border)" }}>{KIND_LABEL[s.kind].toUpperCase()}</span>
              <b>{s.name}</b>
              {s.opponent && <span>vs {s.opponent}</span>}
              <span className="num text-sm" style={{ color: s.endedAt ? "var(--text-2)" : "var(--up)" }}>{s.endedAt ? `Ended ${fmtDateTime(s.endedAt)}` : `● In progress since ${fmtDateTime(s.startedAt)}`}</span>
              <span className="flex-1" />
              <span className="num text-sm" aria-label={`Attendance recorded: ${ATTENDANCE.map((a) => `${s.attendance[a.status]} ${a.label.toLowerCase()}`).join(", ")}`}>
                {ATTENDANCE.map((a) => `${a.code} ${s.attendance[a.status]}`).join(" · ")}
              </span>
              <Link href={`/sessions/${s.id}/sheet`} className={secondaryCls} style={{ borderColor: "var(--border)", color: "var(--text)" }} data-tip={`Session record: attendance, notes${s.kind === "game" ? ", substitutions" : ""} and drills for ${s.name}`}>Record</Link>
              <Link href={`/sessions/${s.id}`} className={secondaryCls} style={{ borderColor: "var(--border)", color: "var(--text)" }} data-tip={s.endedAt ? `Open: ${s.name}'s final field, metrics and log` : `Live: watch ${s.name} live on the field`}>{s.endedAt ? "Open" : "Live"}</Link>
            </li>
          ))}
        </ul>
        {sessionsNext && (
          <button type="button" className={secondaryCls + " self-start"} style={{ borderColor: "var(--border)" }} onClick={() => void showMore()} disabled={moreBusy} data-testid="season-sessions-more" data-tip="Show older: load the next, older practices and games">
            {moreBusy ? "Loading…" : "Show older practices and games"}
          </button>
        )}
        <CoachOnly note="Starting a practice or game needs the coach role.">
          <form
            className="flex flex-wrap items-end gap-3 pt-2"
            aria-label="Start a practice or game"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                setError(null);
                const name = start.name.trim() || (start.kind === "game" ? "Game" : "Practice");
                const r = await startSeasonSession(season.id, start.kind, name, start.opponent, start.fieldId);
                if (!r.ok) {
                  // #141: the draft stays; the field list is re-read so a field deleted meanwhile is flagged, not replaced.
                  setFieldRefresh((k) => k + 1);
                  return setError(r.error);
                }
                router.push(`/sessions/${r.data.id}`);
              });
            }}
          >
            <fieldset className="flex gap-1">
              <legend className="text-sm font-semibold mb-1">Kind</legend>
              {(["practice", "game"] as const).map((k) => (
                <label key={k} className="min-h-11 inline-flex items-center gap-2 rounded-full border px-4 cursor-pointer" style={{ borderColor: start.kind === k ? "var(--accent)" : "var(--border)", fontWeight: start.kind === k ? 700 : 400 }} data-tip={k === "game" ? "Game: a game against an opponent; substitutions can be recorded" : "Practice: a training session; attendance, notes and drills can be recorded"}>
                  <input type="radio" name="kind" value={k} checked={start.kind === k} onChange={() => setStart({ ...start, kind: k })} />
                  {KIND_LABEL[k]}
                </label>
              ))}
            </fieldset>
            <Field label="Name (optional)" htmlFor="start-name" className="flex-1 basis-40 min-w-0">
              <input id="start-name" maxLength={120} className={inputCls} style={fieldStyle} value={start.name} onChange={(e) => setStart({ ...start, name: e.target.value })} placeholder={start.kind === "game" ? "Week 1" : "Tuesday practice"} />
            </Field>
            {start.kind === "game" && (
              <Field label="Opponent (optional)" htmlFor="start-opponent" className="w-56 max-w-full">
                <input id="start-opponent" maxLength={80} className={inputCls} style={fieldStyle} value={start.opponent} onChange={(e) => setStart({ ...start, opponent: e.target.value })} />
              </Field>
            )}
            <div className="w-64 max-w-full">
              <FieldPicker id="start-field" value={start.fieldId} onChange={(fieldId) => setStart({ ...start, fieldId })} refreshKey={fieldRefresh} />
            </div>
            <button type="submit" disabled={pending} className={primaryCls} style={{ background: "var(--accent)", color: "var(--on-accent)" }} data-tip={`Start ${start.kind}: create a synthetic ${start.kind} of this season on the chosen field and open its live view`}>
              Start {start.kind}
            </button>
          </form>
          <p className="text-xs" style={{ color: "var(--text-2)" }}>
            Synthetic only: the session uses the chosen field (the built-in demo field is fictional). Connect the phantom squad with the command on the session
            page; devices phantom-01… are bound to the athletes assigned to them above.
          </p>
        </CoachOnly>
      </Card>

      <CoachOnly>
        <div className="flex flex-wrap gap-2">
          <span className="flex-1" />
          <ConfirmButton
            label="Delete season"
            confirmLabel="Press again to delete"
            tip="Delete season: delete this season's roster and the attendance recorded in its sessions; the sessions, their recordings, notes and substitutions stay"
            disabled={pending}
            armedFor={season.revision}
            onConfirm={() => run(async () => {
              const r = await deleteSeason(season.id, season.revision);
              if (!r.ok) {
                // Changed since it was shown (audit #112): show the season as it is now.
                if (r.code === "season_changed") await load();
                return setError(r.error);
              }
              router.push(`/teams/${team.id}`);
            })}
          />
        </div>
      </CoachOnly>
      {error && <ErrorText>{error}</ErrorText>}
      {status && <p role="status" className="text-sm">{status}</p>}
    </main>
  );
}
