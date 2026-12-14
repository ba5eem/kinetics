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

  useEffect(() => {
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const connect = () => {
      setSocket("connecting");
      ws = new WebSocket(liveUrl(sessionId));
      ws.onopen = () => { retry.current = 0; setSocket("open"); };
      ws.onmessage = (ev) => dispatch(JSON.parse(String(ev.data)) as LiveMessage);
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

  // P04-M02: once the first snapshot has arrived, load the last few minutes of stored
  // samples, so movement history and traces are complete from the start. Once per page.
  // Thinned to 2 samples a second per device: the 1- and 3-minute history and the traces are drawn
  // at about that resolution anyway, and newer data arrives live at full rate. A fifth of the bytes
  // at 10 Hz (measured in docs/design/field-interactions.md §9).
  const backfilled = useRef(false);
  const newest = useMemo(() => {
    let t = -Infinity;
    for (const d of Object.values(state.devices)) if (d.latest) t = Math.max(t, Date.parse(d.latest.t));
    return t;
  }, [state.devices]);
  const hasData = Number.isFinite(newest);
  useEffect(() => {
    if (!hasData || backfilled.current) return;
    backfilled.current = true;
    const since = new Date(newest - HISTORY_WINDOW_MS).toISOString();
    const ac = new AbortController();
    getJson<TrajectoryResponse>(`/v1/sessions/${encodeURIComponent(sessionId)}/trajectory?since=${encodeURIComponent(since)}&stepMs=${BACKFILL_STEP_MS}`, ac.signal)
      .then((r) => dispatch({ type: "backfill", devices: r.devices.map((d) => ({ deviceId: d.deviceId, samples: d.samples })) }))
      .catch(() => {
        // Not fatal: history then fills up from the live stream, as before P04-M02.
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when data first exists
  }, [hasData, sessionId]);

  const list = useMemo(() => Object.values(state.devices).sort(byMarker), [state.devices]);
  const counts = useMemo(() => countStates(list), [list]);

  return { session, error, socket, now, list, counts, endedAt: state.endedAt, updates: state.updates, history: state.history, events: state.events, stream: state.stream };
}
