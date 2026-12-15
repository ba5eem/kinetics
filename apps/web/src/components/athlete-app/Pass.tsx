"use client";

import { useState, type ReactNode } from "react";
import { DEMO, INVITEE, JOIN_REQUEST_TEXT, STOP_TEXT, clock, joinedAs, recordingStatus, timerLabel } from "@/lib/athlete-flow";
import {
  Btn,
  CODE_PROBLEM,
  CodeForm,
  ConfirmSheet,
  DisclosureText,
  IosLocationPrompt,
  JoinRequestNote,
  NoConnection,
  PermissionProblem,
  ROSTER,
  RosterPick,
  SafetyNote,
  ScanView,
  StatusRows,
  Summary,
  UploadBar,
  WaitingConnection,
  fitNum,
  readings,
  type ScreenProps,
} from "./parts";

/*
 * Concept B · Session pass. The session is a card, like a boarding pass: one review screen holds who, where and what
 * is shared, and one Join button opens the location question. The same card then shows the live state, and at the
 * end turns into a receipt. The Lock Screen Live Activity is the main recording view.
 */

export type PassState = "review" | "pending" | "active" | "live" | "noFix" | "closing" | "closed";
const STAMP: Record<PassState, { glyph: string; text: string }> = {
  review: { glyph: "○", text: "Not joined" },
  pending: { glyph: "…", text: "Waiting for coach" },
  active: { glyph: "✓", text: "Joined · not recording" },
  live: { glyph: "●", text: "Recording" },
  // #194: joined and running, but without a GPS position nothing is recorded.
  noFix: { glyph: "!", text: "Waiting for GPS · not recording" },
  closing: { glyph: "■", text: "Stopped · uploading" },
  closed: { glyph: "✓", text: "Closed · tracking off" },
};

export function PassCard(p: { state: PassState; name?: string; marker?: string; children?: ReactNode }) {
  const s = STAMP[p.state];
  const live = p.state === "live";
  return (
    <section
      aria-label="Session pass"
      className="rounded-[18px] overflow-hidden"
      style={{ border: `${live ? "3px" : "var(--border-w)"} solid ${live ? "var(--up)" : "var(--border)"}`, background: "var(--surface)" }}
      data-testid="aa-pass"
    >
      <div className="px-4 py-3 flex items-start gap-3" style={{ background: "var(--subtle)" }}>
        <span className="flex-1 min-w-0 flex flex-col [overflow-wrap:anywhere]">
          <span className="text-[13px] font-semibold uppercase tracking-wider muted">{DEMO.organization}</span>
          {DEMO.team && <span className="text-[13px]" data-testid="aa-team">{DEMO.team}</span>}
          <span className="text-[15px] font-semibold">{DEMO.session}</span>
        </span>
        <span className="text-[13px] font-bold text-right max-w-[45%]" data-testid="aa-state" style={{ color: live ? "var(--up)" : p.state === "noFix" ? "var(--warn-fg)" : "var(--text)" }}>
          <span aria-hidden="true">{s.glyph} </span>
          {s.text}
        </span>
      </div>
      <div className="px-4 py-4 flex items-center gap-4">
        <span className="flex-1 min-w-0 flex flex-col [overflow-wrap:anywhere]">
          <span className="text-[11px] font-semibold uppercase tracking-wider muted">Athlete</span>
          <span className="text-[24px] font-bold leading-tight">{p.name ?? "Choose below"}</span>
        </span>
        <span className="flex flex-col items-end">
          <span className="text-[11px] font-semibold uppercase tracking-wider muted">No.</span>
          <span className="text-[32px] font-bold num leading-none">{p.marker ?? "—"}</span>
        </span>
      </div>
      <div aria-hidden="true" className="mx-4" style={{ borderTop: "2px dashed var(--border)" }} />
      {/* #196: the values wrap within the card instead of running past its edge. */}
      <dl className="px-4 py-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm [overflow-wrap:anywhere]">
        <dt className="muted">Server</dt>
        <dd className="num text-right">{DEMO.server}</dd>
        <dt className="muted">Pass valid until</dt>
        <dd className="num text-right">{DEMO.credentialUntil} or session end</dd>
      </dl>
      {p.children && <div className="px-4 pb-4 flex flex-col gap-3">{p.children}</div>}
    </section>
  );
}

function Body(p: { children: ReactNode; actions?: ReactNode; overlay?: ReactNode; title: string }) {
  return (
    <>
      <div className="flex-1 flex flex-col gap-4 px-4 pt-1 pb-4">
        <h2 className="text-[22px] font-bold">{p.title}</h2>
        {p.children}
      </div>
      {p.actions && <div className="sticky bottom-0 px-4 pt-3 pb-6 flex flex-col gap-2" style={{ background: "var(--page)" }}>{p.actions}</div>}
      {p.overlay}
    </>
  );
}

export function Pass({ st, dispatch }: ScreenProps) {
  // One join attempt's choices (#188): the screen is remounted for every new attempt, and changing the athlete
  // clears both the confirmation and the agreement, so Join stays off until the newly named athlete confirms.
  const [who, setWhoRaw] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const setWho = (id: string) => {
    if (id === who) return;
    setWhoRaw(id);
    setConfirmed(false);
    setAgreed(false);
  };
  const [more, setMore] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const step = st.step;
  const reviewing = step.s === "identity" || step.s === "disclosure" || step.s === "permissions";
  // While reviewing, the name being chosen; once joined, the athlete the flow confirmed (#189: it survives the Lock
  // Screen, which unmounts this screen).
  const me = reviewing ? (st.code === "invite" ? INVITEE : ROSTER.find((r) => r.id === who)) : (joinedAs(st) ?? undefined);

  switch (step.s) {
    case "start":
      return (
        <Body
          title="Session passes"
          actions={
            <div className="grid grid-cols-2 gap-2">
              <Btn onClick={() => dispatch({ t: "scan" })} tip="Scan the QR code on your coach's screen" testid="aa-start-scan">Scan QR</Btn>
              <Btn kind="secondary" onClick={() => dispatch({ t: "type" })} tip="Type the code your coach reads out or shows" testid="aa-start-type">Enter code</Btn>
            </div>
          }
        >
          <div className="rounded-[18px] p-6 flex flex-col gap-2 items-center text-center" style={{ border: "2px dashed var(--border)" }}>
            <p className="text-[17px] font-semibold">No pass on this phone</p>
            <p className="text-[15px] muted">Your coach gives you a pass for each session with a QR code or a code. A pass works for one session and then closes.</p>
          </div>
          <p className="text-sm muted">No account, no email. Nothing is shared until you join.</p>
        </Body>
      );
    case "scan":
      return (
        <Body title="Add a pass" actions={<Btn kind="quiet" onClick={() => dispatch({ t: "back" })} tip="Go back">Back</Btn>}>
          <ScanView st={st} dispatch={dispatch} />
        </Body>
      );
    case "type":
      return (
        <Body title="Add a pass" actions={<Btn kind="quiet" onClick={() => dispatch({ t: "back" })} tip="Go back">Back</Btn>}>
          <CodeForm st={st} dispatch={dispatch} />
        </Body>
      );
    case "codeProblem":
      return (
        <Body
          title={CODE_PROBLEM[step.reason].title}
          actions={
            <div className="grid grid-cols-2 gap-2">
              <Btn onClick={() => dispatch({ t: "scan" })} tip="Scan the coach's QR code again">Scan again</Btn>
              <Btn kind="secondary" onClick={() => dispatch({ t: "type" })} tip="Type the code again">Enter code</Btn>
            </div>
          }
        >
          <p role="alert" className="text-[17px]"><span aria-hidden="true">! </span>{CODE_PROBLEM[step.reason].body} Nothing was shared.</p>
        </Body>
      );
    case "noConnection":
      return (
        <Body title={step.op === "lookup" ? "Can’t check the code" : "Can’t join yet"}>
          <NoConnection st={st} dispatch={dispatch} op={step.op} tries={step.tries} />
        </Body>
      );
    case "identity":
    case "disclosure":
    case "permissions": {
      if (step.s === "permissions" && (step.stage === "approximate" || step.stage === "denied"))
        return (
          <Body title="Location">
            <PassCard state="review" name={me?.label} marker={me?.marker} />
            <PermissionProblem st={st} dispatch={dispatch} stage={step.stage} />
          </Body>
        );
      const ready = !!me && confirmed && agreed;
      return (
        <Body
          title="Review your pass"
          actions={
            <>
              <Btn
                onClick={() => {
                  if (step.s === "identity") dispatch({ t: "confirmIdentity", who: me?.id });
                  if (step.s !== "permissions") dispatch({ t: "agree" });
                  dispatch({ t: "askPermission" });
                }}
                disabled={!ready}
                tip={ready ? "Join: iPhone asks about location next" : "Confirm who you are and agree first"}
                testid="aa-join"
              >
                Join · continue to location
              </Btn>
              <Btn kind="quiet" onClick={() => dispatch({ t: "notMe" })} tip="Do not join: remove this pass; nothing is shared">Not me · don’t join</Btn>
            </>
          }
          overlay={step.s === "permissions" && step.stage === "prompt" ? <IosLocationPrompt onAnswer={(answer) => dispatch({ t: "answer", answer })} /> : null}
        >
          <PassCard state="review" name={me?.label} marker={me?.marker}>
            {st.code !== "invite" && <RosterPick value={who} onChange={setWho} />}
            {me && (
              <label className="flex items-start gap-3 min-h-11 text-[15px]" data-tip="Confirm who you are: this phone is recorded as this athlete's">
                <input type="checkbox" className="size-6 mt-0.5" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} aria-describedby="aa-invite-only" data-testid="aa-confirm-box" />
                <span>
                  I am {me.label}.{" "}
                  <span id="aa-invite-only" className="muted">{st.code === "invite" ? "This invitation is for this athlete only." : "Your coach checks this name before you join."}</span>
                </span>
              </label>
            )}
          </PassCard>
          <section aria-labelledby="aa-share" className="flex flex-col gap-2">
            <h3 id="aa-share" className="text-[17px] font-bold">This pass shares</h3>
            <ul className="flex flex-col gap-1 text-[15px]">
              <li><span aria-hidden="true">➤ </span>Your location, speed and heading, about once a second</li>
              <li><span aria-hidden="true">♥ </span>Heart rate, only if you wear a paired strap</li>
              <li><span aria-hidden="true">◷ </span>Only while you record in this session</li>
              <li><span aria-hidden="true">✕ </span>Never to advertisers or Cyclebyte; not a medical device</li>
            </ul>
            <button type="button" className="min-h-11 text-left text-[15px] font-semibold underline underline-offset-4" aria-expanded={more} onClick={() => setMore(!more)} data-tip="Show or hide the full text from the school's server">
              {more ? "Hide the full text" : "Read the full text"}
            </button>
            {more && <DisclosureText small />}
            <label className="flex items-start gap-3 min-h-11 text-[15px]" data-tip="Agree: required to join">
              <input type="checkbox" className="size-6 mt-0.5" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} data-testid="aa-agree-box" />
              I agree to share this during this session. Not sure? Ask your coach or a parent first.
            </label>
          </section>
          {st.code === "session" && <JoinRequestNote />}
          <p className="text-sm muted">Next, iPhone asks about location: choose While Using the App and keep Precise on. Kinetics never asks for Always.</p>
        </Body>
      );
    }
    case "waiting":
      return (
        <Body title="Show your coach this number" actions={<Btn kind="secondary" onClick={() => dispatch({ t: "restart" })} tip={JOIN_REQUEST_TEXT.cancelTip}>Cancel</Btn>}>
          <PassCard state="pending" name={me?.label} marker={me?.marker}>
            <p className="leading-none font-bold num text-center tracking-[0.12em] py-3 whitespace-nowrap" style={{ fontSize: fitNum(DEMO.matchCode, 80, 72, 0.12) }} data-testid="aa-match" aria-label={`Number ${DEMO.matchCode.split("").join(" ")}`}>{DEMO.matchCode}</p>
            <WaitingConnection st={st} />
            <p className="text-[15px]" aria-live="polite">Your coach checks that their screen shows the same number and approves. You don’t type it anywhere.</p>
          </PassCard>
          <p className="text-[15px]" data-testid="aa-waiting-note">{JOIN_REQUEST_TEXT.waiting(me?.label ?? "the name you chose")} {JOIN_REQUEST_TEXT.expires}</p>
        </Body>
      );
    case "requestExpired":
      return (
        <Body title="Join request timed out" actions={<Btn onClick={() => dispatch({ t: "back" })} tip="Remove the expired request and start again" testid="aa-request-expired-again">Start again</Btn>}>
          <p role="alert" className="text-[17px]" data-testid="aa-request-expired">{JOIN_REQUEST_TEXT.expired}</p>
        </Body>
      );
    case "declined":
      return (
        <Body title="Pass not approved" actions={<Btn onClick={() => dispatch({ t: "back" })} tip="Remove the pass and start again">Start again</Btn>}>
          <p role="alert" className="text-[17px]">{JOIN_REQUEST_TEXT.declined}</p>
        </Body>
      );
    case "joined":
      return (
        <Body
          title="Your pass"
          actions={
            <>
              <Btn big onClick={() => dispatch({ t: "startRecording" })} tip="Start recording: this phone sends its location until you stop or the session ends" testid="aa-start-recording">Start recording</Btn>
              <Btn kind="quiet" onClick={() => dispatch({ t: "stop", reason: "stoppedByPerson" })} tip="Leave the session without recording">Leave the session</Btn>
            </>
          }
        >
          <PassCard state="active" name={me?.label} marker={me?.marker} />
          <SafetyNote />
          <p className="text-[15px]">After you start, lock the phone: the Lock Screen shows that it is recording.</p>
        </Body>
      );
    case "recording":
      return (
        <Body
          title="Your pass"
          actions={<Btn kind="danger" onClick={() => setConfirmStop(true)} tip="Stop sharing: asks you to confirm" testid="aa-stop">Stop sharing</Btn>}
          overlay={
            confirmStop ? (
              <ConfirmSheet
                title="Stop sharing?"
                body="Your pass closes and this phone stops recording now. To record again your coach must give you a new pass."
                confirm="Stop"
                onCancel={() => setConfirmStop(false)}
                onConfirm={() => {
                  setConfirmStop(false);
                  dispatch({ t: "stop", reason: "stoppedByPerson" });
                }}
              />
            ) : null
          }
        >
          <PassCard state={recordingStatus(st).capturing ? "live" : "noFix"} name={me?.label} marker={me?.marker}>
            <p className="leading-none font-bold num whitespace-nowrap" style={{ fontSize: fitNum(clock(st.elapsed), 48, 72) }} aria-label={timerLabel(st)} data-testid="aa-timer">{clock(st.elapsed)}</p>
            {!recordingStatus(st).capturing && <p className="text-[15px]" style={{ color: "var(--warn-fg)" }}>{recordingStatus(st).line}</p>}
          </PassCard>
          <StatusRows st={st} dense />
        </Body>
      );
    case "stopped":
      return (
        <Body
          title={STOP_TEXT[step.reason].title}
          actions={st.queued > 0 ? <Btn kind="quiet" onClick={() => dispatch({ t: "finish" })} tip="Leave now: readings not yet uploaded are deleted from this phone">Leave now and delete {readings(st.queued)}</Btn> : undefined}
        >
          <PassCard state="closing" name={me?.label} marker={me?.marker}>
            <UploadBar st={st} />
          </PassCard>
          <p className="text-[15px]">Recording is off. {STOP_TEXT[step.reason].body}</p>
        </Body>
      );
    case "done":
      return (
        <Body title="Receipt" actions={<Btn onClick={() => dispatch({ t: "restart" })} tip="Close the receipt: the phone holds no pass" testid="aa-again">Close</Btn>}>
          <PassCard state="closed" name={me?.label} marker={me?.marker}>
            <Summary st={st} />
          </PassCard>
          <p className="text-[15px]">Tracking is off. The pass no longer works, and nothing from this session is kept on this phone.</p>
          {step.reason === "credentialRefused" && st.discarded > 0 && <p className="text-[15px]">The readings still on this phone were deleted, because the server no longer accepts them.</p>}
        </Body>
      );
  }
}

/** Lock Screen Live Activity: the pass, shrunk to one line of state (#194: the same state as the app). */
export function PassActivity({ st }: ScreenProps) {
  const rec = st.step.s === "recording";
  const r = recordingStatus(st);
  return (
    <div className="rounded-[22px] p-4 flex flex-col gap-2" style={{ background: "rgba(255,255,255,0.12)" }} data-testid="aa-activity">
      <div className="flex flex-wrap items-center gap-x-2 text-[13px] font-semibold">
        <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">KINETICS · {DEMO.organization}</span>
        <span>{rec ? (r.capturing ? "● Recording" : "! Waiting for GPS · not recording") : "■ Stopped"}</span>
      </div>
      <div className="flex flex-wrap items-end gap-x-3 gap-y-1">
        <span className="leading-none font-bold num flex-1 whitespace-nowrap" style={{ fontSize: fitNum(clock(st.elapsed), 40, 64) }} aria-label={timerLabel(st)}>{clock(st.elapsed)}</span>
        <span className="text-[15px] font-semibold text-right ml-auto">
          {st.queued > 0 ? <><span aria-hidden="true">! </span>{readings(st.queued)} on phone</> : st.recorded === 0 ? <><span aria-hidden="true">– </span>Nothing recorded yet</> : <><span aria-hidden="true">✓ </span>All readings sent</>}
        </span>
      </div>
    </div>
  );
}
