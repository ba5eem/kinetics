"use client";

import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { LiveMessage, SessionDevice, SessionSummary, TrajectoryResponse } from "@kinetics/telemetry";
import { getJson, liveUrl } from "./api";
import { HISTORY_WINDOW_MS, byMarker, countStates, initialLiveState, liveReducer } from "./live-state";

export type Socket = "connecting" | "open" | "closed";

/** History loaded on open: one stored sample per device per this many ms (P04-M02). */
export const BACKFILL_STEP_MS = 500;

/** Loads a session and follows its live WebSocket stream, reconnecting with backoff. */
export function useLiveSession(sessionId: string) {
  const [session, setSession] = useState<SessionSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [socket, setSocket] = useState<Socket>("connecting");
  const [state, dispatch] = useReducer(liveReducer, initialLiveState);
  const [now, setNow] = useState(() => Date.now());
  const retry = useRef(0);

  // Ages ("last seen 3 s ago") tick once a second; the data itself updates only when samples arrive.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    getJson<{ session: SessionSummary; devices: SessionDevice[] }>(`/v1/sessions/${encodeURIComponent(sessionId)}`, ac.signal)
      .then((r) => setSession(r.session))
      .catch((e: Error) => {
        if (!ac.signal.aborted) setError(e.message.startsWith("404") ? "Session not found." : `Could not load the session (${e.message}).`);
      });
    return () => ac.abort();
  }, [sessionId]);

  const [snapshotSeq, setSnapshotSeq] = useState(0);
  const [backfillAttempt, setBackfillAttempt] = useState(0);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const connect = () => {
      setSocket("connecting");
      ws = new WebSocket(liveUrl(sessionId));
      ws.onopen = () => { retry.current = 0; setSocket("open"); };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as LiveMessage;
        dispatch(msg);
        if (msg.type === "snapshot") setSnapshotSeq((n) => n + 1);
      };
      ws.onclose = (ev) => {
        setSocket("closed");
        // What is shown is now last known, until a fresh snapshot arrives (#8).
        dispatch({ type: "stream_lost", at: Date.now() });
        if (stopped || ev.code === 4404) return;
        const delay = Math.min(10_000, 1000 * 2 ** retry.current++);
        timer = setTimeout(connect, delay);
      };
    };
    connect();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  }, [sessionId]);

  // P04-M02 / audit #275: on the first snapshot and after every reconnect snapshot, load a bounded
  // overlap of the last 3 minutes of stored samples so both initial history and reconnect gaps are
  // restored. Obsolete fetches are aborted and transient failures retry with backoff.
  const newest = useMemo(() => {
    let t = -Infinity;
    for (const d of Object.values(state.devices)) if (d.latest) t = Math.max(t, Date.parse(d.latest.t));
    return t;
  }, [state.devices]);
  const newestRef = useRef(newest);
  useEffect(() => {
    newestRef.current = newest;
  }, [newest]);
  const hasData = Number.isFinite(newest);
  useEffect(() => {
    if (!hasData || snapshotSeq === 0) return;
    const anchor = newestRef.current;
    if (!Number.isFinite(anchor)) return;
    const since = new Date(anchor - HISTORY_WINDOW_MS).toISOString();
    const ac = new AbortController();
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    getJson<TrajectoryResponse>(`/v1/sessions/${encodeURIComponent(sessionId)}/trajectory?since=${encodeURIComponent(since)}&stepMs=${BACKFILL_STEP_MS}`, ac.signal)
      .then((r) => {
        if (!ac.signal.aborted) dispatch({ type: "backfill", devices: r.devices.map((d) => ({ deviceId: d.deviceId, samples: d.samples })) });
      })
      .catch(() => {
        if (ac.signal.aborted) return;
        // Transient fetch failure: allow a bounded retry so a reconnect gap still recovers.
        retryTimer = setTimeout(() => setBackfillAttempt((n) => n + 1), 3000);
      });
    return () => {
      ac.abort();
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [hasData, snapshotSeq, backfillAttempt, sessionId]);

  const list = useMemo(() => Object.values(state.devices).sort(byMarker), [state.devices]);
  const counts = useMemo(() => countStates(list), [list]);

  return { session, error, socket, now, list, counts, endedAt: state.endedAt, updates: state.updates, history: state.history, events: state.events, stream: state.stream };
}
