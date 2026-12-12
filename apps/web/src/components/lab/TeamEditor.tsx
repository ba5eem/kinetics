"use client";

import { CoachOnly } from "@/components/account/CoachOnly";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import type { LabCatalog, LabTeam } from "@kinetics/telemetry";
import { deleteTeam, saveTeam } from "@/app/lab/actions";
import { API_URL, getJson } from "@/lib/api";
import { MEMBER_FIELDS, memberRow, membersFromRows, type MemberRow } from "@/lib/lab";
import { SyntheticChip } from "../SyntheticChip";
import { Card, ErrorText, Field, Notice, fieldStyle, primaryCls, secondaryCls } from "./ui";

const COLS: Record<(typeof MEMBER_FIELDS)[number], { label: string; unit: string; step: string }> = {
  topSpeedMps: { label: "Top speed", unit: "m/s", step: "0.1" },
  accelMps2: { label: "Acceleration", unit: "m/s²", step: "0.1" },
  hrMaxBpm: { label: "Max HR", unit: "bpm", step: "1" },
  hrRestBpm: { label: "Rest HR", unit: "bpm", step: "1" },
  vo2max: { label: "VO2max", unit: "ml/kg/min", step: "0.5" },
};

const cell = "min-h-11 rounded-lg border px-2 w-full";

export function TeamEditor({ id }: { id: string }) {
  const router = useRouter();
  const [team, setTeam] = useState<LabTeam | null>(null);
  const [catalog, setCatalog] = useState<LabCatalog | null>(null);
  const [name, setName] = useState("");
  const [rows, setRows] = useState<MemberRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    const ac = new AbortController();
    Promise.all([getJson<LabTeam>(`/v1/lab/teams/${encodeURIComponent(id)}`, ac.signal), getJson<LabCatalog>("/v1/lab/catalog", ac.signal)])
      .then(([t, c]) => {
        setTeam(t);
        setCatalog(c);
        setName(t.name);
        setRows(t.members.map(memberRow));
      })
      .catch((e: Error) => {
        if (!ac.signal.aborted) setError(`Cannot load the team from ${API_URL} (${e.message}).`);
      });
    return () => ac.abort();
  }, [id]);

  if (!team || !catalog) return <main className="p-6">{error ? <ErrorText>{error}</ErrorText> : <p>Loading team…</p>}</main>;

  const setRow = (i: number, patch: Partial<MemberRow>) => {
    setSaved(null);
    setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  };
  const lim = catalog.memberLimits;
  const save = () => {
    setError(null);
    setSaved(null);
    const m = membersFromRows(rows);
    if ("error" in m) return setError(m.error);
    start(async () => {
      const r = await saveTeam(team.id, name.trim(), m.members);
      if (!r.ok) return setError(r.error);
      setTeam(r.data);
      setRows(r.data.members.map(memberRow));
      setSaved("Saved. New simulations use these athletes; earlier runs keep their own copy.");
    });
  };

  return (
    <main className="flex-1 w-full max-w-6xl mx-auto p-6 flex flex-col gap-5">
      <header className="flex flex-wrap items-center gap-3">
        <Link href="/lab" className="font-bold text-lg no-underline" style={{ color: "var(--text)" }} data-tip="Simulation Lab: go back to the lab's simulations and teams (unsaved changes here are lost)">Simulation Lab</Link>
        <h1 className="text-2xl font-bold tracking-tight">Team: {team.name}</h1>
        <SyntheticChip />
      </header>
      <Notice />
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        aria-label="Edit team"
      >
        <Card title="Team" id="team-card">
          <Field label="Team name" htmlFor="team-name" className="max-w-md">
            <input id="team-name" className="min-h-11 rounded-xl border px-3" style={fieldStyle} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        </Card>
        <Card title={`Synthetic athletes (${rows.length})`} id="team-members">
          <p className="text-xs" style={{ color: "var(--text-2)" }}>
            Leave a characteristic blank to draw it from the published group distribution for the position
            (docs/football-movement.md, docs/physiology.md). A value replaces that draw. The limits only keep the simulation
            inside the ranges its models were built for; they are not norms or targets for real athletes.
          </p>
          <div className="relative overflow-x-auto" tabIndex={0}>
            <table className="w-full text-sm min-w-[860px]">
              <thead>
                <tr className="text-left align-bottom" style={{ color: "var(--text-2)" }}>
                  <th className="p-1 w-16">No.</th>
                  <th className="p-1">Name</th>
                  <th className="p-1 w-24">Position</th>
                  {MEMBER_FIELDS.map((k) => (
                    <th key={k} className="p-1 w-24">
                      {COLS[k].label}
                      <br />
                      <span className="font-normal num text-xs">{COLS[k].unit} · {lim[k]?.[0]}–{lim[k]?.[1]}</span>
                    </th>
                  ))}
                  <th className="p-1 w-24"><span className="sr-only">Remove</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} data-testid="team-member">
                    <td className="p-1">
                      <input aria-label={`Row ${i + 1} number`} type="number" min={0} max={99} className={cell + " num"} style={fieldStyle} value={r.number} onChange={(e) => setRow(i, { number: e.target.value })} />
                    </td>
                    <td className="p-1">
                      <input aria-label={`Row ${i + 1} name`} maxLength={40} className={cell} style={fieldStyle} value={r.name} onChange={(e) => setRow(i, { name: e.target.value })} />
                    </td>
                    <td className="p-1">
                      <select aria-label={`Row ${i + 1} position`} className={cell} style={fieldStyle} value={r.position} onChange={(e) => setRow(i, { position: e.target.value })} data-tip="Position: choose this synthetic athlete's position, which sets how they move in simulations">
                        {catalog.positions.map((p) => (
                          <option key={p} value={p}>{p}</option>
                        ))}
                      </select>
                    </td>
                    {MEMBER_FIELDS.map((k) => (
                      <td key={k} className="p-1">
                        <input
                          aria-label={`Row ${i + 1} ${COLS[k].label} (${COLS[k].unit}), blank = drawn`}
                          type="number"
                          step={COLS[k].step}
                          min={lim[k]?.[0]}
                          max={lim[k]?.[1]}
                          placeholder="drawn"
                          className={cell + " num"}
                          style={fieldStyle}
                          value={r[k]}
                          onChange={(e) => setRow(i, { [k]: e.target.value })}
                        />
                      </td>
                    ))}
                    <td className="p-1">
                      <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)" }} onClick={() => setRows((rs) => rs.filter((_, k) => k !== i))} disabled={rows.length <= 1} data-tip={rows.length <= 1 ? "Remove: not available, a team needs at least one athlete" : `Remove: take ${r.name || `row ${i + 1}`} off the team (takes effect when you save)`}>
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <CoachOnly>
            <div>
              <button
                type="button"
                className={secondaryCls}
                style={{ borderColor: "var(--border)" }}
                disabled={rows.length >= 60}
                data-tip={rows.length >= 60 ? "Add an athlete: not available, a team has at most 60 athletes" : "Add an athlete: add a row for a new synthetic athlete with the next free number (takes effect when you save)"}
                onClick={() => {
                  const used = new Set(rows.map((r) => Number(r.number)));
                  const free = Array.from({ length: 100 }, (_, n) => n).find((n) => !used.has(n)) ?? 0;
                  setRows((rs) => [...rs, { number: String(free), name: `Synthetic athlete ${rs.length + 1}`, position: "WR", topSpeedMps: "", accelMps2: "", hrMaxBpm: "", hrRestBpm: "", vo2max: "" }]);
                }}
              >
                Add an athlete
              </button>
            </div>
          </CoachOnly>
        </Card>
        {error && <ErrorText>{error}</ErrorText>}
        {saved && <p role="status" className="text-sm">{saved}</p>}
        <CoachOnly note="Changing this team needs the coach role.">
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={primaryCls} style={{ background: "var(--accent)", color: "var(--on-accent)" }} disabled={pending} data-tip="Save team: store the name and athletes; new simulations use them, earlier runs keep their own copy">{pending ? "Saving…" : "Save team"}</button>
            <span className="flex-1" />
            <button
              type="button"
              className={secondaryCls}
              style={{ borderColor: "var(--down)", color: "var(--down)" }}
              disabled={pending}
              data-tip="Delete team: permanently delete this team and its athletes right away, without asking; recorded simulations keep their own copy"
              onClick={() =>
                start(async () => {
                  const r = await deleteTeam(team.id);
                  if (!r.ok) return setError(r.error);
                  router.push("/lab");
                })
              }
            >
              Delete team
            </button>
          </div>
        </CoachOnly>
      </form>
    </main>
  );
}
