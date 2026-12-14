"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type { PlaySummary, PlaySummaryPage, StoredPlay } from "@kinetics/playbook";
import { getJson } from "@/lib/api";
import { pagedFailed, pagedLoaded, pagedMore, pagedRetryFirst, pagedStart, type PagedList } from "@/lib/paged";
import type { ChosenState } from "@/lib/play-choices";

/**
 * The plays a screen offers (audit #81): summaries of the whole playbook, a page at a time, searched by play or
 * collection name. One request per page, never one per collection; a failed page keeps what was loaded and can be
 * asked for again. `enabled` delays the first read until the list is needed.
 */
export function usePlayChoices(enabled = true) {
  const [list, setList] = useState<PagedList<PlaySummary>>(() => pagedStart(""));
  const listRef = useRef(list);
  const set = useCallback((s: PagedList<PlaySummary>) => {
    listRef.current = s;
    setList(s);
  }, []);
  const apply = useCallback((f: (s: PagedList<PlaySummary>) => PagedList<PlaySummary>) => set(f(listRef.current)), [set]);
  const [query, setQuery] = useState("");
  const [firstTry, setFirstTry] = useState(0);

  const fetchPage = useCallback(
    (key: string, cursor: string, signal?: AbortSignal) => {
      const q = new URLSearchParams({ ...(key ? { q: key } : {}), ...(cursor ? { after: cursor } : {}) });
      getJson<PlaySummaryPage>(`/v1/playbook/plays${q.size ? `?${q}` : ""}`, signal).then(
        (r) => apply((s) => pagedLoaded(s, key, cursor, { rows: r.plays, next: r.next })),
        (e: Error) => !signal?.aborted && apply((s) => pagedFailed(s, key, cursor, e.message)),
      );
    },
    [apply],
  );

  // A search typed settles for 300 ms before it is asked for.
  useEffect(() => {
    const q = query.trim();
    if (q === listRef.current.key) return;
    const t = setTimeout(() => set(pagedStart(q)), 300);
    return () => clearTimeout(t);
  }, [query, set]);

  const key = list.key;
  useEffect(() => {
    if (!enabled) return;
    const ac = new AbortController();
    if (listRef.current.rows === null) fetchPage(key, "", ac.signal);
    return () => ac.abort();
  }, [enabled, key, firstTry, fetchPage]);

  const more = () => {
    const s = pagedMore(listRef.current);
    if (!s) return;
    set(s);
    fetchPage(s.key, s.pending!);
  };
  const retry = () => {
    const s = pagedRetryFirst(listRef.current);
    if (s) {
      set(s);
      setFirstTry((n) => n + 1);
    } else more();
  };
  return { list, query, setQuery, more, retry };
}

/**
 * The chosen play, read on its own (audit #81): a play linked from another screen is found wherever it is in the
 * playbook, and a play deleted meanwhile (or its collection) is reported as missing rather than as an empty list.
 */
export function useChosenPlay(id: string): { state: ChosenState; play: StoredPlay | null; error: string | null; retry: () => void } {
  const [res, setRes] = useState<{ id: string; tick: number; play: StoredPlay | null; state: ChosenState; error: string | null } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!id) return;
    const ac = new AbortController();
    getJson<StoredPlay>(`/v1/playbook/plays/${encodeURIComponent(id)}`, ac.signal).then(
      (play) => setRes({ id, tick, play, state: "ready", error: null }),
      (e: Error) => {
        if (ac.signal.aborted) return;
        const missing = e.message.startsWith("404");
        setRes({ id, tick, play: null, state: missing ? "missing" : "error", error: missing ? null : e.message });
      },
    );
    return () => ac.abort();
  }, [id, tick]);
  const retry = useCallback(() => setTick((t) => t + 1), []);
  if (!id) return { state: "none", play: null, error: null, retry };
  if (!res || res.id !== id || res.tick !== tick) return { state: "loading", play: null, error: null, retry };
  return { state: res.state, play: res.play, error: res.error, retry };
}

/**
 * The search field and "Show more plays" under a play list, with the list's error and a retry. Styled by the screen
 * that uses it (the Lab's form fields or the coaching theme).
 */
export function PlayChoiceControls({
  choices,
  idPrefix,
  inputClass,
  inputStyle,
  buttonClass,
  buttonStyle,
}: {
  choices: ReturnType<typeof usePlayChoices>;
  idPrefix: string;
  inputClass: string;
  inputStyle?: CSSProperties;
  buttonClass: string;
  buttonStyle?: CSSProperties;
}) {
  const { list, query, setQuery, more, retry } = choices;
  const shown = list.rows?.length ?? 0;
  return (
    <div className="flex flex-wrap items-end gap-2 min-w-0" data-testid={`${idPrefix}-choices`}>
      <label className="flex flex-col gap-1 text-sm min-w-0 grow basis-48">
        <span className="text-xs font-semibold">Find a play by name or collection</span>
        <input
          type="search"
          className={inputClass}
          style={inputStyle}
          value={query}
          maxLength={60}
          onChange={(e) => setQuery(e.target.value)}
          data-testid={`${idPrefix}-search`}
          data-tip="Find a play: show only plays whose name or collection contains this text"
        />
      </label>
      {list.rows && list.next && (
        <button type="button" className={buttonClass} style={buttonStyle} onClick={more} disabled={list.pending !== null} data-testid={`${idPrefix}-more`} data-tip="Show more plays: list the next plays of the playbook">
          {list.pending !== null ? "Loading…" : `Show more plays (${shown} shown)`}
        </button>
      )}
      {list.error && (
        <span className="flex flex-wrap items-center gap-2 basis-full text-sm" role="alert" data-testid={`${idPrefix}-error`}>
          ⚠ {list.rows ? `More plays could not be loaded (${list.error}); the ${shown} shown are kept.` : `The playbook could not be loaded (${list.error}).`}
          <button type="button" className={buttonClass} style={buttonStyle} onClick={retry} data-testid={`${idPrefix}-retry`} data-tip="Try again: load the plays again">
            Try again
          </button>
        </span>
      )}
    </div>
  );
}
