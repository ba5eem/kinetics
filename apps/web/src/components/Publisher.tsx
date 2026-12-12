"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionSummary } from "@kinetics/telemetry";
import { mpsToMph } from "@kinetics/field";
import { DASH } from "@/lib/format";
import { batch, classifySendFailure, Outbox, positionToSample, randomId } from "@/lib/publisher";
import { useAccount } from "@/components/account/AccountProvider";

/**
 * Phone location publisher (P01-M04): a minimal foreground web page that sends
 * this device's browser location through the production ingestion API.
 * Adult developer testing only; it never runs in the background.
 *
 * P07-M01: the coach's sign-in creates or joins the session and registers this phone; the phone then
 * sends telemetry with the device credential the server issued for this device in this session only.
 * The credential is kept in memory, never stored.
 */

const IDENTITY_KEY = "kinetics.publisher.identity";
const seqKey = (sessionId: string) => `kinetics.publisher.seq.${sessionId}`;

type Phase = "setup" | "ready" | "recording" | "stopped";
interface Identity { deviceId: string; athleteId: string }
interface Fix { lat: number; lon: number; acc: number | null; speed: number | null; heading: number | null; at: number }

function identity(): Identity {
  const raw = localStorage.getItem(IDENTITY_KEY);
  if (raw) {
    try {
      const v = JSON.parse(raw) as Identity;
      if (v.deviceId && v.athleteId) return v;
    } catch { /* regenerate */ }
  }
  const v = { deviceId: randomId("phone"), athleteId: randomId("devtester") };
  localStorage.setItem(IDENTITY_KEY, JSON.stringify(v));
  return v;
}

/** A request to the API at the same origin: with the sign-in cookie, or with the device credential when given. */
async function api<T>(method: "GET" | "POST", path: string, body?: unknown, credential?: string): Promise<{ status: number; data: T | null }> {
  const res = await fetch(`/v1/${path}`, {
    method,
    credentials: credential ? "omit" : "same-origin",
    headers: { ...(credential ? { authorization: `Bearer ${credential}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const text = await res.text();
  let data: T | null = null;
  try { data = text ? (JSON.parse(text) as T) : null; } catch { /* non-JSON */ }
  return { status: res.status, data };
}

function geoErrorText(e: GeolocationPositionError): string {
  if (e.code === e.PERMISSION_DENIED) {
    return "Location permission was denied. On iPhone: Settings → Privacy & Security → Location Services → Safari Websites → “While Using”, then reload this page and allow it.";
  }
  if (e.code === e.POSITION_UNAVAILABLE) return "No location fix is available. Go outdoors with a clear view of the sky.";
  return "Timed out waiting for a location fix. Go outdoors and try again.";
}

const SIGNED_OUT = "Your sign-in has ended. Sign in again, then come back to this page.";

const card = "rounded-2xl border p-4 flex flex-col gap-3";
const cardStyle = { background: "var(--surface)", borderColor: "var(--border)" };
const input = "min-h-11 rounded-xl border px-3 w-full";
const inputStyle = { background: "var(--surface)", borderColor: "var(--border)", color: "var(--text)" };
const primary = "min-h-12 rounded-full px-5 font-semibold w-full disabled:opacity-60";

export function Publisher() {
  const [phase, setPhase] = useState<Phase>("setup");
  const [secure, setSecure] = useState<boolean | null>(null);
  const { can, account } = useAccount();
  const [credential, setCredential] = useState("");
  const [mode, setMode] = useState<"create" | "join">("create");
  const [name, setName] = useState("Developer test (adult, non-contact)");
  const [bearing, setBearing] = useState("0");
  const [origin, setOrigin] = useState<Fix | null>(null);
  const [consent, setConsent] = useState(false);
  const [joinId, setJoinId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<SessionSummary | null>(null);
  const [me, setMe] = useState<Identity | null>(null);
  const [fix, setFix] = useState<Fix | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [stats, setStats] = useState({ taken: 0, sent: 0, queued: 0, rejected: 0, lastSentAt: null as number | null, failing: false });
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

  // Client-only facts (secure context) are read after mount.
  useEffect(() => {
    const t = setTimeout(() => {
      setSecure(window.isSecureContext && "geolocation" in navigator);
      setNow(Date.now());
    }, 0);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearTimeout(t); clearInterval(tick); };
  }, []);

  const takeOrigin = () => {
    setError(null);
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setOrigin({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, speed: null, heading: null, at: p.timestamp });
        setBusy(false);
      },
      (e) => { setError(geoErrorText(e)); setBusy(false); },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30_000 },
    );
  };

  const connect = async () => {
    setError(null);
    if (!can("coach")) return setError("Only a coach or an administrator can create or join a session.");
    setBusy(true);
    try {
      let s: SessionSummary;
      if (mode === "create") {
        const b = Number(bearing);
        if (!origin) throw new Error("Set the field origin from your current location first.");
        if (!(b >= 0 && b < 360)) throw new Error("Bearing must be a number of degrees in [0, 360).");
        if (!consent) throw new Error("Confirm that you are an adult developer testing on yourself.");
        const r = await api<SessionSummary>("POST", "sessions", {
          name: name.trim() || "Developer test",
          synthetic: false,
          purpose: "developer_test",
          adultDeveloperConsent: true,
          field: { originLat: origin.lat, originLon: origin.lon, bearingDeg: b },
        });
        if (r.status === 401) throw new Error(SIGNED_OUT);
        if (r.status !== 201 || !r.data) throw new Error(`Could not create the session (${r.status}).`);
        s = r.data;
      } else {
        const r = await api<{ session: SessionSummary }>("GET", `sessions/${encodeURIComponent(joinId.trim())}`);
        if (r.status === 401) throw new Error(SIGNED_OUT);
        if (r.status !== 200 || !r.data) throw new Error(r.status === 404 ? "No session with that id." : `Could not load the session (${r.status}).`);
        s = r.data.session;
        if (s.synthetic) throw new Error("That is a synthetic session; real devices join developer test sessions only.");
        if (s.endedAt) throw new Error("That session has ended.");
      }
      const id = identity();
      const reg = await api<{ error?: string; credential?: string }>("POST", `sessions/${s.id}/devices`, {
        deviceId: id.deviceId,
        athleteId: id.athleteId,
        athleteLabel: "Developer test device",
        marker: "D",
        capabilities: { position: true, speed: true, heading: true, hr: false, battery: false },
        expectedIntervalS: 1,
        synthetic: false,
      });
      if (reg.status === 401) throw new Error(SIGNED_OUT);
      // 409 for this same browser rejoining is fine: its sequence counter is kept per session. It needs a
      // new credential, which also revokes the one the page had before.
      const rejoin = reg.status === 409 && reg.data?.error === "device_already_registered";
      if (reg.status !== 201 && !rejoin) throw new Error(`Could not register this device (${reg.data?.error ?? reg.status}).`);
      let cred = reg.data?.credential;
      if (rejoin) {
        const again = await api<{ credential?: string }>("POST", `sessions/${s.id}/devices/${encodeURIComponent(id.deviceId)}/credential`);
        cred = again.data?.credential;
      }
      if (!cred) throw new Error("The server did not issue a credential for this device.");
      setCredential(cred);
      seq.current = Number(localStorage.getItem(seqKey(s.id)) ?? "0") || 0;
      setMe(id);
      setSession(s);
      setPhase("ready");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const flush = useCallback(async () => {
    if (sending.current || !session || !me) return;
    const items = outbox.current.peek(100);
    if (items.length === 0) return;
    sending.current = true;
    let status: number | null = null;
    try {
      const r = await api<{ accepted: number }>("POST", "telemetry", batch(session.id, me.deviceId, items), credential);
      status = r.status;
    } catch {
      status = null;
    }
    sending.current = false;
    if (status === 202) {
      outbox.current.ack(items.length);
      setStats((st) => ({ ...st, sent: st.sent + items.length, queued: outbox.current.size, lastSentAt: Date.now(), failing: false }));
      return;
    }
    const outcome = classifySendFailure(status);
    if (outcome === "drop") {
      outbox.current.ack(items.length);
      setStats((st) => ({ ...st, rejected: st.rejected + items.length, queued: outbox.current.size }));
    } else if (outcome === "retry") {
      setStats((st) => ({ ...st, queued: outbox.current.size, failing: true }));
    } else {
      setStopReason(outcome === "stop-unauthorized" ? "The server no longer accepts this device’s credential (it was replaced or revoked)." : "The session has ended or no longer exists.");
      stopWatching();
      setPhase("stopped");
    }
    // stopWatching is stable (refs only).
  }, [session, me, credential]);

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

  function stopWatching() {
    if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
    watchId.current = null;
    void wakeLock.current?.release().catch(() => {});
    wakeLock.current = null;
  }

  const start = () => {
    if (!session) return;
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
        localStorage.setItem(seqKey(session.id), String(seq.current));
        outbox.current.push(s);
        setFix({ lat: p.coords.latitude, lon: p.coords.longitude, acc: s.hAcc ?? null, speed: s.speed ?? null, heading: s.heading ?? null, at: p.timestamp });
        setStats((st) => ({ ...st, taken: st.taken + 1, queued: outbox.current.size }));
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

  const endSession = async () => {
    if (!session) return;
    const r = await api("POST", `sessions/${session.id}/end`);
    setStopReason(
      r.status === 200 ? "Session ended. The server now rejects any telemetry for it."
        : r.status === 401 ? SIGNED_OUT
        : r.status === 403 ? "Only a coach or an administrator can end the session."
        : `Could not end the session (${r.status}).`,
    );
  };

  useEffect(() => () => stopWatching(), []); // stop tracking if the page is left

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold">Kinetics · Phone publisher</h1>
        <p className="text-sm rounded-xl px-3 py-2 font-semibold" style={{ background: "var(--warn-bg)", color: "var(--warn-fg)" }}>
          ! Adult developer test only — on yourself, outdoors, non-contact. Not for athletes or students.
        </p>
      </header>

      {secure === false && (
        <p role="alert" className={card} style={{ ...cardStyle, color: "var(--down)" }}>
          Location needs a secure (HTTPS) page. Open this page over https:// — see docs/iphone-testing.md.
        </p>
      )}

      {phase === "setup" && (
        <section className={card} style={cardStyle} aria-label="Connect">
          {account && !can("coach") && (
            <p role="alert" className="text-sm" style={{ color: "var(--down)" }}>
              ! Your account can view sessions but not create them. Ask an administrator for the coach role.
            </p>
          )}

          <div role="tablist" aria-label="Session" className="flex gap-2">
            {(["create", "join"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                className="min-h-11 flex-1 rounded-full border font-semibold"
                style={mode === m ? { background: "var(--accent)", color: "var(--on-accent)", borderColor: "var(--accent)" } : { borderColor: "var(--border)", color: "var(--text)" }}
                onClick={() => setMode(m)}
                data-tip={m === "create" ? "New test session: create a new developer test session from this phone's location" : "Join session: send this phone's location to an existing developer test session by its id"}
              >
                {m === "create" ? "New test session" : "Join session"}
              </button>
            ))}
          </div>

          {mode === "create" ? (
            <>
              <label className="flex flex-col gap-1 text-sm font-semibold">
                Session name
                <input className={input} style={inputStyle} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
              </label>
              <div className="flex flex-col gap-2 text-sm">
                <span className="font-semibold">Field origin (back-left corner)</span>
                <span style={{ color: "var(--text-2)" }}>Stand at the corner you will treat as the field’s origin, then:</span>
                <button type="button" disabled={busy || secure === false} className="min-h-11 rounded-full border font-semibold" style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={takeOrigin} data-tip={secure === false ? "Use my current location: not available, location needs a secure (HTTPS) page" : "Use my current location: read this phone's position once and use it as the field's back-left corner"}>
                  Use my current location
                </button>
                <span className="num" data-testid="origin">
                  {origin ? `${origin.lat.toFixed(6)}, ${origin.lon.toFixed(6)} · ±${origin.acc === null ? DASH : origin.acc.toFixed(0)} m` : `${DASH} not set`}
                </span>
              </div>
              <label className="flex flex-col gap-1 text-sm font-semibold">
                Field direction (degrees from north along the sideline, 0–359)
                <input inputMode="decimal" className={input} style={inputStyle} value={bearing} onChange={(e) => setBearing(e.target.value)} />
              </label>
              <label className="flex items-start gap-2 text-sm min-h-11" data-tip="Consent: confirm you are an adult developer testing on yourself; required to create the session">
                <input type="checkbox" className="size-5 mt-0.5" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                I am an adult developer, testing on myself only, outdoors and non-contact. My real location will be stored on this
                Kinetics server.
              </label>
            </>
          ) : (
            <label className="flex flex-col gap-1 text-sm font-semibold">
              Session id
              <input className={input} style={inputStyle} value={joinId} placeholder="ses_…" onChange={(e) => setJoinId(e.target.value)} />
            </label>
          )}
          <button type="button" disabled={busy} className={primary} style={{ background: "var(--accent)", color: "var(--on-accent)" }} onClick={() => void connect()} data-tip={mode === "create" ? "Create session and continue: create the developer test session on the server and register this phone as its device" : "Join and continue: load that session and register this phone as a device in it"}>
            {busy ? "Working…" : mode === "create" ? "Create session and continue" : "Join and continue"}
          </button>
          {error && <p role="alert" className="text-sm" style={{ color: "var(--down)" }}>{error}</p>}
        </section>
      )}

      {phase !== "setup" && session && (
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
            <dd className="num" data-testid="counts">{stats.taken} taken · {stats.sent} sent · {stats.queued} queued{stats.rejected ? ` · ${stats.rejected} rejected` : ""}</dd>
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
              <button type="button" className="min-h-11 rounded-full border font-semibold" style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={() => void endSession()} data-tip="End the session on the server: close the session for good; the server then rejects any further telemetry for it">
                End the session on the server
              </button>
            </>
          )}
        </section>
      )}
    </div>
  );
}
