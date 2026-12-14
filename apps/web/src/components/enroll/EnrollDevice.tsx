"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ClaimedCredential, ClaimInput, CodeLookup, PendingClaim, PollResult } from "@kinetics/telemetry";
import { PhoneTracker } from "@/components/PhoneTracker";
import { MAX_POLL_FAILURES, choiceLabels, codeFromHash, describeBrowser, enrollErrorText, pollDelayMs } from "@/lib/enrollment";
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

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<{ status: number; data: T | null }> {
  const res = await fetch(`/v1/enroll/${path}`, {
    signal,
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
  const claiming = useRef(false);
  // #155: the waiting page's connection to the server: failed checks in a row, and whether it stopped checking.
  const [poll, setPoll] = useState({ failures: 0, gaveUp: false });
  const [pollRun, setPollRun] = useState(0);
  const pollNow = useRef(false);
  // #157: a code opened (QR or link) while this page has joined, is waiting, or is sending a join: never switched
  // silently; the person chooses.
  const [incoming, setIncoming] = useState<string | null>(null);

  /** #158: forget everything about the person who was joining (a shared phone must not carry it to another join). */
  const resetPerson = () => {
    setIsMe(false);
    setChoice("");
    setAgreed(false);
    setAdult(false);
    setParticipant({ label: "", marker: "" });
  };

  const open = async (raw: string) => {
    if (claiming.current) return;
    // A newer code supersedes an older lookup still on its way: its answer is ignored (#157).
    const gen = ++generation.current;
    setError(null);
    setBusy(true);
    try {
      const r = await post<CodeLookup>("lookup", { code: raw });
      if (gen !== generation.current) return;
      if (r.status !== 200 || !r.data) return setError(enrollErrorText(r.status, r.data));
      // A review always starts empty: nobody's name, marker, choice or agreement carries over (#158).
      resetPerson();
      setCode("");
      setStep({ s: "review", lookup: r.data, code: raw });
    } catch {
      if (gen === generation.current) setError("Cannot reach the Kinetics server. Check the connection and try again.");
    } finally {
      if (gen === generation.current) setBusy(false);
    }
  };
  /** Back to an empty code form (#158): "Do not join", or starting again after a join ended. Late answers are ignored. */
  const restart = () => {
    if (claiming.current) return;
    generation.current++;
    setStep({ s: "code" });
    setError(null);
    setBusy(false);
    setCode("");
    resetPerson();
  };
  /** A new code from the address: reviewed at once, unless a join is joined, waiting or being sent (#157). */
  const incomingCode = (next: string) => {
    if (claiming.current || step.s === "waiting" || step.s === "enrolled") return setIncoming(next);
    switchTo(next);
  };
  const switchTo = (next: string) => {
    setIncoming(null);
    generation.current++;
    resetPerson();
    setError(null);
    setStep({ s: "code" });
    setCode(next);
    void open(next);
  };
  const onIncoming = useRef(incomingCode);
  useEffect(() => {
    onIncoming.current = incomingCode;
  });

  // A code in the address (from the QR code) is read and removed from the address and history at once: on the first
  // load, and again whenever the address's fragment changes in this tab (a second QR code, a link, back/forward; #157).
  useEffect(() => {
    const read = () => {
      const fromHash = codeFromHash(window.location.hash);
      if (!fromHash) return;
      history.replaceState(history.state, "", window.location.pathname + window.location.search);
      onIncoming.current(fromHash);
    };
    const t = setTimeout(() => {
      setSecure(window.isSecureContext && "geolocation" in navigator);
      read();
    }, 0);
    window.addEventListener("hashchange", read);
    window.addEventListener("popstate", read);
    return () => {
      clearTimeout(t);
      window.removeEventListener("hashchange", read);
      window.removeEventListener("popstate", read);
    };
  }, []);

  // Waiting for the coach (#155): one check at a time, the next scheduled only after the previous answer; nothing
  // late is applied once the page has moved on (joined, closed, another request, or left). A lost connection is
  // retried with a growing wait and shown; after MAX_POLL_FAILURES in a row the page stops and offers to check again.
  useEffect(() => {
    if (step.s !== "waiting") return;
    const token = step.pending.token;
    const ac = new AbortController();
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const settle = (next: Step) => {
      cancelled = true;
      // The person who was waiting is forgotten once the join ends without them (#158).
      if (next.s === "closed") resetPerson();
      setStep(next);
    };
    const check = async () => {
      let r: { status: number; data: PollResult | null } | null = null;
      try {
        r = await post<PollResult>("poll", { token }, ac.signal);
      } catch {
        r = null;
      }
      if (cancelled) return;
      if (r === null || r.status >= 500 || r.status === 429) {
        failures++;
        const gaveUp = failures >= MAX_POLL_FAILURES;
        setPoll({ failures, gaveUp });
        if (!gaveUp) timer = setTimeout(check, pollDelayMs(failures));
        return;
      }
      if (failures) setPoll({ failures: 0, gaveUp: false });
      failures = 0;
      const d = r.data;
      if (r.status !== 200 || !d) return settle({ s: "closed", message: enrollErrorText(r.status, d) });
      if (d.status === "enrolled") return settle({ s: "enrolled", claimed: d });
      if (d.status === "denied") return settle({ s: "closed", message: "The coach did not approve this device. Nothing was shared." });
      if (d.status === "expired") return settle({ s: "closed", message: "This join expired before it was completed (not approved in time, or approved but not collected in time, or the session ended). Nothing was shared. Enter the session code again if you still need to join." });
      if (d.status === "cancelled") return settle({ s: "closed", message: "The coach cancelled this join, or it can no longer go ahead (no current consent, or no longer on the roster). Nothing was shared." });
      if (d.status === "collected") return settle({ s: "closed", message: "This join was already completed on another page." });
      timer = setTimeout(check, pollDelayMs(0));
    };
    const first = pollNow.current;
    pollNow.current = false;
    timer = setTimeout(check, first ? 0 : pollDelayMs(0));
    return () => {
      cancelled = true;
      clearTimeout(timer);
      ac.abort();
    };
  }, [step, pollRun]);

  const claim = async (lookup: CodeLookup, claimCode: string) => {
    if (claiming.current) return;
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
    claiming.current = true;
    setBusy(true);
    setSubmitting(true);
    try {
      const r = await post<ClaimedCredential | PendingClaim>("claim", body);
      if (gen !== generation.current) return;
      if (r.status === 201 && r.data?.status === "enrolled") return setStep({ s: "enrolled", claimed: r.data });
      if (r.status === 202 && r.data?.status === "pending") {
        // #159: the waiting screen names the reviewed entry as it was chosen, with its number (or marker).
        const label = lookup.mode === "roster" ? choiceLabels(lookup.choices).get(choice)?.text ?? "" : `${participant.label.trim()} (${participant.marker.trim()})`;
        setPoll({ failures: 0, gaveUp: false });
        return setStep({ s: "waiting", lookup, pending: r.data, label });
      }
      setError(enrollErrorText(r.status, r.data));
    } catch {
      // The request may have reached the server: the outcome is unknown, and is said so, never "nothing was shared".
      if (gen === generation.current) {
        resetPerson();
        setStep({
          s: "closed",
          message: "No answer from the Kinetics server after the join was sent, so it is not known whether this device joined. Ask your coach whether it is in their list of devices; they can remove it if you do not want to join.",
        });
      }
    } finally {
      claiming.current = false;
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

      {incoming !== null && (
        <section className={card} style={{ ...cardStyle, borderColor: "var(--accent)" }} aria-label="Another code was opened" data-testid="enroll-incoming">
          <p className="font-semibold">Another code was opened on this page.</p>
          <p className="text-sm">
            {submitting
              ? "A join is being sent from this page; wait for its answer first."
              : step.s === "enrolled"
                ? `This device has joined ${step.claimed.sessionName} as ${step.claimed.label} (${step.claimed.marker})${step.claimed.synthetic ? "" : " and may be sending its location"}. Reviewing the new code stops this page from sending for that session; your coach can also remove this device.`
                : step.s === "waiting"
                  ? `A join for ${step.label} is waiting for your coach. Reviewing the new code leaves it: it is not collected here, and expires unless your coach approves it.`
                  : "Review the new code?"}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={submitting} className="min-h-11 rounded-full px-4 font-semibold disabled:opacity-60" style={{ background: "var(--accent)", color: "var(--on-accent)" }} onClick={() => switchTo(incoming)} data-tip="Review the new code: leave this join and check who the new code is for">
              Review the new code
            </button>
            <button type="button" className="min-h-11 rounded-full border px-4 font-semibold" style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={() => setIncoming(null)} data-tip="Keep this one: ignore the new code">
              Keep this one
            </button>
          </div>
        </section>
      )}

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
              data-tip="Code from your coach: type the 8-character code shown on your coach's screen; dashes and letter case do not matter"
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
                    {(() => {
                      // #159: name and number together are each choice's text and accessible name.
                      const labels = choiceLabels(l.choices);
                      return (
                        <>
                          {l.choices.map((c) => (
                            <label key={c.athleteId} className="flex items-center gap-2 min-h-11 rounded-xl border px-3" style={{ borderColor: choice === c.athleteId ? "var(--accent)" : "var(--border)" }} data-testid="enroll-choice" data-tip="Choose your name: select your entry on the roster; your coach checks the confirmation number before approving">
                              <input type="radio" name="enroll-choice" className="size-5" checked={choice === c.athleteId} onChange={() => setChoice(c.athleteId)} />
                              {labels.get(c.athleteId)!.text}
                            </label>
                          ))}
                          {[...labels.values()].some((v) => v.ambiguous) && (
                            <p className="text-sm rounded-xl px-3 py-2" style={{ background: "var(--warn-bg)", color: "var(--warn-fg)" }} data-testid="enroll-ambiguous">
                              ! Some entries have the same name and number, so this page cannot tell them apart. Ask your coach which entry is
                              yours before choosing. Your coach sees which roster entry you chose and checks it with you before approving.
                            </p>
                          )}
                        </>
                      );
                    })()}
                  </fieldset>
                )
              )}
              {l.kind === "session_code" && l.mode === "participants" && (
                <div className="flex gap-2">
                  <label className="flex flex-col gap-1 text-sm font-semibold flex-1">
                    Your name on the field
                    <input className={input} style={inputStyle} maxLength={60} value={participant.label} onChange={(e) => setParticipant({ ...participant, label: e.target.value })} data-tip="Your name on the field: how your device is labelled during this session (up to 60 characters)" />
                  </label>
                  <label className="flex flex-col gap-1 text-sm font-semibold w-24">
                    Marker
                    <input className={input} style={inputStyle} maxLength={3} value={participant.marker} onChange={(e) => setParticipant({ ...participant, marker: e.target.value })} data-tip="Marker: 1–3 characters drawn on your dot on the field" />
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
              <button type="button" className="min-h-11 rounded-full border font-semibold" style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={restart} data-testid="enroll-do-not-join" data-tip="Do not join: go back; nothing has been shared">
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
          <p className="text-sm" data-testid="enroll-waiting-who">Joining as <b>{step.label}</b> · {step.lookup.sessionName}</p>
          <p className="text-sm" aria-live="polite">Waiting for your coach to approve {step.label}… This page checks every few seconds; keep it open.</p>
          {poll.failures > 0 && !poll.gaveUp && (
            <p role="status" className="text-sm rounded-xl px-3 py-2" style={{ background: "var(--warn-bg)", color: "var(--warn-fg)" }} data-testid="enroll-offline">
              ! No connection to the Kinetics server. Trying again ({poll.failures} of {MAX_POLL_FAILURES})…
            </p>
          )}
          {poll.gaveUp && (
            <div role="alert" className="flex flex-col gap-2 text-sm" data-testid="enroll-offline">
              <p>! Still no connection to the Kinetics server, so this page has stopped checking. Your join may still be approved: check again when you are back online, before {fmtTime(step.pending.expiresAt)}.</p>
              <button type="button" className="min-h-11 rounded-full border font-semibold" style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={() => { pollNow.current = true; setPoll({ failures: 0, gaveUp: false }); setPollRun((n) => n + 1); }} data-tip="Check again: ask the server whether your coach has approved">
                Check again
              </button>
            </div>
          )}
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
          <button type="button" className="min-h-11 rounded-full border font-semibold" style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={restart} data-tip="Enter a code: start again with a code from your coach">
            Enter a code
          </button>
        </section>
      )}
    </div>
  );
}
