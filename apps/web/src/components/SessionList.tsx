"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { SessionSummary } from "@kinetics/telemetry";
import { getJson, API_URL } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import { SyntheticChip } from "./SyntheticChip";

export function SessionList() {
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    getJson<{ sessions: SessionSummary[] }>("/v1/sessions", ac.signal)
      .then((r) => setSessions(r.sessions))
      .catch((e: Error) => { if (!ac.signal.aborted) setError(`Cannot reach the API at ${API_URL} (${e.message}).`); });
    return () => ac.abort();
  }, []);

  if (error) return <p role="alert" style={{ color: "var(--down)" }}>{error}</p>;
  if (!sessions) return <p>Loading sessions…</p>;
  if (sessions.length === 0) return <p>No sessions yet.</p>;
  return (
    <ul className="flex flex-col gap-2">
      {sessions.map((s) => (
        <li
          key={s.id}
          data-testid="session-item"
          className="flex flex-wrap items-center gap-3 rounded-2xl border p-3 pl-4"
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
        >
          <b>{s.name}</b>
          {s.synthetic ? <SyntheticChip /> : <SyntheticChip label="DEVELOPER TEST" />}
          <span className="num text-sm" style={{ color: s.endedAt ? "var(--text-2)" : "var(--up)" }}>
            {s.endedAt ? `Ended ${fmtTime(s.endedAt)}` : `● In progress since ${fmtTime(s.startedAt)}`}
          </span>
          <span className="flex-1" />
          <Link href={`/sessions/${s.id}`} className="min-h-11 inline-flex items-center rounded-full border px-4 font-semibold no-underline" style={{ borderColor: "var(--border)", color: "var(--text)" }}>
            {s.endedAt ? "Open" : "Live"}
          </Link>
          {!s.endedAt && (
            <Link href={`/concepts/${s.id}/instrument`} className="min-h-11 inline-flex items-center rounded-full border px-4 font-semibold no-underline" style={{ borderColor: "var(--border)", color: "var(--text)" }}>
              Design concepts
            </Link>
          )}
          <Link href={`/sessions/${s.id}/replay`} className="min-h-11 inline-flex items-center rounded-full border px-4 font-semibold no-underline" style={{ borderColor: "var(--border)", color: "var(--text)" }}>
            Replay
          </Link>
        </li>
      ))}
    </ul>
  );
}
