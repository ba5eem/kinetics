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
  if (sessions.length === 0) return <p>No sessions yet. Start a phantom device with <code className="num">pnpm simulate</code>.</p>;
  return (
    <ul className="flex flex-col gap-2">
      {sessions.map((s) => (
        <li key={s.id}>
          <Link
            href={`/sessions/${s.id}`}
            className="flex flex-wrap items-center gap-3 rounded-2xl border p-4 min-h-11 no-underline"
            style={{ background: "var(--surface)", borderColor: "var(--border)", color: "var(--text)" }}
          >
            <b>{s.name}</b>
            {s.synthetic && <SyntheticChip />}
            <span className="flex-1" />
            <span className="num text-sm" style={{ color: "var(--text-2)" }}>
              {fmtTime(s.startedAt)} · {s.endedAt ? "ended" : "in progress"}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
