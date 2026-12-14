"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import type { LabCatalog, LabRun, LabTeam } from "@kinetics/telemetry";
import { createTeam } from "@/app/lab/actions";
import { CoachOnly } from "@/components/account/CoachOnly";
import { API_URL, getJson } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import { STATUS_TEXT, fmtSimTime, newSeed } from "@/lib/lab";
import { SyntheticChip } from "../SyntheticChip";
import { NewRunForm } from "./NewRunForm";
import { Card, ErrorText, Field, Notice, fieldStyle, inputCls, secondaryCls } from "./ui";

export function LabHome() {
  const [data, setData] = useState<{ catalog: LabCatalog; teams: LabTeam[]; runs: LabRun[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    Promise.all([
      getJson<LabCatalog>("/v1/lab/catalog", ac.signal),
      getJson<{ teams: LabTeam[] }>("/v1/lab/teams", ac.signal),
      getJson<{ runs: LabRun[] }>("/v1/lab/runs", ac.signal),
    ])
      .then(([catalog, t, r]) => setData({ catalog, teams: t.teams, runs: r.runs }))
      .catch((e: Error) => {
        if (!ac.signal.aborted) setError(`Cannot reach the API at ${API_URL} (${e.message}).`);
      });
    return () => ac.abort();
  }, []);

  return (
    <main className="flex-1 w-full max-w-4xl mx-auto p-6 flex flex-col gap-5">
      <header className="flex flex-wrap items-center gap-3">
        <Link href="/" className="min-h-11 inline-flex items-center font-bold text-lg no-underline" style={{ color: "var(--text)" }} data-tip="Kinetics: go to the start page (sessions and teams)">Kinetics</Link>
        <h1 className="text-2xl font-bold tracking-tight">Simulation Lab</h1>
        <SyntheticChip />
      </header>
      <Notice />
      {error && <ErrorText>{error}</ErrorText>}
      {!data && !error && <p>Loading the lab…</p>}
      {data && (
        <>
          <CoachOnly note="Starting a simulation needs the coach role.">
            <NewRunForm catalog={data.catalog} teams={data.teams} />
          </CoachOnly>
          <Runs runs={data.runs} />
          <Teams teams={data.teams} />
        </>
      )}
    </main>
  );
}

function Runs({ runs }: { runs: LabRun[] }) {
  return (
    <Card title="Simulations" id="lab-runs">
      {runs.length === 0 ? (
        <p className="text-sm">No simulations yet.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {runs.map((r) => (
            <li key={r.id} data-testid="lab-run-item" className="flex flex-wrap items-center gap-3 rounded-xl border p-3" style={{ borderColor: "var(--border)" }}>
              <b>{r.name}</b>
              <span className="text-sm">{STATUS_TEXT[r.status]}</span>
              <span className="text-sm num" style={{ color: "var(--text-2)" }}>
                {r.spec.scenario} · seed {r.spec.seed} · {fmtSimTime(r.durationS)} · {fmtTime(r.createdAt)}
              </span>
              {r.reproducedFrom && <span className="text-xs" style={{ color: "var(--text-2)" }}>reproduction</span>}
              <span className="flex-1" />
              <Link href={`/lab/runs/${r.id}`} className={secondaryCls} style={{ borderColor: "var(--border)", color: "var(--text)" }} data-tip={`Open: show ${r.name} with its clock controls, devices, links and result`}>Open</Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Teams({ teams }: { teams: LabTeam[] }) {
  const router = useRouter();
  const [name, setName] = useState("Synthetic team");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <Card title="Virtual teams" id="lab-teams">
      {teams.length === 0 && <p className="text-sm">No teams yet. Simulations without a team generate their athletes from the seed.</p>}
      <ul className="flex flex-col gap-2">
        {teams.map((t) => (
          <li key={t.id} data-testid="lab-team-item" className="flex flex-wrap items-center gap-3 rounded-xl border p-3" style={{ borderColor: "var(--border)" }}>
            <b>{t.name}</b>
            <span className="text-sm num" style={{ color: "var(--text-2)" }}>{t.members.length} synthetic athletes</span>
            <span className="flex-1" />
            <Link href={`/lab/teams/${t.id}`} className={secondaryCls} style={{ borderColor: "var(--border)", color: "var(--text)" }} data-tip={`Edit: change the name and synthetic athletes of ${t.name}`}>Edit</Link>
          </li>
        ))}
      </ul>
      <CoachOnly>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            start(async () => {
              const r = await createTeam(name.trim(), newSeed());
              if (!r.ok) return setError(r.error);
              router.push(`/lab/teams/${r.data.id}`);
            });
          }}
        >
          <Field label="New team name" htmlFor="team-name" className="flex-1 min-w-[220px]">
            <input id="team-name" className={inputCls} style={fieldStyle} maxLength={80} required value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <button type="submit" disabled={pending} className={secondaryCls} style={{ borderColor: "var(--border)" }} data-tip="Create a synthetic team: make a team with this name and 28 generated synthetic athletes, then open it for editing">
            {pending ? "Creating…" : "Create a synthetic team"}
          </button>
        </form>
      </CoachOnly>
      <p className="text-xs" style={{ color: "var(--text-2)" }}>
        A new team has 28 synthetic athletes (an 11-on-11 squad with substitutes) with generated names and numbers. Use
        made-up names only: no real student data until the owner authorizes it.
      </p>
      {error && <ErrorText>{error}</ErrorText>}
    </Card>
  );
}
