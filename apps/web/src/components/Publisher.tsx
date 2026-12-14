"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { SessionSummary } from "@kinetics/telemetry";
import { DASH } from "@/lib/format";
import { randomId } from "@/lib/publisher";
import { useAccount } from "@/components/account/AccountProvider";
import { geoErrorText, PhoneTracker } from "@/components/PhoneTracker";

/**
 * Phone location publisher (P01-M04): a minimal foreground web page that sends
 * this device's browser location through the production ingestion API.
 * Adult developer testing only; it never runs in the background.
 *
 * P07-M01: the coach's sign-in creates or joins the session and registers this phone; the phone then
 * sends telemetry with the device credential the server issued for this device in this session only.
 * The credential is kept in memory, never stored. P07-M04: athletes' devices enroll with a code instead
 * (/enroll); this page stays for an adult developer whose coach account is signed in on the phone.
 */

const IDENTITY_KEY = "kinetics.publisher.identity";

interface Identity { deviceId: string; athleteId: string }
interface Fix { lat: number; lon: number; acc: number | null; at: number }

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

const SIGNED_OUT = "Your sign-in has ended. Sign in again, then come back to this page.";

const card = "rounded-2xl border p-4 flex flex-col gap-3";
const cardStyle = { background: "var(--surface)", borderColor: "var(--border)" };
const input = "min-h-11 rounded-xl border px-3 w-full";
const inputStyle = { background: "var(--surface)", borderColor: "var(--border)", color: "var(--text)" };
const primary = "min-h-12 rounded-full px-5 font-semibold w-full disabled:opacity-60";

export function Publisher() {
  const [secure, setSecure] = useState<boolean | null>(null);
  const { can, account, status } = useAccount();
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
  const [endResult, setEndResult] = useState<string | null>(null);

  // Client-only facts (secure context) are read after mount.
  useEffect(() => {
    const t = setTimeout(() => setSecure(window.isSecureContext && "geolocation" in navigator), 0);
    return () => clearTimeout(t);
  }, []);

  const takeOrigin = () => {
    setError(null);
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setOrigin({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, at: p.timestamp });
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
      setMe(id);
      setSession(s);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const endSession = async () => {
    if (!session) return;
    const r = await api("POST", `sessions/${session.id}/end`);
    setEndResult(
      r.status === 200 ? "Session ended. The server now rejects any telemetry for it."
        : r.status === 401 ? SIGNED_OUT
        : r.status === 403 ? "Only a coach or an administrator can end the session."
        : `Could not end the session (${r.status}).`,
    );
  };

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold">Kinetics · Phone publisher</h1>
        <p className="text-sm rounded-xl px-3 py-2 font-semibold" style={{ background: "var(--warn-bg)", color: "var(--warn-fg)" }}>
          ! Adult developer test only — on yourself, outdoors, non-contact. Not for athletes or students.
        </p>
      </header>

      {secure === false && can("coach") && (
        <p role="alert" className={card} style={{ ...cardStyle, color: "var(--down)" }}>
          Location needs a secure (HTTPS) page. Open this page over https:// — see docs/iphone-testing.md.
        </p>
      )}

      {/* #100: the workflow (and its location control) is offered only to a confirmed coach or administrator. */}
      {!session && !account && (
        <p role="status" className={card} style={cardStyle} data-testid="publisher-checking">
          {status === "error" ? "Your account could not be checked: see the message at the top of the page." : "Checking your account…"}
        </p>
      )}

      {!session && account && !can("coach") && (
        <section className={card} style={cardStyle} aria-labelledby="publisher-viewer-title" data-testid="publisher-viewer">
          <h2 id="publisher-viewer-title" className="font-semibold">Publishing needs the coach role</h2>
          <p className="text-sm">
            ⓘ Your role is viewer: you can watch sessions but not create or join one from a phone. Ask an administrator of your organization for the coach role.
          </p>
          <span className="flex flex-wrap gap-2">
            <Link href="/" className="min-h-11 inline-flex items-center rounded-full border px-4 font-semibold no-underline" style={{ borderColor: "var(--border)", color: "var(--text)" }} data-tip="Home: sessions and every area">Home</Link>
            <Link href="/account" className="min-h-11 inline-flex items-center rounded-full border px-4 font-semibold no-underline" style={{ borderColor: "var(--border)", color: "var(--text)" }} data-tip="Account: your name and role">Your account</Link>
          </span>
        </section>
      )}

      {!session && account && can("coach") && (
        <section className={card} style={cardStyle} aria-label="Connect">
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

      {session && me && (
        <PhoneTracker session={session} deviceId={me.deviceId} credential={credential}>
          {endResult && <p className="text-sm" data-testid="end-result">{endResult}</p>}
          <button type="button" className="min-h-11 rounded-full border font-semibold" style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={() => void endSession()} data-tip="End the session on the server: close the session for good; the server then rejects any further telemetry for it">
            End the session on the server
          </button>
        </PhoneTracker>
      )}
    </div>
  );
}
