"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { SessionListPage, SessionSummary } from "@kinetics/telemetry";
import { getJson, API_URL } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import { pagedFailed, pagedLoaded, pagedMore, pagedRetryFirst, pagedStart, type PagedList } from "@/lib/paged";
import { SyntheticChip } from "./SyntheticChip";

/**
 * The organization's sessions on the start page. Audit #278: sessions in progress have their own list, whatever
 * their age, so one older than the recent ones can always be opened (and ended); ended sessions follow, newest
 * first, a page at a time down to the oldest. Each session appears in exactly one of the two lists.
 */

type State = "active" | "ended";
const PAGE = 20;

function useSessionPages(state: State) {
  const [list, setList] = useState<PagedList<SessionSummary>>(() => pagedStart(state));
  const cursor = list.pending;
  useEffect(() => {
    if (cursor === null) return;
    const ac = new AbortController();
    const q = `/v1/sessions?state=${state}&limit=${PAGE}${cursor ? `&after=${encodeURIComponent(cursor)}` : ""}`;
    getJson<SessionListPage>(q, ac.signal).then(
      (r) => setList((s) => pagedLoaded(s, state, cursor, { rows: r.sessions, next: r.next })),
      (e: Error) => {
        if (!ac.signal.aborted) setList((s) => pagedFailed(s, state, cursor, `Cannot reach the API at ${API_URL} (${e.message}).`));
      },
    );
    return () => ac.abort();
  }, [state, cursor]);
  const more = useCallback(() => setList((s) => pagedMore(s) ?? s), []);
  const retry = useCallback(() => setList((s) => pagedRetryFirst(s) ?? pagedMore(s) ?? s), []);
  return { list, more, retry };
}

const btn = "min-h-11 inline-flex items-center rounded-full border px-4 font-semibold no-underline";

function Section(p: { state: State; title: string; empty: string; moreLabel: string; endLabel: (n: number) => string }) {
  const { list, more, retry } = useSessionPages(p.state);
  const rows = list.rows;
  return (
    <section aria-labelledby={`sessions-${p.state}`} className="flex flex-col gap-2" data-testid={`sessions-${p.state}`}>
      <h3 id={`sessions-${p.state}`} className="font-semibold">
        {p.title}
        {rows && <span className="num font-normal" style={{ color: "var(--text-2)" }}> · {rows.length}{list.next ? "+" : ""}</span>}
      </h3>
      {rows === null && list.pending !== null && <p role="status">Loading sessions…</p>}
      {rows && rows.length === 0 && <p className="text-sm">{p.empty}</p>}
      {rows && rows.length > 0 && (
        <ul className="flex flex-col gap-2">
          {rows.map((s) => (
            <SessionItem key={s.id} s={s} />
          ))}
        </ul>
      )}
      {list.error && (
        <div role="alert" className="flex flex-wrap items-center gap-2" style={{ color: "var(--down)" }}>
          <span>{list.error}</span>
          <button type="button" className={btn} style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={retry} data-tip="Try again: load these sessions again">
            Try again
          </button>
        </div>
      )}
      {rows && list.next !== null && !list.error && (
        <button
          type="button"
          className={`${btn} self-start`}
          style={{ borderColor: "var(--border)", color: "var(--text)" }}
          onClick={more}
          aria-disabled={list.pending !== null || undefined}
          data-tip={`${p.moreLabel}: load the next ${PAGE}`}
          data-testid={`sessions-${p.state}-more`}
        >
          {list.pending !== null ? "Loading…" : p.moreLabel}
        </button>
      )}
      {rows && rows.length > 0 && list.next === null && !list.error && (
        <p className="text-sm" style={{ color: "var(--text-2)" }} data-testid={`sessions-${p.state}-end`}>
          {p.endLabel(rows.length)}
        </p>
      )}
    </section>
  );
}

export function SessionList() {
  return (
    <div className="flex flex-col gap-5">
      <Section state="active" title="In progress" empty="No session is in progress." moreLabel="Show more in progress" endLabel={(n) => `All ${n} in progress shown.`} />
      <Section state="ended" title="Ended, newest first" empty="No ended sessions yet." moreLabel="Show older sessions" endLabel={(n) => `End of the list: all ${n} ended sessions shown.`} />
    </div>
  );
}

function SessionItem({ s }: { s: SessionSummary }) {
  return (
    <li
      data-testid="session-item"
      className="flex flex-wrap items-center gap-3 rounded-2xl border p-3 pl-4 min-w-0 [overflow-wrap:anywhere]"
      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
    >
      <b>{s.name}</b>
      {s.team && (
        <span className="text-sm" data-testid="session-team">
          {s.kind === "game" ? "Game" : s.kind === "practice" ? "Practice" : "Session"} · {s.team.name} · {s.team.seasonName}
          {s.opponent ? ` · vs ${s.opponent}` : ""}
        </span>
      )}
      {s.venueField && (
        <span className="text-sm" data-testid="session-field" style={{ color: "var(--text-2)" }}>
          {s.venueField.venueName} · {s.venueField.name}
        </span>
      )}
      {s.synthetic ? <SyntheticChip /> : <SyntheticChip label="DEVELOPER TEST" />}
      <span className="num text-sm" style={{ color: s.endedAt ? "var(--text-2)" : "var(--up)" }}>
        {s.endedAt ? `Ended ${fmtTime(s.endedAt)}` : `● In progress since ${fmtTime(s.startedAt)}`}
      </span>
      <span className="flex-1" />
      <Link href={`/sessions/${s.id}`} className={btn} style={{ borderColor: "var(--border)", color: "var(--text)" }} data-tip={s.endedAt ? `Open: open ${s.name} and its final field, metrics and log` : `Live: watch ${s.name} live on the field`}>
        {s.endedAt ? "Open" : "Live"}
      </Link>
      {!s.endedAt && (
        <Link href={`/concepts/${s.id}/live`} className={btn} style={{ borderColor: "var(--border)", color: "var(--text)" }} data-tip="Design preview: show this live session in the approved A + B design preview (P02-M03); its footer links to concepts A, B and C (P02-M02)">
          Design preview
        </Link>
      )}
      {s.team && (
        <Link href={`/sessions/${s.id}/sheet`} className={btn} style={{ borderColor: "var(--border)", color: "var(--text)" }} data-tip={`Record: attendance, notes${s.kind === "game" ? ", substitutions" : ""} and drills for ${s.name}`}>
          Record
        </Link>
      )}
      <Link href={`/sessions/${s.id}/replay`} className={btn} style={{ borderColor: "var(--border)", color: "var(--text)" }} data-tip={`Replay: play ${s.name} back from its stored data, with a timeline`}>
        Replay
      </Link>
    </li>
  );
}
