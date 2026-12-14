"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { mpsToMph } from "@kinetics/field";
import { DASH } from "@/lib/format";
import { batch, Outbox, positionToSample, sendResult } from "@/lib/publisher";

/**
 * The part of the phone page that records (P01-M04, moved here in P07-M04 so the phone publisher and the
 * enrollment page share it): reads this device's browser location in the foreground and sends it through the
 * production ingestion API with the device credential, which is kept in memory only.
 */

type Phase = "ready" | "recording" | "stopped";
/** #161: whether this browser can be asked for its location, and whether it was refused. */
type Geo = "unknown" | "available" | "unavailable" | "denied";
interface Fix { lat: number; lon: number; acc: number | null; speed: number | null; heading: number | null; at: number }

const seqKey = (sessionId: string, deviceId: string) => `kinetics.publisher.seq.${sessionId}.${deviceId}`;

export function geoErrorText(e: GeolocationPositionError): string {
  if (e.code === e.PERMISSION_DENIED) {
    return "Location permission was denied. On iPhone: Settings → Privacy & Security → Location Services → Safari Websites → “While Using”, then try again.";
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
  const [geo, setGeo] = useState<Geo>("unknown");
  // taken = sent + queued + rejected (refused by the server) + unsent (never sendable once sending ended) + lost.
  const [stats, setStats] = useState({ taken: 0, sent: 0, queued: 0, rejected: 0, unsent: 0, lost: 0, lastSentAt: null as number | null, failing: false });
  // #236: sending has ended for good (the server refused the credential or the session); nothing more is sent.
  const [uploadEnded, setUploadEnded] = useState(false);
  const ended = useRef(false);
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
      setGeo((g) => (g === "unknown" ? ("geolocation" in navigator ? "available" : "unavailable") : g));
    }, 0);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearTimeout(t); clearInterval(tick); };
  }, [session.id, deviceId]);

  function stopWatching() {
    if (watchId.current !== null && "geolocation" in navigator) navigator.geolocation.clearWatch(watchId.current);
    watchId.current = null;
    void wakeLock.current?.release().catch(() => {});
    wakeLock.current = null;
  }

  const flush = useCallback(async () => {
    if (sending.current || ended.current) return;
    if (outbox.current.size === 0) return;
    const items = outbox.current.take(100);
    sending.current = true;
    let status: number | null = null;
    let body: unknown = null;
    try {
      const res = await fetch("/v1/telemetry", {
        method: "POST",
        credentials: "omit",
        headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
        body: JSON.stringify(batch(session.id, deviceId, items)),
        cache: "no-store",
      });
      status = res.status;
      body = await res.json().catch(() => null);
    } catch {
      status = null;
    }
    sending.current = false;
    const r = sendResult(status, body, items.length);
    // Settle exactly the samples this batch carried (#6): fixes taken while it was in flight stay queued.
    if (r.kind === "accepted") {
      outbox.current.ack(items);
      // #236: what the server refused (measured after the end, or before this device's interval) is counted as
      // rejected, so taken = sent + queued + rejected (+ not sent + lost) at every moment.
      setStats((st) => ({ ...st, sent: st.sent + r.sent, rejected: st.rejected + r.refused, queued: outbox.current.size, lost: outbox.current.overflowed, lastSentAt: Date.now(), failing: false }));
      if (r.ended) {
        // P08-M04: the session ended. Location collection stops now; what is still queued keeps being sent (the
        // server stores what was measured before the end and refuses the rest), and the drain below continues.
        stopWatching();
        setStopReason((cur) => cur ?? "The session has ended, so this device stopped recording. Readings it took before the end are still being sent.");
        setPhase("stopped");
      }
      return;
    }
    if (r.kind === "drop") {
      outbox.current.ack(items);
      setStats((st) => ({ ...st, rejected: st.rejected + items.length, queued: outbox.current.size, lost: outbox.current.overflowed }));
      return;
    }
    if (r.kind === "retry") {
      outbox.current.retry(items);
      setStats((st) => ({ ...st, queued: outbox.current.size, lost: outbox.current.overflowed, failing: true }));
      return;
    }
    // A terminal answer (#236): this batch was refused and nothing else can ever be accepted with this permission
    // or for this session, so the rest of the queue is resolved now (counted as not sent), never left "queued".
    outbox.current.ack(items);
    ended.current = true;
    const left = outbox.current.discardAll();
    setUploadEnded(true);
    setStats((st) => ({ ...st, rejected: st.rejected + items.length, unsent: st.unsent + left, queued: 0, lost: outbox.current.overflowed, failing: false }));
    setStopReason(
      r.kind === "stop-unauthorized"
        ? "The server no longer accepts this device’s permission: the coach removed this device, consent was withdrawn, the permission expired or it was replaced."
        : "The session has ended or no longer exists.",
    );
    stopWatching();
    setPhase("stopped");
    // stopWatching is stable (refs only).
  }, [session.id, deviceId, credential]);

  // Transmission rate (1 s) is independent of the sensor rate (whatever the device delivers). #236: sending goes on
  // after recording stopped (by the person, the session's end or a refused location) until the queue is empty or
  // sending has ended for good, so a queue of several batches is never stranded.
  const pending = stats.queued > 0;
  useEffect(() => {
    if (uploadEnded || (phase !== "recording" && !pending)) return;
    const t = setInterval(() => void flush(), 1000);
    return () => clearInterval(t);
  }, [phase, pending, uploadEnded, flush]);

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
      const lock = await navigator.wakeLock.request("screen");
      // Tracking ended while the request was answered (a refusal, a stop): give the lock back at once (#161).
      if (watchId.current === null) {
        void lock.release().catch(() => {});
        return setWake("off");
      }
      wakeLock.current = lock;
      setWake("on");
      wakeLock.current.addEventListener("release", () => setWake("off"));
    } catch {
      setWake("failed");
    }
  }

  const start = () => {
    setGeoError(null);
    setHiddenGapS(null);
    // #161: a browser without location access cannot start; nothing is called that does not exist.
    if (!("geolocation" in navigator)) {
      setGeo("unavailable");
      return;
    }
    setGeo("available");
    try {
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
        (e) => {
          setGeoError(geoErrorText(e));
          // #161: a refusal ends the attempt at once: no watch, no wake lock, nothing recorded; the person can allow
          // location and try again on this same page (it keeps this device's permission; reloading would lose it).
          if (e.code === e.PERMISSION_DENIED) {
            stopWatching();
            setGeo("denied");
            setFix(null);
            setPhase("ready");
          }
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 30_000 },
      );
    } catch {
      stopWatching();
      setGeo("unavailable");
      return;
    }
    void requestWake();
    setPhase("recording");
  };

  const stop = () => {
    stopWatching();
    setStopReason("Stopped. Tracking has ended on this device.");
    setPhase("stopped");
    void flush();
  };

  useEffect(() => () => stopWatching(), []); // stop tracking if the page is left

  return (
    <section className={card} style={cardStyle} aria-label="Recording">
      <div className="flex items-center justify-between gap-2">
        <b>{session.name}</b>
        <span className="text-xs num" style={{ color: "var(--text-2)" }}>{session.id}</span>
      </div>
      <p className="text-lg font-bold" data-testid="publisher-state" style={{ color: phase === "recording" && fix ? "var(--up)" : "var(--text-2)" }} aria-live="polite">
        {phase === "recording"
          ? fix
            ? "● Recording"
            : "○ Waiting for a location fix · nothing recorded yet"
          : phase === "stopped"
            ? "Stopped"
            : geo === "denied"
              ? "■ Not recording: location is not allowed"
              : geo === "unavailable"
                ? "■ Not recording: location is not available"
                : "Ready"}
      </p>

      {phase === "ready" && geo === "unavailable" && (
        <p role="alert" className="text-sm" style={{ color: "var(--down)" }} data-testid="geo-unavailable">
          This browser cannot share its location here (location needs a secure https:// page and a browser that supports it, such as Safari on iPhone). Nothing is recorded.
        </p>
      )}
      {phase === "ready" && geo !== "unavailable" && (
        <button type="button" className={primary} style={{ background: "var(--accent)", color: "var(--on-accent)" }} onClick={start} disabled={geo === "unknown"} data-tip="Start sending my location: start reading this phone's location and send it to the session every second">
          {geo === "denied" ? "Try again" : "Start sending my location"}
        </button>
      )}
      {phase === "ready" && geo === "denied" && (
        <p className="text-sm" data-testid="geo-denied-help">
          Allow location for this page, then press Try again. Keep this page open: it holds this device’s permission to join, and an invitation works only once, so
          reloading or closing it means asking your coach for a new code.
        </p>
      )}
      {phase === "recording" && (
        <button type="button" className={primary} style={{ background: "var(--down)", color: "var(--on-solid)" }} onClick={stop} data-tip="Stop: stop tracking on this device; readings already taken keep being sent while this page stays open">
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
        <dd className="num" data-testid="counts">{stats.taken} taken · {stats.sent} sent · {stats.queued} queued{stats.rejected ? ` · ${stats.rejected} rejected` : ""}{stats.unsent ? ` · ${stats.unsent} not sent` : ""}{stats.lost ? ` · ${stats.lost} lost (queue full)` : ""}</dd>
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
          {!uploadEnded && stats.queued > 0 && <p className="text-sm" role="status" data-testid="draining">Sending the {stats.queued} readings still on this device… Keep this page open.</p>}
          {uploadEnded && stats.unsent > 0 && <p className="text-sm" role="status" data-testid="unsent">{stats.unsent} readings still on this device could not be sent and were deleted.</p>}
          {children}
        </>
      )}
    </section>
  );
}
