"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import type { Team } from "@kinetics/telemetry";
import { createTeam } from "@/app/teams/actions";
import { CoachOnly } from "@/components/account/CoachOnly";
import { getJson } from "@/lib/api";
import { Card, ErrorText, Field, fieldStyle, inputCls, primaryCls } from "../lab/ui";
import { SyntheticChip } from "../SyntheticChip";
import { TeamsNotice, TeamsHeader } from "./shared";

/** P07-M02: the organization's teams. */
export function TeamsHome() {
  const router = useRouter();
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [level, setLevel] = useState("");
  const [pending, start] = useTransition();

  useEffect(() => {
    const ac = new AbortController();
    getJson<{ teams: Team[] }>("/v1/teams", ac.signal).then(
      (r) => setTeams(r.teams),
      (e: Error) => { if (!ac.signal.aborted) setError(`Cannot load teams (${e.message}).`); },
    );
    return () => ac.abort();
  }, []);

  return (
    <main className="flex-1 w-full max-w-4xl mx-auto p-6 flex flex-col gap-5 min-w-0 [overflow-wrap:anywhere]">
      <TeamsHeader trail={[]} title="Teams" />
      <TeamsNotice />
      <Card title="Your teams" id="teams-list">
        {!teams && !error && <p>Loading teams…</p>}
        {teams?.length === 0 && <p className="text-sm">No teams yet.</p>}
        {teams && teams.length > 0 && (
          <ul className="flex flex-col divide-y" style={{ borderColor: "var(--border)" }}>
            {teams.map((t) => (
              <li key={t.id} data-testid="team-item" className="flex flex-wrap items-center gap-3 py-2">
                <Link href={`/teams/${t.id}`} className="min-h-11 inline-flex items-center font-semibold underline" data-tip={`${t.name}: open this team's seasons, rosters, practices and games`}>
                  {t.name}
                </Link>
                {t.level && <span className="text-sm" style={{ color: "var(--text-2)" }}>{t.level}</span>}
                {t.synthetic && <SyntheticChip />}
                <span className="flex-1" />
                <span className="num text-sm" style={{ color: "var(--text-2)" }}>{t.seasonCount} {t.seasonCount === 1 ? "season" : "seasons"}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <CoachOnly note="Adding a team needs the coach role.">
        <Card title="Add a team" id="team-new">
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              start(async () => {
                const r = await createTeam(name.trim(), level);
                if (!r.ok) return setError(r.error);
                router.push(`/teams/${r.data.id}`);
              });
            }}
          >
            <Field label="Team name" htmlFor="team-name" className="flex-1 basis-56 min-w-0">
              <input id="team-name" required maxLength={80} className={inputCls} style={fieldStyle} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Varsity Football (synthetic)" />
            </Field>
            <Field label="Level (optional)" htmlFor="team-level" className="w-48">
              <input id="team-level" maxLength={30} className={inputCls} style={fieldStyle} value={level} onChange={(e) => setLevel(e.target.value)} placeholder="Varsity, JV, U14…" />
            </Field>
            <button type="submit" disabled={pending || !name.trim()} className={primaryCls} style={{ background: "var(--accent)", color: "var(--on-accent)" }} data-tip="Add team: create a synthetic team and open it to add a season and its roster">
              {pending ? "Adding…" : "Add team"}
            </button>
          </form>
        </Card>
      </CoachOnly>
      {error && <ErrorText>{error}</ErrorText>}
    </main>
  );
}
