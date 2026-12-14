"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import type { TeamDetail } from "@kinetics/telemetry";
import { createSeason, deleteTeam, updateTeam } from "@/app/teams/actions";
import { CoachOnly } from "@/components/account/CoachOnly";
import { getJson } from "@/lib/api";
import { seasonDates, todayIso } from "@/lib/teams";
import { Card, ErrorText, Field, fieldStyle, inputCls, primaryCls, secondaryCls } from "../lab/ui";
import { SyntheticChip } from "../SyntheticChip";
import { ConfirmButton } from "./ConfirmButton";
import { TeamsHeader, TeamsNotice } from "./shared";

/** P07-M02: one team and its seasons. */
export function TeamView({ id }: { id: string }) {
  const router = useRouter();
  const [detail, setDetail] = useState<TeamDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [level, setLevel] = useState("");
  const [season, setSeason] = useState({ name: "", startsOn: todayIso(), endsOn: "" });
  const [pending, start] = useTransition();

  const load = useCallback(
    (signal?: AbortSignal, keepDraft = false) =>
      getJson<TeamDetail>(`/v1/teams/${encodeURIComponent(id)}`, signal).then(
        (d) => {
          setDetail(d);
          if (keepDraft) return;
          setName(d.team.name);
          setLevel(d.team.level ?? "");
        },
        (e: Error) => { if (!signal?.aborted) setError(e.message.startsWith("404") ? "This team does not exist, or belongs to another organization." : `Cannot load the team (${e.message}).`); },
      ),
    [id],
  );
  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal);
    return () => ac.abort();
  }, [load]);

  if (!detail) return <main className="p-6">{error ? <ErrorText>{error}</ErrorText> : <p>Loading team…</p>}</main>;
  const { team, seasons } = detail;

  return (
    <main className="flex-1 w-full max-w-4xl mx-auto p-6 flex flex-col gap-5 min-w-0 [overflow-wrap:anywhere]">
      <TeamsHeader trail={[]} title={team.name} chips={<>{team.level && <span style={{ color: "var(--text-2)" }}>{team.level}</span>}{team.synthetic && <SyntheticChip />}</>} />
      <TeamsNotice />
      <Card title="Seasons" id="team-seasons">
        {seasons.length === 0 && <p className="text-sm">No seasons yet. Add one to build its roster and record practices and games.</p>}
        <ul className="flex flex-col divide-y">
          {seasons.map((s) => (
            <li key={s.id} data-testid="season-item" className="flex flex-wrap items-center gap-3 py-2">
              <Link href={`/seasons/${s.id}`} className="min-h-11 inline-flex items-center font-semibold underline" data-tip={`${s.name}: open this season's roster, device assignments, practices and games`}>{s.name}</Link>
              <span className="num text-sm" style={{ color: "var(--text-2)" }}>{seasonDates(s)}</span>
              <span className="flex-1" />
              <span className="num text-sm">{s.rosterCount} on roster · {s.sessionCount} {s.sessionCount === 1 ? "session" : "sessions"}</span>
            </li>
          ))}
        </ul>
        <CoachOnly note="Adding a season needs the coach role.">
          <form
            className="flex flex-wrap items-end gap-3 pt-2"
            aria-label="Add a season"
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              start(async () => {
                const r = await createSeason(team.id, { name: season.name.trim(), startsOn: season.startsOn, endsOn: season.endsOn || null });
                if (!r.ok) return setError(r.error);
                router.push(`/seasons/${r.data.id}`);
              });
            }}
          >
            <Field label="Season name" htmlFor="season-name" className="flex-1 basis-44 min-w-0">
              <input id="season-name" required maxLength={40} className={inputCls} style={fieldStyle} value={season.name} placeholder="e.g. Fall 2026" onChange={(e) => setSeason({ ...season, name: e.target.value })} />
            </Field>
            <Field label="Starts" htmlFor="season-start" className="w-44">
              <input id="season-start" type="date" required className={inputCls} style={fieldStyle} value={season.startsOn} onChange={(e) => setSeason({ ...season, startsOn: e.target.value })} />
            </Field>
            <Field label="Ends (optional)" htmlFor="season-end" className="w-44">
              <input id="season-end" type="date" min={season.startsOn} className={inputCls} style={fieldStyle} value={season.endsOn} onChange={(e) => setSeason({ ...season, endsOn: e.target.value })} />
            </Field>
            <button type="submit" disabled={pending || !season.name.trim()} className={primaryCls} style={{ background: "var(--accent)", color: "var(--on-accent)" }} data-tip="Add season: create the season and open it to build its roster">
              Add season
            </button>
          </form>
        </CoachOnly>
      </Card>
      <CoachOnly>
        <Card title="Team settings" id="team-settings">
          <form
            className="flex flex-wrap items-end gap-3"
            aria-label="Team settings"
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              setSaved(null);
              start(async () => {
                const r = await updateTeam(team.id, name.trim(), level);
                if (!r.ok) return setError(r.error);
                setDetail({ ...detail, team: r.data });
                setSaved("Saved.");
              });
            }}
          >
            <Field label="Team name" htmlFor="team-rename" className="flex-1 basis-48 min-w-0">
              <input id="team-rename" required maxLength={80} className={inputCls} style={fieldStyle} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Level (optional)" htmlFor="team-relevel" className="w-48">
              <input id="team-relevel" maxLength={30} className={inputCls} style={fieldStyle} value={level} onChange={(e) => setLevel(e.target.value)} />
            </Field>
            <button type="submit" disabled={pending} className={secondaryCls} style={{ borderColor: "var(--border)" }} data-tip="Save: store the team's name and level">Save</button>
            <ConfirmButton
              label="Delete team"
              confirmLabel="Press again to delete"
              tip="Delete team: delete this team with its seasons, rosters and the attendance recorded in their sessions; the sessions, their recordings, notes and substitutions stay"
              disabled={pending}
              armedFor={team.revision}
              onConfirm={() =>
                start(async () => {
                  const r = await deleteTeam(team.id, team.revision);
                  if (!r.ok) {
                    // Changed since it was shown (audit #112): show the team as it is now; the coach's unsaved edits stay.
                    if (r.code === "team_changed") await load(undefined, true);
                    return setError(r.error);
                  }
                  router.push("/teams");
                })
              }
            />
          </form>
          {saved && <p role="status" className="text-sm">{saved}</p>}
        </Card>
      </CoachOnly>
      {error && <ErrorText>{error}</ErrorText>}
    </main>
  );
}
