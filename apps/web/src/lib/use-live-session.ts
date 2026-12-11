"use client";

import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { LiveMessage, SessionDevice, SessionSummary } from "@kinetics/telemetry";
import { getJson, liveUrl } from "./api";
import { byMarker, countStates, initialLiveState, liveReducer } from "./live-state";

export type Socket = "connecting" | "open" | "closed";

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

  const list = useMemo(() => Object.values(state.devices).sort(byMarker), [state.devices]);
  const counts = useMemo(() => countStates(list), [list]);

  return { session, error, socket, now, list, counts, endedAt: state.endedAt, updates: state.updates, history: state.history, events: state.events };
}
