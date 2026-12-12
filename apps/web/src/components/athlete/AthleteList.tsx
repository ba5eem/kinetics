"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { AthleteSummary } from "@kinetics/metrics";
import { API_URL, getJson } from "@/lib/api";
import { fmtDate } from "@/lib/athlete-view";
import { SyntheticChip } from "../SyntheticChip";

export function AthleteList() {
  const [athletes, setAthletes] = useState<AthleteSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    getJson<{ athletes: AthleteSummary[] }>("/v1/athletes", ac.signal).then(
      (r) => setAthletes(r.athletes),
      (e: Error) => !ac.signal.aborted && setError(`Cannot reach the API at ${API_URL} (${e.message}).`),
    );
    return () => ac.abort();
  }, []);
  if (error) return <p role="alert" style={{ color: "var(--down)" }}>{error}</p>;
  if (!athletes) return <p>Loading athletes…</p>;
  if (athletes.length === 0) return <p>No athletes yet: they appear once a device is registered in a session.</p>;
  return (
    <ul className="flex flex-col gap-2" data-testid="athlete-list">
      {athletes.map((a) => (
        <li key={a.athleteId} data-testid="athlete-item" className="flex flex-wrap items-center gap-3 rounded-2xl border p-3 pl-4" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
          <b className="num">#{a.marker}</b>
          <b>{a.label}</b>
          {a.positions.length > 0 && <span className="text-sm" style={{ color: "var(--text-2)" }}>{a.positions.join(", ")}</span>}
          {a.data !== "measured" && <SyntheticChip label={a.data === "mixed" ? "SYNTHETIC AND MEASURED" : "SYNTHETIC"} />}
          <span className="text-sm num" style={{ color: "var(--text-2)" }}>
            {a.sessions} {a.sessions === 1 ? "session" : "sessions"} · last {fmtDate(a.lastAt)}
          </span>
          <span className="flex-1" />
          <Link href={`/athletes/${encodeURIComponent(a.athleteId)}`} className="min-h-11 inline-flex items-center rounded-full border px-4 font-semibold no-underline" style={{ borderColor: "var(--border)", color: "var(--text)" }} data-tip={`History: open ${a.label}'s sessions, trends and timelines`}>
            History
          </Link>
        </li>
      ))}
    </ul>
  );
}
