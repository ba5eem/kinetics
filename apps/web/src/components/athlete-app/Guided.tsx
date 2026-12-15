"use client";

import { useState, type ReactNode } from "react";
import { DEMO, INVITEE, JOIN_REQUEST_TEXT, JOIN_STEPS, STOP_TEXT, clock, joinStepIndex, joinedAs, recordingStatus, timerLabel } from "@/lib/athlete-flow";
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
  SessionFacts,
  StatusRows,
  Summary,
  UploadBar,
  WaitingConnection,
  fitNum,
  readings,
  type ScreenProps,
} from "./parts";

/*
 * Concept A · Guided steps. One question per screen, a numbered step bar, one primary action at the bottom of each
 * screen. Recording is a calm, readable status screen with a large timer and a list of what is working.
 */

export function Steps(p: { at: number }) {
  return (
    <ol className="flex gap-1" aria-label={`Step ${p.at + 1} of ${JOIN_STEPS.length}: ${JOIN_STEPS[p.at]}`}>
      {JOIN_STEPS.map((s, i) => (
        <li key={s} className="flex-1 min-w-0 flex flex-col gap-1 [overflow-wrap:anywhere]" aria-current={i === p.at ? "step" : undefined}>
          <span className="h-1.5 rounded-full" style={{ background: i <= p.at ? "var(--accent)" : "var(--subtle)" }} />
          <span className="text-[11px] font-semibold" style={{ color: i === p.at ? "var(--text)" : "var(--text-2)" }}>
            {i < p.at ? "✓ " : ""}
            {s}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function Screen(p: { title: string; hideTitle?: boolean; children: ReactNode; actions?: ReactNode; step?: number | null; overlay?: ReactNode }) {
  return (
    <>
      <div className="flex-1 flex flex-col gap-4 px-5 pt-2 pb-4">
        {p.step !== null && p.step !== undefined && <Steps at={p.step} />}
        <h2 className={p.hideTitle ? "sr-only" : "text-[28px] leading-tight font-bold"}>{p.title}</h2>
        {p.children}
      </div>
      {p.actions && <div className="sticky bottom-0 px-5 pt-3 pb-6 flex flex-col gap-2" style={{ background: "var(--page)" }}>{p.actions}</div>}
      {p.overlay}
    </>
  );
}

export function Guided({ st, dispatch }: ScreenProps) {
  const [who, setWho] = useState("");
  const [confirmStop, setConfirmStop] = useState(false);
  const step = st.step;
  const at = joinStepIndex(step);
  // The name being chosen on the identity screen; afterwards the athlete the flow confirmed (#189).
  const me = step.s === "identity" ? (st.code === "invite" ? INVITEE : ROSTER.find((r) => r.id === who)) : (joinedAs(st) ?? undefined);

  switch (step.s) {
    case "start":
      return (
        <Screen
          title="Join your team’s session"
          step={at}
          actions={
            <>
              <Btn onClick={() => dispatch({ t: "scan" })} tip="Scan the QR code on your coach's screen" testid="aa-start-scan">Scan the QR code</Btn>
              <Btn kind="secondary" onClick={() => dispatch({ t: "type" })} tip="Type the code your coach reads out or shows" testid="aa-start-type">Type a code</Btn>
            </>
          }
        >
          <p className="text-[17px]">Your coach shows a QR code or reads out a code at the start of practice.</p>
          <p className="text-[15px] muted">No account and no email. Nothing is shared until you join, and only during that session.</p>
        </Screen>
      );
    case "scan":
      return (
        <Screen title="Scan the code" step={at} actions={<Btn kind="quiet" onClick={() => dispatch({ t: "back" })} tip="Go back">Back</Btn>}>
          <ScanView st={st} dispatch={dispatch} />
        </Screen>
      );
    case "type":
      return (
        <Screen title="Type the code" step={at} actions={<Btn kind="quiet" onClick={() => dispatch({ t: "back" })} tip="Go back">Back</Btn>}>
          <CodeForm st={st} dispatch={dispatch} />
        </Screen>
      );
    case "codeProblem":
      return (
        <Screen
          title={CODE_PROBLEM[step.reason].title}
          step={at}
          actions={
            <>
              <Btn onClick={() => dispatch({ t: "scan" })} tip="Scan the coach's QR code again">Scan again</Btn>
              <Btn kind="secondary" onClick={() => dispatch({ t: "type" })} tip="Type the code again">Type the code</Btn>
            </>
          }
        >
          <p role="alert" className="text-[17px]"><span aria-hidden="true">! </span>{CODE_PROBLEM[step.reason].body}</p>
          <p className="text-[15px] muted">Nothing was shared.</p>
        </Screen>
      );
    case "noConnection":
      return (
        <Screen title={step.op === "lookup" ? "Can’t check the code" : "Can’t join yet"} step={at}>
          <NoConnection st={st} dispatch={dispatch} op={step.op} tries={step.tries} />
        </Screen>
      );
    case "identity":
      return (
        <Screen
          title={st.code === "invite" ? "Is this you?" : "Who are you?"}
          step={at}
          actions={
            <>
              <Btn onClick={() => dispatch({ t: "confirmIdentity", who: me?.id })} disabled={!me} tip={me ? `Confirm you are ${me.label}` : "Choose your name first"} testid="aa-confirm-identity">
                {me ? `Yes, I’m ${me.label}` : "Choose your name"}
              </Btn>
              <Btn kind="secondary" onClick={() => dispatch({ t: "notMe" })} tip="This is not you: stop here; nothing is shared">No, this isn’t me</Btn>
            </>
          }
        >
          {st.code === "invite" ? (
            <div className="rounded-[var(--radius-card)] p-4 flex items-center gap-4" style={{ background: "var(--surface)", border: "var(--border-w) solid var(--border)" }}>
              <span className="size-16 rounded-full grid place-items-center text-2xl font-bold num" style={{ background: "var(--text)", color: "var(--page)" }}>{DEMO.marker}</span>
              <span className="flex flex-col">
                <span className="text-[22px] font-bold" data-testid="aa-invitee">{DEMO.athlete}</span>
                <span className="text-sm muted">This invitation is for this athlete only</span>
              </span>
            </div>
          ) : (
            <RosterPick value={who} onChange={setWho} />
          )}
          <SessionFacts />
          {st.code === "session" && <JoinRequestNote />}
          <p className="text-sm muted">If you don’t recognise this school or session, stop and ask your coach.</p>
        </Screen>
      );
    case "disclosure":
      return (
        <Screen
          title="What this phone will share"
          step={at}
          actions={
            <>
              <Btn onClick={() => dispatch({ t: "agree" })} tip="Agree to what this phone shares during this session" testid="aa-agree">I agree</Btn>
              <Btn kind="secondary" onClick={() => dispatch({ t: "decline" })} tip="Do not join: nothing is shared">Don’t join</Btn>
            </>
          }
        >
          <DisclosureText />
          <p className="text-[15px]">Not sure? Ask your coach or a parent before you agree.</p>
        </Screen>
      );
    case "permissions":
      if (step.stage === "approximate" || step.stage === "denied")
        return (
          <Screen title="Location" step={at}>
            <PermissionProblem st={st} dispatch={dispatch} stage={step.stage} />
          </Screen>
        );
      return (
        <Screen
          title="Location while you record"
          step={at}
          actions={<Btn onClick={() => dispatch({ t: "askPermission" })} tip="Continue: iPhone asks you about location next" testid="aa-perm-continue">Continue</Btn>}
          overlay={step.stage === "prompt" ? <IosLocationPrompt onAnswer={(answer) => dispatch({ t: "answer", answer })} /> : null}
        >
          <p className="text-[17px]">iPhone will ask whether Kinetics may use your location. Choose <b>While Using the App</b> and keep <b>Precise</b> on.</p>
          <ul className="flex flex-col gap-2 text-[15px]">
            <li><span aria-hidden="true">➤ </span>Recording keeps going when the screen is locked. iPhone shows a blue location sign at the top while it does.</li>
            <li><span aria-hidden="true">✕ </span>Kinetics never asks to use your location “Always”.</li>
          </ul>
        </Screen>
      );
    case "waiting":
      return (
        <Screen title="Show your coach this number" step={at} actions={<Btn kind="secondary" onClick={() => dispatch({ t: "restart" })} tip={JOIN_REQUEST_TEXT.cancelTip}>Cancel</Btn>}>
          <p className="leading-none font-bold num text-center tracking-[0.12em] py-6 whitespace-nowrap" style={{ fontSize: fitNum(DEMO.matchCode, 96, 40, 0.12) }} data-testid="aa-match" aria-label={`Number ${DEMO.matchCode.split("").join(" ")}`}>{DEMO.matchCode}</p>
          <WaitingConnection st={st} />
          <p className="text-[17px]" aria-live="polite">Waiting for your coach to approve {me?.label ?? "you"}… Your coach checks that their screen shows the same number. You don’t type it anywhere.</p>
          <p className="text-[15px]" data-testid="aa-waiting-note">{JOIN_REQUEST_TEXT.waiting(me?.label ?? "the name you chose")} {JOIN_REQUEST_TEXT.expires}</p>
        </Screen>
      );
    case "requestExpired":
      return (
        <Screen title="This join request timed out" step={at} actions={<Btn onClick={() => dispatch({ t: "back" })} tip="Start again with a new join request" testid="aa-request-expired-again">Start again</Btn>}>
          <p role="alert" className="text-[17px]" data-testid="aa-request-expired">{JOIN_REQUEST_TEXT.expired}</p>
        </Screen>
      );
    case "declined":
      return (
        <Screen title="Your coach didn’t approve this phone" actions={<Btn onClick={() => dispatch({ t: "back" })} tip="Start again from the beginning">Start again</Btn>}>
          <p role="alert" className="text-[17px]">{JOIN_REQUEST_TEXT.declined} Talk to your coach if you think this was a mistake.</p>
        </Screen>
      );
    case "joined":
      return (
        <Screen
          title="You’re in"
          actions={
            <>
              <Btn big onClick={() => dispatch({ t: "startRecording" })} tip="Start recording: this phone sends its location until you stop or the session ends" testid="aa-start-recording">Start recording</Btn>
              <Btn kind="quiet" onClick={() => dispatch({ t: "stop", reason: "stoppedByPerson" })} tip="Leave the session without recording">Leave the session</Btn>
            </>
          }
        >
          <p className="text-[17px]"><span aria-hidden="true" style={{ color: "var(--up)" }}>✓ </span>Joined as <b>{me?.label}</b> <span className="num">#{me?.marker}</span>.</p>
          <SessionFacts />
          <SafetyNote />
          <p className="text-[15px]">Start when your coach says so, then put the phone in a secure pocket or armband.</p>
        </Screen>
      );
    case "recording": {
      const r = recordingStatus(st);
      return (
        <Screen
          title={r.title}
          hideTitle
          actions={<Btn kind="danger" onClick={() => setConfirmStop(true)} tip="Stop sharing: asks you to confirm" testid="aa-stop">Stop sharing</Btn>}
          overlay={
            confirmStop ? (
              <ConfirmSheet
                title="Stop sharing?"
                body="This phone stops recording now. To record again your coach must let you join again."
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
          <div className="flex flex-col items-center gap-1 pt-2">
            <p className="text-[17px] font-bold text-center" style={{ color: r.tone === "ok" ? "var(--up)" : "var(--warn-fg)" }} data-testid="aa-state">
              <span aria-hidden="true">{r.glyph} </span>
              {r.title}
            </p>
            <p className="leading-none font-bold num whitespace-nowrap" style={{ fontSize: fitNum(clock(st.elapsed), 72, 40) }} aria-label={timerLabel(st)} data-testid="aa-timer">{clock(st.elapsed)}</p>
            {!r.capturing && <p className="text-[15px] text-center" style={{ color: "var(--warn-fg)" }}>{r.line}</p>}
            <p className="text-sm muted text-center">{DEMO.session}</p>
          </div>
          <StatusRows st={st} />
          <p className="text-sm muted">You can lock the phone. Recording stops by itself when your coach ends the session.</p>
        </Screen>
      );
    }
    case "stopped":
      return (
        <Screen
          title={STOP_TEXT[step.reason].title}
          actions={st.queued > 0 ? <Btn kind="quiet" onClick={() => dispatch({ t: "finish" })} tip="Leave now: readings not yet uploaded are deleted from this phone">Leave now and delete {readings(st.queued)}</Btn> : undefined}
        >
          <p className="text-[17px]" data-testid="aa-state"><span aria-hidden="true">■ </span>Recording is off. {STOP_TEXT[step.reason].body}</p>
          <h3 className="text-[20px] font-bold">Finishing the upload</h3>
          <UploadBar st={st} />
        </Screen>
      );
    case "done":
      return (
        <Screen title="Done" actions={<Btn onClick={() => dispatch({ t: "restart" })} tip="Start again: join another session" testid="aa-again">Join another session</Btn>}>
          <p className="text-[17px]" data-testid="aa-state"><span aria-hidden="true">✓ </span>Tracking is off. Kinetics is not using your location.</p>
          <Summary st={st} />
          {step.reason === "credentialRefused" && st.discarded > 0 && <p className="text-[15px]">The readings that were still on this phone were deleted, because the server no longer accepts them.</p>}
          <p className="text-[15px] muted">Nothing from this session is kept on this phone. Ask your coach to see, export or delete your data.</p>
        </Screen>
      );
  }
}

/** Lock Screen Live Activity: the recording screen in miniature (#194: the same state as the app). */
export function GuidedActivity({ st }: ScreenProps) {
  const rec = st.step.s === "recording";
  const r = recordingStatus(st);
  return (
    <div className="rounded-[22px] p-4 flex flex-col gap-1" style={{ background: "rgba(255,255,255,0.12)" }} data-testid="aa-activity">
      <span className="text-[13px] font-semibold">KINETICS</span>
      <span className="flex flex-wrap items-baseline gap-x-3">
        <span className="text-[22px] font-bold flex-1 min-w-0">{rec ? `${r.glyph} ${r.title}` : "■ Stopped · uploading"}</span>
        <span className="ml-auto font-bold num whitespace-nowrap" style={{ fontSize: fitNum(clock(st.elapsed), 28, 64) }} aria-label={timerLabel(st)}>{clock(st.elapsed)}</span>
      </span>
      {rec && !r.capturing && <span className="text-[15px]">! Nothing recorded until GPS is back</span>}
      <span className="text-[15px]">{st.queued > 0 ? `! ${readings(st.queued)} saved on phone · will upload` : st.recorded === 0 ? "– Nothing recorded yet" : "✓ All readings sent"}</span>
    </div>
  );
}
