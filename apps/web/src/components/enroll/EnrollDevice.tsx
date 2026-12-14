"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ClaimedCredential, ClaimInput, CodeLookup, PendingClaim, PollResult } from "@kinetics/telemetry";
import { PhoneTracker } from "@/components/PhoneTracker";
import { codeFromHash, describeBrowser, enrollErrorText } from "@/lib/enrollment";
import { fmtTime } from "@/lib/format";
import { SyntheticChip } from "../SyntheticChip";

/**
 * P07-M04: the page a person opens on their own device, without an account (from a QR code or by typing a code).
 * It shows who the code is for and what will be shared; nothing is sent until the person confirms both. The code
 * arrives in the address fragment, which browsers never send to a server, and is removed from the address at once.
 * The device's permission is kept in this page's memory only.
 */

type Step =
  | { s: "code" }
  | { s: "review"; lookup: CodeLookup; code: string }
  | { s: "waiting"; lookup: CodeLookup; pending: PendingClaim; label: string }
  | { s: "enrolled"; claimed: ClaimedCredential }
  | { s: "closed"; message: string };

async function post<T>(path: string, body: unknown): Promise<{ status: number; data: T | null }> {
  const res = await fetch(`/v1/enroll/${path}`, {
    method: "POST",
    credentials: "omit",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const text = await res.text();
  let data: T | null = null;
  try { data = text ? (JSON.parse(text) as T) : null; } catch { /* non-JSON */ }
  return { status: res.status, data };
}

const card = "rounded-2xl border p-4 flex flex-col gap-3";
const cardStyle = { background: "var(--surface)", borderColor: "var(--border)" };
const input = "min-h-11 rounded-xl border px-3 w-full";
const inputStyle = { background: "var(--surface)", borderColor: "var(--border)", color: "var(--text)" };
const primary = "min-h-12 rounded-full px-5 font-semibold w-full disabled:opacity-60";

export function EnrollDevice() {
  const [step, setStep] = useState<Step>({ s: "code" });
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isMe, setIsMe] = useState(false);
  const [choice, setChoice] = useState("");
  const [participant, setParticipant] = useState({ label: "", marker: "" });
  const [agreed, setAgreed] = useState(false);
  const [adult, setAdult] = useState(false);
  const [secure, setSecure] = useState<boolean | null>(null);
  // #153: once a join is sent it cannot be called back from this page. While it is in flight the page says so and
  // offers nothing that would contradict it; every answer is applied only if it belongs to the latest request.
  const [submitting, setSubmitting] = useState(false);
  const generation = useRef(0);
  const inFlight = useRef(false);

  const open = async (raw: string) => {
    if (inFlight.current) return;
    const gen = ++generation.current;
    inFlight.current = true;
    setError(null);
    setBusy(true);
    try {
      const r = await post<CodeLookup>("lookup", { code: raw });
      if (gen !== generation.current) return;
      if (r.status !== 200 || !r.data) return setError(enrollErrorText(r.status, r.data));
      setIsMe(false);
      setChoice("");
      setAgreed(false);
      setAdult(false);
      setStep({ s: "review", lookup: r.data, code: raw });
    } catch {
      if (gen === generation.current) setError("Cannot reach the Kinetics server. Check the connection and try again.");
    } finally {
      inFlight.current = false;
      if (gen === generation.current) setBusy(false);
    }
  };
  /** "Do not join" before anything is sent: a clean code form, and any late answer is ignored. */
  const back = () => {
    if (inFlight.current) return;
    generation.current++;
    setStep({ s: "code" });
    setError(null);
    setIsMe(false);
    setChoice("");
    setAgreed(false);
    setAdult(false);
    setParticipant({ label: "", marker: "" });
  };

  // A code in the address (from the QR code) is read once and removed from the address and history.
  useEffect(() => {
    const t = setTimeout(() => {
      setSecure(window.isSecureContext && "geolocation" in navigator);
      const fromHash = codeFromHash(window.location.hash);
      if (fromHash) {
        history.replaceState(null, "", window.location.pathname);
        setCode(fromHash);
        void open(fromHash);
      }
    }, 0);
    return () => clearTimeout(t);
  }, []);

  // Waiting for the coach: ask every 2 s.
  useEffect(() => {
    if (step.s !== "waiting") return;
    const token = step.pending.token;
    const t = setInterval(async () => {
      try {
        const r = await post<PollResult>("poll", { token });
        const d = r.data;
        if (r.status !== 200 || !d) return setStep({ s: "closed", message: enrollErrorText(r.status, d) });
        if (d.status === "enrolled") setStep({ s: "enrolled", claimed: d });
        else if (d.status === "denied") setStep({ s: "closed", message: "The coach did not approve this device. Nothing was shared." });
        else if (d.status === "expired") setStep({ s: "closed", message: "This join expired before it was completed (not approved in time, or approved but not collected in time, or the session ended). Nothing was shared. Enter the session code again if you still need to join." });
        else if (d.status === "cancelled") setStep({ s: "closed", message: "The coach cancelled this join, or it can no longer go ahead (no current consent, or no longer on the roster). Nothing was shared." });
        else if (d.status === "collected") setStep({ s: "closed", message: "This join was already completed on another page." });
      } catch { /* keep asking */ }
    }, 2000);
    return () => clearInterval(t);
  }, [step]);

  const claim = async (lookup: CodeLookup, claimCode: string) => {
    if (inFlight.current) return;
    const gen = ++generation.current;
    setError(null);
    const body: ClaimInput = {
      code: claimCode,
      identityConfirmed: true,
      disclosureVersion: lookup.disclosure.version,
      disclosureAcknowledged: true,
      adultSelfTest: adult,
      device: {
        clientKind: "browser",
        clientLabel: describeBrowser(navigator.userAgent),
        capabilities: { position: true, speed: true, heading: true, hr: false, battery: false },
        expectedIntervalS: 1,
      },
      ...(lookup.kind === "session_code" && lookup.mode === "roster" ? { athleteId: choice } : {}),
      ...(lookup.kind === "session_code" && lookup.mode === "participants" ? { participant } : {}),
    };
    inFlight.current = true;
    setBusy(true);
    setSubmitting(true);
    try {
      const r = await post<ClaimedCredential | PendingClaim>("claim", body);
      if (gen !== generation.current) return;
      if (r.status === 201 && r.data?.status === "enrolled") return setStep({ s: "enrolled", claimed: r.data });
      if (r.status === 202 && r.data?.status === "pending") {
        const label = lookup.mode === "roster" ? lookup.choices.find((c) => c.athleteId === choice)?.label ?? "" : participant.label;
        return setStep({ s: "waiting", lookup, pending: r.data, label });
      }
      setError(enrollErrorText(r.status, r.data));
    } catch {
      // The request may have reached the server: the outcome is unknown, and is said so, never "nothing was shared".
      if (gen === generation.current)
        setStep({
          s: "closed",
          message: "No answer from the Kinetics server after the join was sent, so it is not known whether this device joined. Ask your coach whether it is in their list of devices; they can remove it if you do not want to join.",
        });
    } finally {
      inFlight.current = false;
      if (gen === generation.current) {
        setBusy(false);
        setSubmitting(false);
      }
    }
  };

  /** Whoever is joining is confirmed and the disclosure agreed (and, for a real participants session, adult). */
  const readyToJoin = (l: CodeLookup) => {
    const who = l.kind === "invite" ? isMe : l.mode === "roster" ? choice !== "" : participant.label.trim() !== "" && participant.marker.trim() !== "";
    const needsAdult = l.mode === "participants" && !l.synthetic;
    return who && agreed && (!needsAdult || adult);
  };
  const submitReview = (e: FormEvent) => {
    e.preventDefault();
    if (step.s === "review" && readyToJoin(step.lookup)) void claim(step.lookup, step.code);
  };

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold">Kinetics · Join a session</h1>
        <p className="text-sm" style={{ color: "var(--text-2)" }}>For the device you will carry during this session.</p>
      </header>

      {step.s === "code" && (
        <form
          className={card}
          style={cardStyle}
          aria-label="Enter a code"
          onSubmit={(e) => {
            e.preventDefault();
            void open(code);
          }}
        >
          <label className="flex flex-col gap-1 text-sm font-semibold">
            Code from your coach
            <input
              className={input + " num text-2xl tracking-widest uppercase"}
              style={inputStyle}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoComplete="one-time-code"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={20}
              placeholder="ABCD-EFGH"
              required
            />
          </label>
          <button type="submit" disabled={busy} className={primary} style={{ background: "var(--accent)", color: "var(--on-accent)" }} data-tip="Continue: check the code and show who it is for and what will be shared; nothing is shared yet">
            {busy ? "Checking…" : "Continue"}
          </button>
          {error && <p role="alert" className="text-sm" style={{ color: "var(--down)" }}>{error}</p>}
        </form>
      )}

      {step.s === "review" && (() => {
        const l = step.lookup;
        const needsAdult = l.mode === "participants" && !l.synthetic;
        const ready = readyToJoin(l);
        return (
          <form
            className="flex flex-col gap-4"
            aria-label="Confirm and join"
            onSubmit={submitReview}
          >
            <fieldset disabled={submitting} className="contents">
            <section className={card} style={cardStyle} aria-labelledby="enroll-session">
              <h2 id="enroll-session" className="font-semibold flex flex-wrap items-center gap-2">
                {l.sessionName}
                {l.synthetic && <SyntheticChip />}
              </h2>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                <dt style={{ color: "var(--text-2)" }}>Organization</dt>
                <dd data-testid="enroll-org">{l.organization}</dd>
                {l.teamName && (<><dt style={{ color: "var(--text-2)" }}>Team</dt><dd>{l.teamName}</dd></>)}
                <dt style={{ color: "var(--text-2)" }}>Code works until</dt>
                <dd className="num">{fmtTime(l.expiresAt)}</dd>
              </dl>
              <p className="text-xs" style={{ color: "var(--text-2)" }}>If you do not recognise this organization or session, stop here and ask your coach.</p>
            </section>

            <section className={card} style={cardStyle} aria-labelledby="enroll-who">
              <h2 id="enroll-who" className="font-semibold">Who is joining</h2>
              {l.kind === "invite" && l.invitee && (
                <>
                  <p data-testid="enroll-invitee">This invitation is for <b>{l.invitee.label}</b> <span className="num">({l.invitee.marker})</span> only.</p>
                  <label className="flex items-start gap-2 text-sm min-h-11" data-tip="Confirm who you are: this device will be recorded as this person's">
                    <input type="checkbox" className="size-5 mt-0.5" checked={isMe} onChange={(e) => setIsMe(e.target.checked)} />
                    I am {l.invitee.label}, and this is the device I will carry.
                  </label>
                </>
              )}
              {l.kind === "session_code" && l.mode === "roster" && (
                l.choices.length === 0 ? (
                  <p className="text-sm">Nobody can join with this code right now (everyone is already in, or no consent is on record). Ask your coach.</p>
                ) : (
                  <fieldset className="flex flex-col gap-1">
                    <legend className="text-sm mb-1">Choose your name. Your coach will check the number shown next before you join.</legend>
                    {l.choices.map((c) => (
                      <label key={c.athleteId} className="flex items-center gap-2 min-h-11 rounded-xl border px-3" style={{ borderColor: choice === c.athleteId ? "var(--accent)" : "var(--border)" }}>
                        <input type="radio" name="enroll-choice" className="size-5" checked={choice === c.athleteId} onChange={() => setChoice(c.athleteId)} />
                        {c.label}{c.jersey ? <span className="num" style={{ color: "var(--text-2)" }}> #{c.jersey}</span> : null}
                      </label>
                    ))}
                  </fieldset>
                )
              )}
              {l.kind === "session_code" && l.mode === "participants" && (
                <div className="flex gap-2">
                  <label className="flex flex-col gap-1 text-sm font-semibold flex-1">
                    Your name on the field
                    <input className={input} style={inputStyle} maxLength={60} value={participant.label} onChange={(e) => setParticipant({ ...participant, label: e.target.value })} />
                  </label>
                  <label className="flex flex-col gap-1 text-sm font-semibold w-24">
                    Marker
                    <input className={input} style={inputStyle} maxLength={3} value={participant.marker} onChange={(e) => setParticipant({ ...participant, marker: e.target.value })} />
                  </label>
                </div>
              )}
            </section>

            <section className={card} style={cardStyle} aria-labelledby="enroll-disclosure" data-testid="enroll-disclosure">
              <h2 id="enroll-disclosure" className="font-semibold">{l.disclosure.title}</h2>
              <ul className="list-disc pl-5 text-sm flex flex-col gap-1">
                {l.disclosure.items.map((t) => <li key={t}>{t}</li>)}
              </ul>
              {l.synthetic && (
                <p className="text-sm rounded-xl px-3 py-2" style={{ background: "var(--warn-bg)", color: "var(--warn-fg)" }}>
                  ! This is a synthetic demonstration session. This page will not send this device’s location: its data comes from
                  simulated (phantom) devices.
                </p>
              )}
              <p className="text-xs num" style={{ color: "var(--text-2)" }}>Version {l.disclosure.version}</p>
              <label className="flex items-start gap-2 text-sm min-h-11" data-tip="Agree: required to join; tracking happens only during this session">
                <input type="checkbox" className="size-5 mt-0.5" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                I have read what this device will share, and I agree to it for this session.
              </label>
              {needsAdult && (
                <label className="flex items-start gap-2 text-sm min-h-11" data-tip="Adult self-test: this session is a developer test for adults testing on themselves">
                  <input type="checkbox" className="size-5 mt-0.5" checked={adult} onChange={(e) => setAdult(e.target.checked)} />
                  I am an adult, testing on myself only, outdoors and non-contact.
                </label>
              )}
            </section>

            <button type="submit" disabled={busy || !ready} className={primary} style={{ background: "var(--accent)", color: "var(--on-accent)" }} data-tip={ready ? "Join: enroll this device in the session" : "Join: confirm who you are and agree to what will be shared first"}>
              {busy ? "Joining…" : l.kind === "invite" ? "Join this session" : "Ask to join"}
            </button>
            {!submitting && (
              <button type="button" className="min-h-11 rounded-full border font-semibold" style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={back} data-testid="enroll-do-not-join" data-tip="Do not join: go back; nothing has been shared">
                Do not join
              </button>
            )}
            </fieldset>
            {submitting && (
              <p role="status" className="text-sm rounded-xl px-3 py-2" style={{ background: "var(--warn-bg)", color: "var(--warn-fg)" }} data-testid="enroll-submitting">
                Your join has been sent and cannot be called back from this page. Wait for the answer. If you no longer want to join, tell your coach: they can remove this device.
              </p>
            )}
            {error && <p role="alert" className="text-sm" style={{ color: "var(--down)" }}>{error}</p>}
          </form>
        );
      })()}

      {step.s === "waiting" && (
        <section className={card} style={cardStyle} aria-label="Waiting for your coach">
          <p className="font-semibold">Show this number to your coach</p>
          <p className="num text-6xl font-bold tracking-widest text-center" data-testid="enroll-match" aria-label={`Number ${step.pending.matchCode.split("").join(" ")}`}>{step.pending.matchCode}</p>
          <p className="text-sm" aria-live="polite">Waiting for your coach to approve {step.label}… This page checks every few seconds; keep it open.</p>
          <p className="text-xs" style={{ color: "var(--text-2)" }}>Your coach must see the same number. If they do not approve by {fmtTime(step.pending.expiresAt)}, nothing is shared.</p>
        </section>
      )}

      {step.s === "enrolled" && (
        <>
          <section className={card} style={cardStyle} aria-label="Joined" data-testid="enroll-done">
            <p className="text-lg font-bold" style={{ color: "var(--up)" }}>✓ Joined as {step.claimed.label} <span className="num">({step.claimed.marker})</span></p>
            <p className="text-sm">Session: {step.claimed.sessionName}{step.claimed.synthetic && <> <SyntheticChip /></>}</p>
            <p className="text-sm num">This device may send until {fmtTime(step.claimed.expiresAt)}, or until the session ends.</p>
            {step.claimed.synthetic && (
              <p className="text-sm" data-testid="enroll-synthetic-note">
                This is a synthetic demonstration session, so this page does not send this device’s location. You can close it.
              </p>
            )}
          </section>
          {!step.claimed.synthetic && (
            <>
              {secure === false && (
                <p role="alert" className={card} style={{ ...cardStyle, color: "var(--down)" }}>
                  Location needs a secure (HTTPS) page. Open this page over https:// — see docs/iphone-testing.md.
                </p>
              )}
              <PhoneTracker session={{ id: step.claimed.sessionId, name: step.claimed.sessionName }} deviceId={step.claimed.deviceId} credential={step.claimed.credential} />
            </>
          )}
        </>
      )}

      {step.s === "closed" && (
        <section className={card} style={cardStyle} aria-label="Not joined">
          <p role="status">{step.message}</p>
          <button type="button" className="min-h-11 rounded-full border font-semibold" style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={() => setStep({ s: "code" })} data-tip="Enter a code: start again with a code from your coach">
            Enter a code
          </button>
        </section>
      )}
    </div>
  );
}
