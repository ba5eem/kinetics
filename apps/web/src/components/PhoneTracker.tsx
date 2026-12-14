"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { mpsToMph } from "@kinetics/field";
import { DASH } from "@/lib/format";
import { batch, classifySendFailure, Outbox, positionToSample } from "@/lib/publisher";

/**
 * The part of the phone page that records (P01-M04, moved here in P07-M04 so the phone publisher and the
 * enrollment page share it): reads this device's browser location in the foreground and sends it through the
 * production ingestion API with the device credential, which is kept in memory only.
 */

type Phase = "ready" | "recording" | "stopped";
interface Fix { lat: number; lon: number; acc: number | null; speed: number | null; heading: number | null; at: number }

const seqKey = (sessionId: string, deviceId: string) => `kinetics.publisher.seq.${sessionId}.${deviceId}`;

export function geoErrorText(e: GeolocationPositionError): string {
  if (e.code === e.PERMISSION_DENIED) {
    return "Location permission was denied. On iPhone: Settings → Privacy & Security → Location Services → Safari Websites → “While Using”, then reload this page and allow it.";
  }
  if (e.code === e.POSITION_UNAVAILABLE) return "No location fix is available. Go outdoors with a clear view of the sky.";
  return "Timed out waiting for a location fix. Go outdoors and try again.";
}

const card = "rounded-2xl border p-4 flex flex-col gap-3";
const cardStyle = { background: "var(--surface)", borderColor: "var(--border)" };
const primary = "min-h-12 rounded-full px-5 font-semibold w-full disabled:opacity-60";

export function PhoneTracker({
  session,
  deviceId,
  credential,
  children,
}: {
  session: { id: string; name: string };
  deviceId: string;
  credential: string;
  /** Shown when stopped, under the reason (e.g. the coach's "End the session" button). */
  children?: ReactNode;
}) {
  const [phase, setPhase] = useState<Phase>("ready");
  const [fix, setFix] = useState<Fix | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [stats, setStats] = useState({ taken: 0, sent: 0, queued: 0, rejected: 0, lost: 0, lastSentAt: null as number | null, failing: false });
  const [stopReason, setStopReason] = useState<string | null>(null);
  const [wake, setWake] = useState<"on" | "unsupported" | "failed" | "off">("off");
  const [hiddenGapS, setHiddenGapS] = useState<number | null>(null);
  const [now, setNow] = useState(0); // set by the 1 s tick after mount

  const outbox = useRef(new Outbox());
  const seq = useRef(0);
  const lastTs = useRef<number | null>(null);
  const watchId = useRef<number | null>(null);
  const wakeLock = useRef<WakeLockSentinel | null>(null);
  const hiddenAt = useRef<number | null>(null);
  const sending = useRef(false);

  useEffect(() => {
    const t = setTimeout(() => {
      seq.current = Number(localStorage.getItem(seqKey(session.id, deviceId)) ?? "0") || 0;
      setNow(Date.now());
    }, 0);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearTimeout(t); clearInterval(tick); };
  }, [session.id, deviceId]);

  function stopWatching() {
    if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
    watchId.current = null;
    void wakeLock.current?.release().catch(() => {});
    wakeLock.current = null;
  }

  const flush = useCallback(async () => {
    if (sending.current) return;
    if (outbox.current.size === 0) return;
    const items = outbox.current.take(100);
    sending.current = true;
    let status: number | null = null;
    let ended = false;
    let refused = 0;
    try {
      const res = await fetch("/v1/telemetry", {
        method: "POST",
        credentials: "omit",
        headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
        body: JSON.stringify(batch(session.id, deviceId, items)),
        cache: "no-store",
      });
      status = res.status;
      // P08-M04: a 202 after the end took only what was measured before it; stop recording now.
      if (status === 202) {
        const body = (await res.json().catch(() => ({}))) as { sessionEnded?: boolean; afterEnd?: number; beforeStart?: number };
        ended = body.sessionEnded === true;
        // Refused: measured after the end, or before this device's interval began (audit #228).
        refused = ended ? Math.min(items.length, Math.max(0, body.afterEnd ?? 0) + Math.max(0, body.beforeStart ?? 0)) : 0;
      }
    } catch {
      status = null;
    }
    sending.current = false;
    // Settle exactly the samples this batch carried (#6): fixes taken while it was in flight stay queued.
    if (status === 202) {
      outbox.current.ack(items);
      setStats((st) => ({ ...st, sent: st.sent + items.length - refused, queued: outbox.current.size, lost: outbox.current.overflowed, lastSentAt: Date.now(), failing: false }));
      if (!ended) return;
    }
    const outcome = ended ? "stop-session" : classifySendFailure(status);
    if (outcome === "drop") {
      outbox.current.ack(items);
      setStats((st) => ({ ...st, rejected: st.rejected + items.length, queued: outbox.current.size, lost: outbox.current.overflowed }));
    } else if (outcome === "retry") {
      outbox.current.retry(items);
      setStats((st) => ({ ...st, queued: outbox.current.size, lost: outbox.current.overflowed, failing: true }));
    } else {
      setStopReason(
        outcome === "stop-unauthorized"
          ? "The server no longer accepts this device’s permission: the coach removed this device, consent was withdrawn, the permission expired or it was replaced."
          : "The session has ended or no longer exists.",
      );
      stopWatching();
      setPhase("stopped");
    }
    // stopWatching is stable (refs only).
  }, [session.id, deviceId, credential]);

  // Transmission rate (1 s) is independent of the sensor rate (whatever the device delivers).
  useEffect(() => {
    if (phase !== "recording") return;
    const t = setInterval(() => void flush(), 1000);
    return () => clearInterval(t);
  }, [phase, flush]);

  // The page cannot track in the background: measure and report any hidden period.
  useEffect(() => {
    if (phase !== "recording") return;
    const onVis = () => {
      if (document.visibilityState === "hidden") hiddenAt.current = Date.now();
      else if (hiddenAt.current !== null) {
        setHiddenGapS(Math.round((Date.now() - hiddenAt.current) / 1000));
        hiddenAt.current = null;
        void requestWake();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [phase]);

  async function requestWake() {
    if (!("wakeLock" in navigator)) return setWake("unsupported");
    try {
      wakeLock.current = await navigator.wakeLock.request("screen");
      setWake("on");
      wakeLock.current.addEventListener("release", () => setWake("off"));
    } catch {
      setWake("failed");
    }
  }

  const start = () => {
    setGeoError(null);
    setHiddenGapS(null);
    void requestWake();
    watchId.current = navigator.geolocation.watchPosition(
      (p) => {
        setGeoError(null);
        if (lastTs.current === p.timestamp) return; // repeated fix
        lastTs.current = p.timestamp;
        const s = positionToSample(p, seq.current);
        if (!s) return;
        seq.current += 1;
        localStorage.setItem(seqKey(session.id, deviceId), String(seq.current));
        outbox.current.push(s);
        setFix({ lat: p.coords.latitude, lon: p.coords.longitude, acc: s.hAcc ?? null, speed: s.speed ?? null, heading: s.heading ?? null, at: p.timestamp });
        setStats((st) => ({ ...st, taken: st.taken + 1, queued: outbox.current.size, lost: outbox.current.overflowed }));
      },
      (e) => setGeoError(geoErrorText(e)),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30_000 },
    );
    setPhase("recording");
  };

  const stop = async () => {
    stopWatching();
    await flush();
    setStopReason("Stopped. Tracking has ended on this device.");
    setPhase("stopped");
  };

  useEffect(() => () => stopWatching(), []); // stop tracking if the page is left

  return (
    <section className={card} style={cardStyle} aria-label="Recording">
      <div className="flex items-center justify-between gap-2">
        <b>{session.name}</b>
        <span className="text-xs num" style={{ color: "var(--text-2)" }}>{session.id}</span>
      </div>
      <p className="text-lg font-bold" data-testid="publisher-state" style={{ color: phase === "recording" ? "var(--up)" : "var(--text-2)" }} aria-live="polite">
        {phase === "recording" ? "● Recording" : phase === "ready" ? "Ready" : "Stopped"}
      </p>

      {phase === "ready" && (
        <button type="button" className={primary} style={{ background: "var(--accent)", color: "var(--on-accent)" }} onClick={start} data-tip="Start sending my location: start reading this phone's location and send it to the session every second">
          Start sending my location
        </button>
      )}
      {phase === "recording" && (
        <button type="button" className={primary} style={{ background: "var(--down)", color: "var(--on-solid)" }} onClick={() => void stop()} data-tip="Stop: stop tracking on this device and send the queued samples once; samples that cannot be sent then are lost">
          Stop
        </button>
      )}

      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
        <dt style={{ color: "var(--text-2)" }}>Location fix</dt>
        <dd className="num" data-testid="fix">{fix ? `±${fix.acc === null ? DASH : fix.acc.toFixed(1)} m · ${Math.max(0, Math.round((now - fix.at) / 1000))} s ago` : `${DASH} none yet`}</dd>
        <dt style={{ color: "var(--text-2)" }}>Speed</dt>
        <dd className="num">{fix?.speed == null ? `${DASH} not provided` : `${mpsToMph(fix.speed).toFixed(1)} mph`}</dd>
        <dt style={{ color: "var(--text-2)" }}>Heading</dt>
        <dd className="num">{fix?.heading == null ? `${DASH} not provided` : `${Math.round(fix.heading)}°`}</dd>
        <dt style={{ color: "var(--text-2)" }}>Connection</dt>
        <dd className="num" data-testid="connection" style={{ color: stats.failing ? "var(--down)" : undefined }}>
          {stats.failing ? `! retrying · ${stats.queued} queued` : stats.lastSentAt ? `sent ${Math.max(0, Math.round((now - stats.lastSentAt) / 1000))} s ago` : `${DASH} nothing sent yet`}
        </dd>
        <dt style={{ color: "var(--text-2)" }}>Samples</dt>
        <dd className="num" data-testid="counts">{stats.taken} taken · {stats.sent} sent · {stats.queued} queued{stats.rejected ? ` · ${stats.rejected} rejected` : ""}{stats.lost ? ` · ${stats.lost} lost (queue full)` : ""}</dd>
        <dt style={{ color: "var(--text-2)" }}>Screen</dt>
        <dd>{wake === "on" ? "kept awake" : wake === "off" ? DASH : "may sleep — keep it awake manually"}</dd>
      </dl>

      {geoError && <p role="alert" className="text-sm" style={{ color: "var(--down)" }}>{geoError}</p>}
      {hiddenGapS !== null && (
        <p role="alert" className="text-sm rounded-xl px-3 py-2" style={{ background: "var(--warn-bg)", color: "var(--warn-fg)" }}>
          ! The page was in the background for {hiddenGapS} s. Browsers stop location updates in the background, so that period
          was not recorded.
        </p>
      )}
      <p className="text-xs" style={{ color: "var(--text-2)" }}>
        Keep this page open and in front, with the screen on. Tracking stops when you tap Stop, close the page, lock the
        phone or switch apps. Browser location is not professional-grade tracking.
      </p>
      {phase === "stopped" && (
        <>
          {stopReason && <p className="text-sm" data-testid="stop-reason">{stopReason}</p>}
          {children}
        </>
      )}
    </section>
  );
}
