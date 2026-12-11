"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ConnectionState,
  LiveDeviceState,
  LiveMessage,
  SessionDevice,
  SessionSummary,
  StoredSample,
  TrajectoryResponse,
} from "@kinetics/telemetry";
import Link from "next/link";
import { Field } from "./Field";
import { SyntheticChip } from "./SyntheticChip";
import { getJson, liveUrl } from "@/lib/api";
import { DASH, fmtAccuracy, fmtSpeedMph, fmtTime } from "@/lib/format";

type Socket = "connecting" | "open" | "closed";

const STATE_TEXT: Record<ConnectionState, { glyph: string; text: string; color: string }> = {
  live: { glyph: "●", text: "Live", color: "var(--up)" },
  stale: { glyph: "◌", text: "Stale", color: "var(--down)" },
  offline: { glyph: "✕", text: "Offline", color: "var(--down)" },
};

export function LiveSession({ sessionId }: { sessionId: string }) {
  const [session, setSession] = useState<SessionSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<Record<string, LiveDeviceState>>({});
  const [endedAt, setEndedAt] = useState<string | null>(null);
  const [socket, setSocket] = useState<Socket>("connecting");
  const [updates, setUpdates] = useState(0);
  const [path, setPath] = useState<TrajectoryResponse | null>(null);
  const [pathError, setPathError] = useState<string | null>(null);
  const retry = useRef(0);

  useEffect(() => {
    const ac = new AbortController();
    getJson<{ session: SessionSummary; devices: SessionDevice[] }>(`/v1/sessions/${encodeURIComponent(sessionId)}`, ac.signal)
      .then((r) => setSession(r.session))
      .catch((e: Error) => { if (!ac.signal.aborted) setError(e.message.startsWith("404") ? "Session not found." : `Could not load the session (${e.message}).`); });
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
      ws.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data)) as LiveMessage;
        if (m.type === "snapshot") {
          // On (re)connect the snapshot replaces local state; no reliance on missed messages.
          setDevices(Object.fromEntries(m.devices.map((d) => [d.deviceId, d])));
          setEndedAt(m.endedAt);
        } else if (m.type === "sample") {
          setUpdates((n) => n + 1);
          setDevices((ds) => {
            const d = ds[m.deviceId];
            const base: LiveDeviceState = d ?? { deviceId: m.deviceId, athleteLabel: m.deviceId, state: "live", lastReceivedAt: null, latest: null };
            return { ...ds, [m.deviceId]: { ...base, latest: m.sample, lastReceivedAt: m.sample.receivedAt } };
          });
        } else if (m.type === "connection") {
          setDevices((ds) => {
            const d = ds[m.deviceId];
            return d ? { ...ds, [m.deviceId]: { ...d, state: m.state, lastReceivedAt: m.lastReceivedAt } } : ds;
          });
        } else if (m.type === "session_ended") {
          setEndedAt(m.endedAt);
          setDevices((ds) => Object.fromEntries(Object.entries(ds).map(([k, d]) => [k, { ...d, state: "offline" as const }])));
        }
      };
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

  const loadPath = useCallback(async () => {
    setPathError(null);
    try {
      setPath(await getJson<TrajectoryResponse>(`/v1/sessions/${encodeURIComponent(sessionId)}/trajectory`));
    } catch (e) {
      setPathError(`Could not load the recorded path (${(e as Error).message}).`);
    }
  }, [sessionId]);

  const list = Object.values(devices);
  const recorded = path?.devices.reduce((n, d) => n + d.samples.length, 0) ?? 0;
  const fieldLabel =
    list.length === 0
      ? "Field. No athletes have reported a position yet."
      : `Field with ${list.length} athlete${list.length === 1 ? "" : "s"}. ` +
        list.map((d) => `${d.athleteLabel}: ${STATE_TEXT[d.state].text.toLowerCase()}`).join("; ");

  if (error) {
    return <p role="alert" className="p-6">{error}</p>;
  }

  return (
    <div className="flex flex-col gap-4 p-4 md:p-6">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Link href="/" className="font-bold text-[17px] no-underline" style={{ color: "var(--text)" }}>Kinetics</Link>
        <h1 className="text-lg font-semibold">{session?.name ?? "Loading session…"}</h1>
        {session?.synthetic && <SyntheticChip label="SYNTHETIC DATA" />}
        <span className="flex-1" />
        <span className="num text-sm" style={{ color: "var(--text-2)" }} data-testid="socket-state" aria-live="polite">
          {endedAt ? `Session ended ${fmtTime(endedAt)}` : socket === "open" ? "Connected" : socket === "connecting" ? "Connecting…" : "Disconnected — retrying"}
        </span>
      </header>

      <div className="flex flex-wrap gap-4 items-start">
        <section aria-label="Field" className="flex-[999_1_640px] min-w-0">
          <Field label={fieldLabel}>
            {path?.devices.map((d) => {
              const pts = d.samples.filter((s) => s.x !== null && s.y !== null).map((s) => `${s.x},${s.y}`).join(" ");
              return <polyline key={d.deviceId} points={pts} fill="none" stroke="#FACC15" strokeWidth={0.35} strokeLinejoin="round" data-testid="recorded-path" />;
            })}
            {list.map((d) => <AthleteMarker key={d.deviceId} device={d} />)}
          </Field>
          <p className="text-xs mt-2" style={{ color: "var(--text-2)" }}>
            Walking-skeleton field (not the final design). Positions update when samples arrive; no smoothing is applied.
          </p>
        </section>

        <aside className="flex-[1_1_300px] max-w-[380px] flex flex-col gap-3">
          {list.length === 0 && (
            <p className="rounded-2xl p-4 border" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
              Waiting for a device. Start a phantom device with <code className="num">pnpm simulate</code>.
            </p>
          )}
          {list.map((d) => <DeviceCard key={d.deviceId} device={d} />)}
          <div className="rounded-2xl p-4 border flex flex-col gap-2" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
            <span className="text-sm" style={{ color: "var(--text-2)" }}>
              Live updates received: <b className="num" data-testid="update-count" style={{ color: "var(--text)" }}>{updates}</b>
            </span>
            <button
              type="button"
              onClick={loadPath}
              className="min-h-11 rounded-full px-4 font-semibold text-white"
              style={{ background: "var(--text)" }}
            >
              {path ? "Reload recorded path" : "Show recorded path"}
            </button>
            {path && (
              <span className="text-sm" data-testid="recorded-count">
                {recorded} sample{recorded === 1 ? "" : "s"} recorded (from the database)
              </span>
            )}
            {pathError && <span role="alert" className="text-sm" style={{ color: "var(--down)" }}>{pathError}</span>}
          </div>
        </aside>
      </div>
    </div>
  );
}

function AthleteMarker({ device }: { device: LiveDeviceState }) {
  const s = device.latest;
  if (!s || s.x === null || s.y === null) return null;
  const stale = device.state !== "live";
  return (
    <g data-testid="athlete-dot" data-x={s.x.toFixed(2)} data-y={s.y.toFixed(2)} data-seq={s.seq} data-state={device.state}>
      {s.hAcc !== null && (
        <circle cx={s.x} cy={s.y} r={s.hAcc} fill="#FEFEFE" fillOpacity={0.15} stroke="#FEFEFE" strokeWidth={0.15} strokeDasharray="0.6 0.5" />
      )}
      <circle
        cx={s.x}
        cy={s.y}
        r={1.3}
        fill={stale ? "none" : "#0A0A0A"}
        stroke="#FEFEFE"
        strokeWidth={0.35}
        strokeDasharray={stale ? "0.5 0.4" : undefined}
      />
    </g>
  );
}

function DeviceCard({ device }: { device: LiveDeviceState }) {
  const s: StoredSample | null = device.latest;
  const st = STATE_TEXT[device.state];
  return (
    <section
      aria-label={device.athleteLabel}
      className="rounded-2xl p-4 border flex flex-col gap-2"
      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
    >
      <div className="flex items-center justify-between gap-2">
        <b>{device.athleteLabel}</b>
        <span className="text-sm font-semibold" style={{ color: st.color }} data-testid="device-state">
          <span aria-hidden="true">{st.glyph}</span> {st.text}
        </span>
      </div>
      <span className="num text-4xl font-bold leading-none">
        {fmtSpeedMph(s?.speed ?? null)}
        <span className="text-base font-normal" style={{ color: "var(--text-2)" }}> mph</span>
      </span>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
        <dt style={{ color: "var(--text-2)" }}>Heart rate</dt>
        <dd className="num">{s?.hr === null || s?.hr === undefined ? `${DASH} not reported` : `${Math.round(s.hr)} bpm`}</dd>
        <dt style={{ color: "var(--text-2)" }}>GPS accuracy</dt>
        <dd className="num">{fmtAccuracy(s?.hAcc ?? null)}</dd>
        <dt style={{ color: "var(--text-2)" }}>Battery</dt>
        <dd className="num">{s?.battery === null || s?.battery === undefined ? DASH : `${Math.round(s.battery * 100)}%`}</dd>
        <dt style={{ color: "var(--text-2)" }}>Sample</dt>
        <dd className="num" data-testid="latest-seq">{s ? `#${s.seq} · ${fmtTime(s.t)}` : DASH}</dd>
        <dt style={{ color: "var(--text-2)" }}>Received</dt>
        <dd className="num">{fmtTime(device.lastReceivedAt)}</dd>
      </dl>
      {s?.synthetic && <SyntheticChip />}
    </section>
  );
}
