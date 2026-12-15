"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import {
  CODE_TTL_MINUTES,
  type ConsentRecord,
  type CreatedEnrollment,
  type Enrollment,
  type EnrollmentHistoryPage,
  type EnrollmentRosterAthlete,
  type SessionEnrollmentView,
} from "@kinetics/telemetry";
import { cancelRequest, createEnrollment, decideRequest, recordConsent, removeDevice, revokeEnrollment, withdrawConsent } from "@/app/sessions/enroll-actions";
import { CoachOnly, useCanEdit } from "@/components/account/CoachOnly";
import { getJson } from "@/lib/api";
import { CREDENTIAL_LABEL, ENROLLMENT_STATUS_LABEL, METHOD_LABEL, SnapshotGate, consentRecordedText, consentText, enrollmentLoadError, rosterDeviceText, timeLeft } from "@/lib/enrollment";
import { fmtTime } from "@/lib/format";
import { athleteName, rosterLabels } from "@/lib/teams";
import { Card, ErrorText, Field, fieldStyle, inputCls, primaryCls, secondaryCls } from "../lab/ui";
import { SyntheticChip } from "../SyntheticChip";
import { ConfirmButton } from "../teams/ConfirmButton";
import { QrCode } from "./QrCode";

/**
 * P07-M04: the coach's view of who may join a session and how each device joined. Invitations (QR code and
 * 8-character code, one person, single use), session codes (6 characters; every join is approved here by
 * matching a 4-digit number), consent records, and every device with its permission. Codes are shown once:
 * they are not stored and cannot be shown again after this page is left.
 */

type Ttl = (typeof CODE_TTL_MINUTES)[number];
const GIVERS = [{ v: "parent_guardian", label: "Parent or guardian" }, { v: "athlete", label: "Athlete" }] as const;
const METHODS = [{ v: "paper_form", label: "Paper form" }, { v: "in_person", label: "In person" }, { v: "electronic", label: "Electronic form" }] as const;
const today = () => new Date().toISOString().slice(0, 10);
const jersey = (j: string | null) => (j ? ` #${j}` : "");

/**
 * The consent form for one athlete. #149: it is keyed by athlete (a new athlete gets a new, empty form), its
 * answer is bound to the athlete it was submitted for, and it tells the parent whether it holds unsaved input or
 * a save in flight, so switching athletes discards a draft only when the coach says so.
 */
function ConsentForm({ athlete, onDone, onState }: {
  athlete: EnrollmentRosterAthlete;
  onDone: (athleteId: string, msg: string | null, error?: string) => void;
  onState: (s: { dirty: boolean; saving: boolean }) => void;
}) {
  const [initial] = useState(() => ({ givenBy: "parent_guardian", method: athlete.synthetic ? "synthetic" : "paper_form", givenOn: today(), expiresOn: "", note: "" }));
  const [f, setF] = useState(initial);
  const [pending, run] = useTransition();
  // Audit #150: records this period overlaps; the coach replaces them deliberately or changes the dates.
  const [overlaps, setOverlaps] = useState<ConsentRecord[] | null>(null);
  const idp = `consent-${athlete.athleteId}`;
  const dirty = JSON.stringify(f) !== JSON.stringify(initial);
  useEffect(() => onState({ dirty, saving: pending }), [dirty, pending, onState]);
  useEffect(() => () => onState({ dirty: false, saving: false }), [onState]);
  const who = `${athlete.displayName}${jersey(athlete.jersey)}`;
  return (
    <form
      className="flex flex-wrap items-end gap-3 rounded-xl border p-3"
      style={{ borderColor: "var(--border)" }}
      aria-label={`Record consent for ${who}`}
      data-testid="consent-form"
      data-athlete={athlete.athleteId}
      onSubmit={(e) => {
        e.preventDefault();
        const id = athlete.athleteId;
        const supersede = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "supersede";
        run(async () => {
          try {
            const r = await recordConsent(id, {
              givenBy: f.givenBy as "athlete" | "parent_guardian", method: f.method as "synthetic", givenOn: f.givenOn,
              expiresOn: f.expiresOn || null, note: f.note.trim() || null, supersede,
            });
            if (!r.ok && r.code === "consent_overlaps" && Array.isArray(r.current)) return setOverlaps(r.current as ConsentRecord[]);
            setOverlaps(null);
            // Audit #162: say what was stored (current, scheduled or already expired), not only that it was.
            onDone(id, r.ok ? consentRecordedText(r.data, who) : null, r.ok ? undefined : `Consent for ${who} was not saved: ${r.error}`);
          } catch {
            onDone(id, null, `No answer while saving consent for ${who}, so it is not known whether it was saved. The table shows what is on record now.`);
          }
        });
      }}
    >
      <Field label="Given by" htmlFor={`${idp}-by`} className="w-44">
        <select id={`${idp}-by`} className={inputCls} style={fieldStyle} value={f.givenBy} onChange={(e) => setF({ ...f, givenBy: e.target.value })} data-tip="Given by: who gave consent (a parent or guardian for a minor)">
          {GIVERS.map((g) => <option key={g.v} value={g.v}>{g.label}</option>)}
        </select>
      </Field>
      <Field label="How" htmlFor={`${idp}-how`} className="w-48" hint={athlete.synthetic ? "Synthetic athletes: synthetic only" : undefined}>
        <select id={`${idp}-how`} className={inputCls} style={fieldStyle} value={f.method} disabled={athlete.synthetic} onChange={(e) => setF({ ...f, method: e.target.value })} data-tip="How: how consent was given; the form itself stays with the school">
          {athlete.synthetic ? <option value="synthetic">Synthetic (demonstration)</option> : METHODS.map((m) => <option key={m.v} value={m.v}>{m.label}</option>)}
        </select>
      </Field>
      <Field label="Given on" htmlFor={`${idp}-on`} className="w-40">
        <input id={`${idp}-on`} type="date" required className={inputCls} style={fieldStyle} value={f.givenOn} onChange={(e) => { setOverlaps(null); setF({ ...f, givenOn: e.target.value }); }} data-tip="Given on: the UTC calendar date when consent took effect" />
      </Field>
      <Field label="Last day (optional)" htmlFor={`${idp}-until`} className="w-40" hint="UTC date; blank = until withdrawn">
        <input id={`${idp}-until`} type="date" className={inputCls} style={fieldStyle} value={f.expiresOn} onChange={(e) => { setOverlaps(null); setF({ ...f, expiresOn: e.target.value }); }} data-tip="Last day: optional UTC date when consent ends; leave blank for consent that lasts until withdrawn" />
      </Field>
      <Field label="Note (optional)" htmlFor={`${idp}-note`} className="w-56">
        <input id={`${idp}-note`} maxLength={300} className={inputCls} style={fieldStyle} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. form filed with the athletic office" data-tip="Note: optional reference such as where the signed form is filed (up to 300 characters)" />
      </Field>
      <div className="flex flex-wrap items-center gap-2 mb-0.5">
        <span className="text-sm font-semibold" data-testid="consent-for">For {who}</span>
        <button type="submit" disabled={pending} className={primaryCls} style={{ background: "var(--accent)", color: "var(--on-accent)" }} data-tip={`Save consent: record that consent was given for ${who}, by whom and how`}>{pending ? "Saving…" : "Save consent"}</button>
        <button type="button" disabled={pending} className={secondaryCls} style={{ borderColor: "var(--border)" }} onClick={() => onDone(athlete.athleteId, null)} data-tip="Cancel: close this form without saving">Cancel</button>
      </div>
      {overlaps && (
        <div role="alert" className="w-full flex flex-col gap-1 text-sm" data-testid="consent-overlaps">
          <p>This period overlaps consent already on record for {who}:</p>
          <ul className="list-disc pl-5">
            {overlaps.map((o) => (
              <li key={o.id} className="num">from {o.givenOn}{o.expiresOn ? ` to ${o.expiresOn}` : " until withdrawn"} · recorded {o.recordedAt.slice(0, 10)}{o.current ? " · current" : ""}</li>
            ))}
          </ul>
          <p style={{ color: "var(--text-2)" }}>Change the dates so they do not overlap (a renewal starts the day after the current record ends), or replace these records with this one.</p>
          <button type="submit" value="supersede" disabled={pending} className={secondaryCls + " self-start"} style={{ borderColor: "var(--down)", color: "var(--down)" }} data-tip="Replace: record this consent and mark the overlapping records as replaced by it; their history stays">
            Replace {overlaps.length === 1 ? "that record" : `those ${overlaps.length} records`}
          </button>
        </div>
      )}
    </form>
  );
}

export function EnrollmentView({ sessionId }: { sessionId: string }) {
  const canEdit = useCanEdit();
  // #163: the snapshot shown is tagged with its session (an answer for a session left behind is never shown) and
  // passes the gate (only the newest read, never one started before the last change finished).
  const [snap, setSnap] = useState<{ sessionId: string; view: SessionEnrollmentView; at: number } | null>(null);
  const view = snap?.sessionId === sessionId ? snap.view : null;
  const [error, setError] = useState<string | null>(null);
  // A failed refresh, kept apart from the result of an action and cleared by the next successful one.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [shown, setShown] = useState<{ created: CreatedEnrollment; who: string } | null>(null);
  const [ttl, setTtl] = useState<Ttl>(15);
  const [participant, setParticipant] = useState({ label: "", marker: "" });
  const [consentFor, setConsentFor] = useState<string | null>(null);
  const consentState = useRef({ dirty: false, saving: false });
  const onConsentState = useCallback((st: { dirty: boolean; saving: boolean }) => {
    consentState.current = st;
  }, []);
  const [origin, setOrigin] = useState("");
  const [now, setNow] = useState(0);
  const [pending, run] = useTransition();
  const gate = useRef<{ sessionId: string; gate: SnapshotGate } | null>(null);
  // Audit #160: older codes, a page at a time (the summary carries the newest page and the total).
  const [olderCodes, setOlderCodes] = useState<{ items: Enrollment[]; next: string | null } | null>(null);
  // Audit #162: an athlete's consent records, shown on request.
  const [records, setRecords] = useState<{ athleteId: string; consents: ConsentRecord[] | null; error?: string } | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (gate.current?.sessionId !== sessionId) gate.current = { sessionId, gate: new SnapshotGate() };
      const g = gate.current.gate;
      const n = g.begin();
      try {
        const v = await getJson<SessionEnrollmentView>(`/v1/sessions/${encodeURIComponent(sessionId)}/enrollment`, signal);
        if (signal?.aborted || gate.current?.gate !== g || !g.accept(n)) return;
        setSnap({ sessionId, view: v, at: Date.now() });
        setLoadError(null);
      } catch (e) {
        if (signal?.aborted || gate.current?.gate !== g || !g.current(n)) return;
        setLoadError(enrollmentLoadError((e as Error).message));
      }
    },
    [sessionId],
  );
  /** After a change: reads started before it finished may describe the state before it, so they are ignored. */
  const reload = useCallback(() => {
    gate.current?.gate.changed();
    return load();
  }, [load]);
  useEffect(() => {
    const ac = new AbortController();
    const first = setTimeout(() => void load(ac.signal), 0);
    // Joins arrive from phones: look again every 3 s while this page is in front, and at once when it comes back.
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void load(ac.signal);
    }, 3000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load(ac.signal);
    };
    document.addEventListener("visibilitychange", onVisible);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const o = setTimeout(() => { setOrigin(window.location.origin); setNow(Date.now()); }, 0);
    return () => { ac.abort(); clearTimeout(first); clearInterval(t); clearInterval(tick); clearTimeout(o); document.removeEventListener("visibilitychange", onVisible); };
  }, [load]);

  if (!view) {
    return (
      <main className="p-6 flex flex-col gap-3 items-start min-w-0 [overflow-wrap:anywhere]">
        {loadError ? <ErrorText>{loadError}</ErrorText> : <p>Loading enrollment…</p>}
        {loadError && <Link href={`/sessions/${encodeURIComponent(sessionId)}`} className="min-h-11 inline-flex items-center" data-tip="Back to the session: its live view">Back to the session</Link>}
      </main>
    );
  }

  // #149: switching the consent form to another athlete never carries the draft over; a draft with input is
  // dropped only when the coach confirms, and not while it is being saved.
  const openConsent = (athleteId: string) => {
    const cur = consentFor ? view.roster.find((x) => x.athleteId === consentFor) : undefined;
    if (cur) {
      const who = `${cur.displayName}${jersey(cur.jersey)}`;
      if (consentState.current.saving) return setError(`Consent for ${who} is being saved; wait for it to finish first.`);
      if (consentState.current.dirty && !window.confirm(`Discard the consent you started entering for ${who}? Nothing is saved for them.`)) return;
    }
    setConsentFor(athleteId);
  };
  const act = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, done?: string) =>
    run(async () => {
      setError(null);
      setStatus(null);
      const r = await fn();
      if (!r.ok) {
        setError(r.error);
        await reload();
        return;
      }
      await reload();
      if (done) setStatus(done);
    });
  const create = (input: Parameters<typeof createEnrollment>[1], who: string) =>
    run(async () => {
      setError(null);
      setStatus(null);
      const r = await createEnrollment(sessionId, input);
      if (!r.ok) return setError(r.error);
      setShown({ created: r.data, who });
      await reload();
    });

  const nameOf = (athleteId: string | null, fallback: string | null) => {
    const a = athleteId ? view.roster.find((x) => x.athleteId === athleteId) : undefined;
    return a ? `${a.displayName}${jersey(a.jersey)}` : fallback ?? "—";
  };
  // #159: a request names the roster entry the person chose, with its number; same-name, same-number athletes get the
  // coach-only distinction (positions, school-ID tail) and a reminder to check it with the person.
  const rosterText = rosterLabels(view.roster);
  const requestWho = (r: { athleteId: string | null; label: string; marker: string }) => {
    const a = r.athleteId ? view.roster.find((x) => x.athleteId === r.athleteId) : undefined;
    if (!a) return { text: `${r.label} (${r.marker})`, twin: false };
    const text = rosterText.get(a.athleteId) ?? athleteName(a);
    return { text, twin: text !== athleteName(a) };
  };
  const pendingRequests = view.requests.filter((r) => r.status === "pending" && Date.parse(r.expiresAt) > now);
  // Audit #152: approved joins whose device has not collected its credential yet.
  const awaiting = view.requests.filter((r) => r.status === "approved" && r.collectBy !== null && Date.parse(r.collectBy) > now);
  const shownEnrollment = shown ? view.enrollments.find((e) => e.id === shown.created.enrollment.id) ?? shown.created.enrollment : null;
  const shownOpen = shownEnrollment?.status === "open" && Date.parse(shownEnrollment.expiresAt) > now;
  const open = !view.ended;
  const codesNext = olderCodes ? olderCodes.next : view.history.codes.next;
  const codeRows = [...view.enrollments, ...(olderCodes?.items.filter((o) => !view.enrollments.some((e) => e.id === o.id)) ?? [])];
  const activeCodes = view.enrollments.filter((e) => e.status === "open").length;
  const showOlderCodes = () =>
    run(async () => {
      if (!codesNext) return;
      try {
        const page = await getJson<EnrollmentHistoryPage<Enrollment>>(`/v1/sessions/${encodeURIComponent(sessionId)}/enrollment/history?list=codes&after=${encodeURIComponent(codesNext)}`);
        setOlderCodes((cur) => ({ items: [...(cur?.items ?? []), ...page.items], next: page.next }));
      } catch (e) {
        setError(`Cannot load older codes (${(e as Error).message}).`);
      }
    });
  const showRecords = (athleteId: string) => {
    if (records?.athleteId === athleteId) return setRecords(null);
    setRecords({ athleteId, consents: null });
    getJson<{ consents: ConsentRecord[] }>(`/v1/roster-athletes/${encodeURIComponent(athleteId)}/consents`).then(
      (r) => setRecords((cur) => (cur?.athleteId === athleteId ? { athleteId, consents: r.consents } : cur)),
      (e: Error) => setRecords((cur) => (cur?.athleteId === athleteId ? { athleteId, consents: [], error: `Cannot load the records (${e.message}).` } : cur)),
    );
  };

  return (
    // #165: long names and labels wrap (overflow-wrap is inherited); tables keep their own scroll regions.
    <main className="flex-1 w-full min-w-0 max-w-5xl mx-auto p-6 flex flex-col gap-5 [overflow-wrap:anywhere]">
      <header className="flex flex-col gap-1">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-sm">
          <Link href="/" className="min-h-11 inline-flex items-center font-bold no-underline" style={{ color: "var(--text)" }} data-tip="Kinetics: go to the start page (sessions and teams)">Kinetics</Link>
          <span aria-hidden="true" style={{ color: "var(--text-2)" }}>›</span>
          <Link href={`/sessions/${sessionId}`} className="min-h-11 min-w-11 px-1 inline-flex items-center underline" data-tip="Session: open this session's live or final field">{view.sessionName}</Link>
        </nav>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold tracking-tight">Devices and enrollment</h1>
          {view.synthetic && <SyntheticChip />}
          {view.ended && <span className="text-sm font-semibold" style={{ color: "var(--text-2)" }}>■ Session ended</span>}
        </div>
      </header>

      <p className="text-sm max-w-3xl" style={{ color: "var(--text-2)" }}>
        A device joins with a code shown here. On the device, the person sees who the code is for and what will be shared,
        and confirms both before anything is sent. Each device may send only to this session, for at most {view.credentialHours} h
        and never beyond the last day of the athlete’s consent (24:00 UTC); after the session ends it may only upload what it measured
        before the end. Removing a device or withdrawing consent stops it at once. Codes are shown once and are not stored.
      </p>
      {view.ended && <p className="text-sm font-semibold" role="status">This session has ended: no device can join it. Devices marked “upload only” may still send what they measured before the end until their permission expires or you remove them.</p>}
      {error && <ErrorText>{error}</ErrorText>}
      {loadError && snap && (
        <p role="alert" className="text-sm" style={{ color: "var(--warn-fg)" }} data-testid="enroll-stale">
          ! Could not refresh ({loadError}). Showing what was read at <span className="num">{fmtTime(new Date(snap.at).toISOString())}</span>; it may be out of
          date. Trying again every few seconds.
        </p>
      )}
      {status && <p role="status" className="text-sm">{status}</p>}

      {shown && shownEnrollment && (
        <Card title={shown.created.enrollment.kind === "invite" ? `Invitation for ${shown.who}` : "Session code"} id="enroll-code">
          <div className="flex flex-wrap gap-6 items-start">
            {shownOpen ? (
              <QrCode text={`${origin}${shown.created.path}`} label={`QR code that opens the enrollment page with this code, for ${shown.who}`} />
            ) : (
              <div className="w-[240px] h-[240px] grid place-items-center rounded-xl border text-center p-4" style={{ borderColor: "var(--border)" }}>
                <p className="font-semibold">{shownEnrollment.status === "used" ? "✓ Used: the device has joined." : `${ENROLLMENT_STATUS_LABEL[shownEnrollment.status === "open" ? "expired" : shownEnrollment.status]}. This code no longer works.`}</p>
              </div>
            )}
            <div className="flex flex-col gap-2 min-w-0">
              <p className="text-sm" style={{ color: "var(--text-2)" }}>Scan with the phone’s camera, or open <span className="num">{origin}/enroll</span> and type:</p>
              <p className="num text-4xl font-bold tracking-widest" data-testid="enroll-code-text" aria-label={`Code ${shown.created.code.split("").join(" ")}`}>{shown.created.code}</p>
              <p className="text-sm num" data-testid="enroll-code-status">
                {shownOpen ? `Open · ${timeLeft(shownEnrollment.expiresAt, now)} left` : ENROLLMENT_STATUS_LABEL[shownEnrollment.status === "open" ? "expired" : shownEnrollment.status]}
                {shown.created.enrollment.kind === "invite" ? " · single use, for this person only" : " · each join waits for your approval below"}
              </p>
              <p className="text-xs max-w-md" style={{ color: "var(--text-2)" }}>
                Phones must be able to reach this address, and a browser shares its location only with an HTTPS page
                (see docs/iphone-testing.md). Show the code only to the person it is for.
              </p>
              <div className="flex flex-wrap gap-2">
                {shownOpen && (
                  <CoachOnly>
                    <button type="button" className={secondaryCls} style={{ borderColor: "var(--down)", color: "var(--down)" }} disabled={pending} onClick={() => act(() => revokeEnrollment(shownEnrollment.id), "Code cancelled.")} data-tip="Cancel code: stop this code working now; joins still waiting on it are refused">Cancel code</button>
                  </CoachOnly>
                )}
                <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)" }} onClick={() => setShown(null)} data-tip="Hide: take the code off the screen (it keeps working until it expires or is used)">Hide</button>
              </div>
            </div>
          </div>
        </Card>
      )}

      {(pendingRequests.length > 0 || view.enrollments.some((e) => e.kind === "session_code" && e.status === "open")) && (
        <Card title={`Waiting for approval (${pendingRequests.length})`} id="enroll-requests">
          <p className="text-sm" style={{ color: "var(--text-2)" }}>
            Approve a join only when the person is in front of you and the 4-digit number on their screen is the one shown here.
          </p>
          {pendingRequests.length === 0 && <p className="text-sm">Nobody is waiting.</p>}
          <ul className="flex flex-col divide-y" style={{ borderColor: "var(--border)" }}>
            {pendingRequests.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-4 py-2" data-testid="enroll-request">
                <span className="font-semibold" data-testid="enroll-request-who">
                  {requestWho(r).text}
                  {requestWho(r).twin && <span className="block text-xs font-normal" style={{ color: "var(--warn-fg)" }}>! Same name and number as another athlete: check with the person that this is their entry.</span>}
                </span>
                <span className="num text-2xl font-bold tracking-widest" aria-label={`Number ${r.matchCode.split("").join(" ")}`}>{r.matchCode}</span>
                <span className="text-sm" style={{ color: "var(--text-2)" }}>{r.clientLabel} · {timeLeft(r.expiresAt, now)} left</span>
                <span className="flex-1" />
                <CoachOnly>
                  <button type="button" className={primaryCls} style={{ background: "var(--accent)", color: "var(--on-accent)" }} disabled={pending || !open} onClick={() => act(() => decideRequest(sessionId, r.id, true), `${r.label} joined.`)} data-tip={`Approve: let ${r.label}'s device join and send to this session (check the number ${r.matchCode} first)`}>Approve</button>
                  <button type="button" className={secondaryCls} style={{ borderColor: "var(--down)", color: "var(--down)" }} disabled={pending} onClick={() => act(() => decideRequest(sessionId, r.id, false), "Join refused.")} data-tip="Refuse: the device does not join and is told so">Refuse</button>
                </CoachOnly>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {awaiting.length > 0 && (
        <Card title={`Approved, waiting for the device (${awaiting.length})`} id="enroll-awaiting">
          <p className="text-sm" style={{ color: "var(--text-2)" }}>
            These joins are approved; the device collects its permission when it next checks in. If it does not in time, the
            approval lapses and the athlete can join again.
          </p>
          <ul className="flex flex-col divide-y" style={{ borderColor: "var(--border)" }}>
            {awaiting.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-4 py-2" data-testid="enroll-awaiting">
                <span className="font-semibold" data-testid="enroll-request-who">
                  {requestWho(r).text}
                  {requestWho(r).twin && <span className="block text-xs font-normal" style={{ color: "var(--warn-fg)" }}>! Same name and number as another athlete: check with the person that this is their entry.</span>}
                </span>
                <span className="text-sm num" style={{ color: "var(--text-2)" }}>{r.clientLabel} · {timeLeft(r.collectBy!, now)} left to collect</span>
                <span className="flex-1" />
                <CoachOnly>
                  <button type="button" className={secondaryCls} style={{ borderColor: "var(--down)", color: "var(--down)" }} disabled={pending} onClick={() => act(() => cancelRequest(sessionId, r.id), "Approval cancelled.")} data-tip={`Cancel approval: ${r.label}'s device gets no permission and the place is released`}>Cancel approval</button>
                </CoachOnly>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {open && (
        <CoachOnly note="Enrolling devices needs the coach role.">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Codes work for" htmlFor="enroll-ttl" className="w-40">
              <select id="enroll-ttl" className={inputCls} style={fieldStyle} value={ttl} onChange={(e) => setTtl(Number(e.target.value) as Ttl)} data-tip="Codes work for: how long a new code can be used before it expires">
                {CODE_TTL_MINUTES.map((m) => <option key={m} value={m}>{m} minutes</option>)}
              </select>
            </Field>
            <button type="button" className={secondaryCls + " mb-0.5"} style={{ borderColor: "var(--border)" }} disabled={pending} onClick={() => create({ kind: "session_code", ttlMinutes: ttl }, "")} data-tip="Open a session code: one short code for everyone, shown on a screen; each join waits for your approval with a matching number">
              Open a session code
            </button>
          </div>
        </CoachOnly>
      )}

      {view.mode === "roster" ? (
        <Card title="Athletes on the roster" id="enroll-roster">
          <p className="text-xs" style={{ color: "var(--text-2)" }}>
            A device is enrolled only for an athlete with current consent on record. Record who gave it and how; the form
            itself stays with the school. Kinetics does not decide what consent the law requires: that is for the school.
          </p>
          <div className="relative max-w-full overflow-x-auto" tabIndex={0} role="region" aria-label="Roster athletes, consent and devices">
            <table className="w-full text-sm min-w-[760px]">
              <thead>
                <tr className="text-left" style={{ color: "var(--text-2)" }}>
                  <th className="p-1">Athlete</th>
                  <th className="p-1">Consent</th>
                  <th className="p-1">Device in this session</th>
                  <th className="p-1"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {view.roster.map((a) => (
                  <tr key={a.athleteId} data-testid="enroll-athlete">
                    <td className="p-1 font-semibold">{a.displayName}{jersey(a.jersey)}</td>
                    <td className="p-1" data-testid="enroll-consent">
                      {/* Audit #162: current, scheduled, expired, withdrawn and missing records each read differently. */}
                      {(a.consent || a.scheduledConsent ? [a.consent, a.scheduledConsent].filter((c): c is ConsentRecord => c !== null) : [a.pastConsent]).map((c, i) => {
                        const t = consentText(c);
                        return (
                          <span key={c?.id ?? i} className="block" style={c?.state === "current" ? undefined : { color: "var(--text-2)" }} data-state={c?.state ?? "missing"}>
                            <span aria-hidden="true">{t.code} </span>{t.text}
                          </span>
                        );
                      })}
                      {canEdit && (a.consent || a.scheduledConsent || a.pastConsent) && (
                        <button type="button" className="text-xs underline min-h-11" onClick={() => showRecords(a.athleteId)} aria-expanded={records?.athleteId === a.athleteId} data-tip={`Records: every consent entry on record for ${a.displayName}, with its state`}>
                          {records?.athleteId === a.athleteId ? "Hide records" : "Records"}
                        </button>
                      )}
                      {records?.athleteId === a.athleteId && (
                        <ul className="text-xs flex flex-col gap-0.5" data-testid="consent-records">
                          {records.consents === null && <li>Loading…</li>}
                          {records.error && <li role="alert">{records.error}</li>}
                          {records.consents?.map((c) => <li key={c.id} className="num">{consentText(c).text} · recorded {c.recordedAt.slice(0, 10)} by {c.recordedBy}</li>)}
                        </ul>
                      )}
                    </td>
                    <td className="p-1 num">{rosterDeviceText(a)}</td>
                    <td className="p-1">
                      <div className="flex gap-2 justify-end whitespace-nowrap">
                        {canEdit && open && a.consent && !a.enrolledDeviceId && (
                          <button
                            type="button" className={primaryCls} style={{ background: "var(--accent)", color: "var(--on-accent)" }}
                            disabled={pending}
                            onClick={() => create({ kind: "invite", athleteId: a.athleteId, ttlMinutes: ttl }, `${a.displayName}${jersey(a.jersey)}`)}
                            data-tip={a.removedDeviceId
                              ? `Invite a replacement: a new device for ${a.displayName}; the removed device stays stopped and what it sent stays with ${a.displayName}`
                              : `Invite: show a QR code and code that only ${a.displayName}'s device can use, once`}
                          >
                            {a.removedDeviceId ? "Invite replacement" : "Invite"}
                          </button>
                        )}
                        {canEdit && !a.consent && consentFor !== a.athleteId && (
                          <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)" }} onClick={() => openConsent(a.athleteId)} data-tip={`Record consent: record that consent was given for ${a.displayName} to be tracked during sessions`}>Record consent</button>
                        )}
                        {canEdit && a.consent?.expiresOn && consentFor !== a.athleteId && (
                          <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)" }} onClick={() => openConsent(a.athleteId)} data-tip={`Record renewal: record consent for ${a.displayName} that starts after ${a.consent.expiresOn}`}>Record renewal</button>
                        )}
                        {canEdit && a.scheduledConsent && (
                          <ConfirmButton
                            label="Withdraw scheduled entry" confirmLabel="Withdraw this entry only" disabled={pending}
                            tip={`Withdraw scheduled entry: withdraw only the entry that starts on ${a.scheduledConsent.givenOn} (recorded in error, say); it has not taken effect, so no device stops`}
                            onConfirm={() => act(() => withdrawConsent(a.scheduledConsent!.id, "scheduled_record"), `The scheduled consent entry for ${a.displayName} was withdrawn. Nothing else changed.`)}
                          />
                        )}
                        {canEdit && a.consent && (
                          <ConfirmButton
                            label="Withdraw consent" confirmLabel="Withdraw and stop devices" disabled={pending}
                            tip={`Withdraw consent: record that ${a.displayName}'s consent was withdrawn (every record of theirs, renewals included); their devices stop sending at once, in this and other sessions`}
                            onConfirm={() => act(() => withdrawConsent(a.consent!.id), `Consent withdrawn for ${a.displayName}. Their devices were stopped.`)}
                          />
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {view.roster.length === 0 && <p className="text-sm">No active athletes on this season’s roster.</p>}
          {consentFor && view.roster.find((a) => a.athleteId === consentFor) && (
            <ConsentForm
              key={consentFor}
              athlete={view.roster.find((a) => a.athleteId === consentFor)!}
              onState={onConsentState}
              onDone={(athleteId, msg, err) => {
                if (err) {
                  setError(err);
                  void reload();
                  return;
                }
                // Only the form of the athlete this answer is for closes; another athlete's draft stays open.
                setConsentFor((cur) => (cur === athleteId ? null : cur));
                if (msg) {
                  setError(null);
                  setStatus(msg);
                  void reload();
                }
              }}
            />
          )}
        </Card>
      ) : (
        open && (
          <CoachOnly>
            <Card title="Invite a participant" id="enroll-participant">
              <p className="text-xs" style={{ color: "var(--text-2)" }}>
                {view.synthetic
                  ? "This synthetic session has no roster: name the participant as they should appear on the field."
                  : "! This is an adult developer test: invite only adults testing on themselves, outdoors and non-contact. They confirm it on their device."}
              </p>
              <form
                className="flex flex-wrap items-end gap-3"
                aria-label="Invite a participant"
                onSubmit={(e) => {
                  e.preventDefault();
                  create({ kind: "invite", participant: { label: participant.label, marker: participant.marker }, ttlMinutes: ttl }, participant.label.trim());
                  setParticipant({ label: "", marker: "" });
                }}
              >
                <Field label="Name on the field" htmlFor="enroll-label" className="w-64">
                  <input id="enroll-label" required maxLength={60} className={inputCls} style={fieldStyle} value={participant.label} onChange={(e) => setParticipant({ ...participant, label: e.target.value })} data-tip="Name on the field: how this participant is labelled during the session (up to 60 characters)" />
                </Field>
                <Field label="Marker" htmlFor="enroll-marker" className="w-24" hint="1–3 characters">
                  <input id="enroll-marker" required maxLength={3} className={inputCls} style={fieldStyle} value={participant.marker} onChange={(e) => setParticipant({ ...participant, marker: e.target.value })} data-tip="Marker: 1–3 characters drawn on this participant's dot on the field" />
                </Field>
                <button type="submit" disabled={pending} className={primaryCls + " mb-5"} style={{ background: "var(--accent)", color: "var(--on-accent)" }} data-tip="Invite: show a QR code and code that one device can use, once">Invite</button>
              </form>
            </Card>
          </CoachOnly>
        )
      )}

      <Card title={`Devices in this session (${view.devices.length})`} id="enroll-devices">
        {view.devices.length === 0 ? (
          <p className="text-sm">No devices yet.</p>
        ) : (
          <div className="relative max-w-full overflow-x-auto" tabIndex={0} role="region" aria-label="Devices in this session">
            <table className="w-full text-sm min-w-[820px]">
              <thead>
                <tr className="text-left" style={{ color: "var(--text-2)" }}>
                  <th className="p-1">Who</th>
                  <th className="p-1">How it joined</th>
                  <th className="p-1">Device</th>
                  <th className="p-1">Shown to the person</th>
                  <th className="p-1">Permission</th>
                  <th className="p-1"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {view.devices.map((d) => {
                  const c = CREDENTIAL_LABEL[d.credential];
                  return (
                    <tr key={d.deviceId} data-testid="enroll-device">
                      <td className="p-1"><b>{d.label}</b> <span className="num" style={{ color: "var(--text-2)" }}>({d.marker})</span></td>
                      <td className="p-1">{METHOD_LABEL[d.method]}{d.approvedBy && d.method !== "coach" ? ` by ${d.approvedBy}` : ""}<div className="text-xs num" style={{ color: "var(--text-2)" }}>{fmtTime(d.enrolledAt)}</div></td>
                      <td className="p-1">{d.clientLabel ?? "—"}<div className="text-xs num" style={{ color: "var(--text-2)" }}>{d.deviceId}</div></td>
                      <td className="p-1">
                        {d.disclosureVersion ? (
                          <>Disclosure <span className="num">{d.disclosureVersion}</span> · identity confirmed<div className="text-xs num" style={{ color: "var(--text-2)" }}>{fmtTime(d.disclosureAcknowledgedAt!)}</div></>
                        ) : (
                          <span style={{ color: "var(--text-2)" }}>— (registered by a coach)</span>
                        )}
                      </td>
                      <td className="p-1" data-testid="enroll-device-permission">
                        <span aria-hidden="true">{c.code} </span>{c.label}
                        {d.credentialExpiresAt && <div className="text-xs num" style={{ color: "var(--text-2)" }}>until {fmtTime(d.credentialExpiresAt)}</div>}
                      </td>
                      <td className="p-1 text-right">
                        {canEdit && (d.credential === "active" || d.credential === "upload_only") && (
                          <ConfirmButton
                            label="Remove" confirmLabel="Stop this device" disabled={pending}
                            tip={`Remove: stop ${d.label}'s device sending now; what it already sent stays`}
                            onConfirm={() => act(() => removeDevice(sessionId, d.deviceId), `${d.label}'s device was removed from tracking.`)}
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {codeRows.length > 0 && (
        <Card title={`Codes (${activeCodes + view.history.codes.total})`} id="enroll-codes">
          <div className="relative max-w-full overflow-x-auto" tabIndex={0} role="region" aria-label="Codes for this session">
            <table className="w-full text-sm min-w-[640px]">
              <thead>
                <tr className="text-left" style={{ color: "var(--text-2)" }}>
                  <th className="p-1">Kind</th>
                  <th className="p-1">For</th>
                  <th className="p-1">State</th>
                  <th className="p-1">Made</th>
                  <th className="p-1"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {codeRows.map((e) => {
                  const st = e.status === "open" && Date.parse(e.expiresAt) <= now ? "expired" : e.status;
                  return (
                    <tr key={e.id} data-testid="enroll-code-row">
                      <td className="p-1">{e.kind === "invite" ? "Invitation" : "Session code"}</td>
                      <td className="p-1">{e.kind === "invite" ? nameOf(e.athleteId, e.participantLabel) : "Anyone, with your approval"}</td>
                      <td className="p-1">{ENROLLMENT_STATUS_LABEL[st]}{st === "open" && <span className="num"> · {timeLeft(e.expiresAt, now)} left</span>}</td>
                      <td className="p-1 num">{fmtTime(e.createdAt)} <span style={{ color: "var(--text-2)" }}>by {e.createdBy}</span></td>
                      <td className="p-1 text-right">
                        {canEdit && st === "open" && (
                          <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)" }} disabled={pending} onClick={() => act(() => revokeEnrollment(e.id), "Code cancelled.")} data-tip="Cancel: stop this code working now">Cancel</button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {codesNext && (
            <button type="button" className={secondaryCls + " self-start"} style={{ borderColor: "var(--border)" }} disabled={pending} onClick={showOlderCodes} data-tip="Show older codes: the next page of codes that can no longer be used">
              Show older codes ({codeRows.length - activeCodes} of {view.history.codes.total} shown)
            </button>
          )}
        </Card>
      )}
    </main>
  );
}
