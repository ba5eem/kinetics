"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { AthleteMarker } from "./AthleteMarker";
import { EndSessionButton } from "./EndSessionButton";
import { Field } from "./Field";
import { SyntheticChip } from "./SyntheticChip";
import { getJson, liveUrl } from "@/lib/api";
import { DASH, fmtAccuracy, fmtAge, fmtSpeedMph, fmtTime } from "@/lib/format";

type Socket = "connecting" | "open" | "closed";

const STATE_TEXT: Record<ConnectionState, { glyph: string; text: string; color: string }> = {
  live: { glyph: "●", text: "Live", color: "var(--up)" },
  stale: { glyph: "◌", text: "Stale", color: "var(--down)" },
  offline: { glyph: "✕", text: "Offline", color: "var(--down)" },
};

/** Client view of one device: server state plus the last position fix seen (for "last known" drawing). */
interface DeviceView extends LiveDeviceState {
  lastFix: { x: number; y: number; t: string } | null;
}

const fixOf = (s: StoredSample | null) => (s && s.x !== null && s.y !== null ? { x: s.x, y: s.y, t: s.t } : null);
const isNewer = (a: StoredSample, b: StoredSample | null) =>
  b === null || Date.parse(a.t) > Date.parse(b.t) || (a.t === b.t && a.seq > b.seq);
const byMarker = (a: DeviceView, b: DeviceView) =>
  (Number(a.marker) || Infinity) - (Number(b.marker) || Infinity) || a.marker.localeCompare(b.marker) || a.deviceId.localeCompare(b.deviceId);

const fromRegistration = (d: SessionDevice): DeviceView => ({ ...d, state: "offline", lastReceivedAt: null, latest: null, lastFix: null });

export function LiveSession({ sessionId }: { sessionId: string }) {
  const [session, setSession] = useState<SessionSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<Record<string, DeviceView>>({});
  const [endedAt, setEndedAt] = useState<string | null>(null);
  const [socket, setSocket] = useState<Socket>("connecting");
  const [updates, setUpdates] = useState(0);
  const [path, setPath] = useState<TrajectoryResponse | null>(null);
  const [pathError, setPathError] = useState<string | null>(null);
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
      .catch((e: Error) => { if (!ac.signal.aborted) setError(e.message.startsWith("404") ? "Session not found." : `Could not load the session (${e.message}).`); });
    return () => ac.abort();
  }, [sessionId]);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;

    const apply = (m: LiveMessage) => {
      if (m.type === "snapshot") {
        // On (re)connect the snapshot replaces local state; no reliance on missed messages.
        setDevices((prev) =>
          Object.fromEntries(
            m.devices.map((d) => [d.deviceId, { ...d, lastFix: fixOf(d.latest) ?? prev[d.deviceId]?.lastFix ?? null }]),
          ),
        );
        setEndedAt(m.endedAt);
      } else if (m.type === "updates") {
        setUpdates((n) => n + m.updates.filter((u) => u.sample).length);
        setDevices((ds) => {
          const next = { ...ds };
          for (const u of m.updates) {
            const d = next[u.deviceId];
            if (!d) continue; // unknown device: the next snapshot will include it
            const newer = u.sample && isNewer(u.sample, d.latest) ? u.sample : null;
            next[u.deviceId] = {
              ...d,
              counters: u.counters,
              lastReceivedAt: u.lastReceivedAt,
              latest: newer ?? d.latest,
              lastFix: (newer && fixOf(newer)) ?? d.lastFix,
            };
          }
          return next;
        });
      } else if (m.type === "device_registered") {
        setDevices((ds) => (ds[m.device.deviceId] ? ds : { ...ds, [m.device.deviceId]: fromRegistration(m.device) }));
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

    const connect = () => {
      setSocket("connecting");
      ws = new WebSocket(liveUrl(sessionId));
      ws.onopen = () => { retry.current = 0; setSocket("open"); };
      ws.onmessage = (ev) => apply(JSON.parse(String(ev.data)) as LiveMessage);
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

  const list = useMemo(() => Object.values(devices).sort(byMarker), [devices]);
  const counts = useMemo(() => {
    const c = { live: 0, stale: 0, offline: 0, noFix: 0 };
    for (const d of list) {
      c[d.state]++;
      if (d.state === "live" && d.latest && d.latest.x === null) c.noFix++;
    }
    return c;
  }, [list]);
  const recorded = path?.devices.reduce((n, d) => n + d.samples.length, 0) ?? 0;
  const fieldLabel =
    list.length === 0
      ? "Field. No athletes registered yet."
      : `Field with ${list.length} athletes: ${counts.live} live, ${counts.stale} stale, ${counts.offline} offline` +
        (counts.noFix ? `, ${counts.noFix} without a position fix` : "") +
        ". The athlete table below lists the same data.";

  if (error) {
    return <p role="alert" className="p-6">{error}</p>;
  }

  return (
    <div className="flex flex-col gap-4 p-4 md:p-6">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Link href="/" className="font-bold text-[17px] no-underline" style={{ color: "var(--text)" }}>Kinetics</Link>
        <h1 className="text-lg font-semibold">{session?.name ?? "Loading session…"}</h1>
        {session?.synthetic && <SyntheticChip label="SYNTHETIC DATA" />}
        {session && !session.synthetic && <SyntheticChip label="DEVELOPER TEST · REAL LOCATION" />}
        <span className="flex-1" />
        <span className="num text-sm" style={{ color: "var(--text-2)" }} data-testid="status-counts">
          <span style={{ color: STATE_TEXT.live.color }}>● {counts.live} live</span>
          {" · "}
          <span style={{ color: STATE_TEXT.stale.color }}>◌ {counts.stale} stale</span>
          {" · "}
          <span style={{ color: STATE_TEXT.offline.color }}>✕ {counts.offline} offline</span>
        </span>
        <span className="num text-sm" style={{ color: "var(--text-2)" }} data-testid="socket-state" aria-live="polite">
          {endedAt ? `Session ended ${fmtTime(endedAt)}` : socket === "open" ? "Connected" : socket === "connecting" ? "Connecting…" : "Disconnected — retrying"}
        </span>
        <Link
          href={`/sessions/${sessionId}/replay`}
          className="min-h-11 inline-flex items-center rounded-full px-4 font-semibold no-underline"
          style={endedAt ? { background: "var(--text)", color: "var(--surface)" } : { border: "1px solid var(--border)", color: "var(--text)" }}
        >
          Replay
        </Link>
        {session && !endedAt && <EndSessionButton sessionId={sessionId} />}
      </header>

      <section aria-label="Field">
        <Field label={fieldLabel}>
          {path?.devices.map((d) => {
            const pts = d.samples.filter((s) => s.x !== null && s.y !== null).map((s) => `${s.x},${s.y}`).join(" ");
            return <polyline key={d.deviceId} points={pts} fill="none" stroke="#FACC15" strokeOpacity={0.8} strokeWidth={0.3} strokeLinejoin="round" data-testid="recorded-path" />;
          })}
          {list.map((d) => <LiveMarker key={d.deviceId} device={d} now={now} />)}
        </Field>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-2">
          <p className="text-xs flex-1 min-w-[240px]" style={{ color: "var(--text-2)" }}>
            Walking-skeleton field (not the final design). Positions move only when samples arrive; no smoothing or
            interpolation. A dashed, hollow marker is a <b>last-known</b> position, not a live one.
          </p>
          <span className="text-sm num" style={{ color: "var(--text-2)" }}>
            Samples shown live: <b data-testid="update-count" style={{ color: "var(--text)" }}>{updates}</b>
          </span>
          <button
            type="button"
            onClick={loadPath}
            className="min-h-11 rounded-full px-4 font-semibold text-white"
            style={{ background: "var(--text)" }}
          >
            {path ? "Reload recorded paths" : "Show recorded paths"}
          </button>
          {path && (
            <span className="text-sm num" data-testid="recorded-count">
              {recorded} sample{recorded === 1 ? "" : "s"} recorded (from the database)
            </span>
          )}
          {pathError && <span role="alert" className="text-sm" style={{ color: "var(--down)" }}>{pathError}</span>}
        </div>
      </section>

      <AthleteTable devices={list} now={now} sessionId={sessionId} />
    </div>
  );
}

function LiveMarker({ device, now }: { device: DeviceView; now: number }) {
  const fix = device.lastFix;
  if (!fix) return null;
  const s = device.latest;
  const currentFix = device.state === "live" && s !== null && s.x !== null && s.y !== null;
  const ageS = device.lastReceivedAt ? Math.max(0, (now - Date.parse(device.lastReceivedAt)) / 1000) : null;
  const tag =
    device.state === "offline" ? "✕ offline" : device.state === "stale" ? `stale ${ageS === null ? "" : Math.round(ageS) + " s"}` : !currentFix ? "no fix" : null;
  return (
    <AthleteMarker
      deviceId={device.deviceId}
      marker={device.marker}
      x={fix.x}
      y={fix.y}
      seq={s?.seq ?? null}
      state={currentFix ? "live" : device.state === "live" ? "no-fix" : device.state}
      tag={tag}
    />
  );
}

function hrText(d: DeviceView): string {
  if (!d.capabilities.hr) return `${DASH} no sensor`;
  const hr = d.latest?.hr ?? null;
  return hr === null ? `${DASH} no reading` : `${Math.round(hr)} bpm`;
}

function batteryText(d: DeviceView): string {
  if (!d.capabilities.battery) return `${DASH} not reported`;
  const b = d.latest?.battery ?? null;
  return b === null ? DASH : `${Math.round(b * 100)}%`;
}

function AthleteTable({ devices, now, sessionId }: { devices: DeviceView[]; now: number; sessionId: string }) {
  if (devices.length === 0) {
    return (
      <p className="rounded-2xl p-4 border" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
        Waiting for devices. Connect the phantom squad to this session with{" "}
        <code className="num">docker compose run --rm simulator --session {sessionId}</code>.
      </p>
    );
  }
  const th = "text-left font-semibold px-3 py-2 whitespace-nowrap";
  const td = "px-3 py-1.5 whitespace-nowrap";
  return (
    <section aria-label="Athletes" className="rounded-2xl border overflow-x-auto" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
      <table className="w-full text-sm">
        <caption className="text-left px-3 pt-3 pb-1 text-xs" style={{ color: "var(--text-2)" }}>
          Roster order. “—” means unknown, never zero. Heart rate from phantom devices is a labelled test signal, not
          physiology. Duplicates and late arrivals are stored once and counted, never double-counted.
        </caption>
        <thead style={{ color: "var(--text-2)" }}>
          <tr className="border-b" style={{ borderColor: "var(--border)" }}>
            <th scope="col" className={th}>#</th>
            <th scope="col" className={th}>Athlete</th>
            <th scope="col" className={th}>Status</th>
            <th scope="col" className={`${th} text-right`}>Speed</th>
            <th scope="col" className={`${th} text-right`}>Heart rate</th>
            <th scope="col" className={`${th} text-right`}>Position</th>
            <th scope="col" className={`${th} text-right`}>Battery</th>
            <th scope="col" className={`${th} text-right`}>Last seen</th>
            <th scope="col" className={`${th} text-right`}>Samples · dup · late</th>
          </tr>
        </thead>
        <tbody>
          {devices.map((d) => {
            const st = STATE_TEXT[d.state];
            const s = d.latest;
            const ageS = d.lastReceivedAt ? Math.max(0, (now - Date.parse(d.lastReceivedAt)) / 1000) : null;
            const noFix = s !== null && s.x === null;
            // Values of a stale/offline device are last-known, not current: shown faded and labelled.
            const lastKnown = d.state !== "live" && s !== null;
            const val = lastKnown ? { opacity: 0.55 } : undefined;
            return (
              <tr key={d.deviceId} data-testid="athlete-row" data-device={d.deviceId} className="border-b last:border-0" style={{ borderColor: "var(--border)" }}>
                <td className={`${td} num font-bold`}>{d.marker}</td>
                <td className={td}>
                  {d.athleteLabel}
                  <span className="block text-xs num" style={{ color: "var(--text-2)" }}>{d.deviceId}</span>
                </td>
                <td className={`${td} font-semibold`} style={{ color: st.color }} data-testid="device-state">
                  <span aria-hidden="true">{st.glyph}</span> {st.text}
                  {d.state === "stale" && ageS !== null && <span className="num"> {Math.round(ageS)} s</span>}
                  {lastKnown && <span className="block text-xs font-normal" style={{ color: "var(--text-2)" }}>values are last known</span>}
                </td>
                <td className={`${td} num text-right`} style={val} title={lastKnown ? "Last known value" : undefined}>
                  {fmtSpeedMph(s?.speed ?? null)}<span style={{ color: "var(--text-2)" }}> mph</span>
                </td>
                <td className={`${td} num text-right`} style={val} data-testid="hr">{hrText(d)}</td>
                <td className={`${td} num text-right`} style={val} data-testid="position">
                  {s === null ? DASH : noFix ? <span style={{ color: "var(--down)" }}>! no fix</span> : fmtAccuracy(s.hAcc)}
                </td>
                <td className={`${td} num text-right`} style={val}>{batteryText(d)}</td>
                <td className={`${td} num text-right`}>{ageS === null ? `${DASH} never` : fmtAge(ageS)}</td>
                <td className={`${td} num text-right`} data-testid="counters">
                  {d.counters.accepted} · {d.counters.duplicates} · {d.counters.late}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
