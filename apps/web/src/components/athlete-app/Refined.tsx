"use client";

import { useState } from "react";
import { DEMO, INVITEE, JOIN_REQUEST_TEXT, clock, joinStepIndex, joinedAs, recordingStatus, timerLabel, type FlowState } from "@/lib/athlete-flow";
import { Guided, Screen } from "./Guided";
import { PassCard } from "./Pass";
import { Btn, ConfirmSheet, JoinRequestNote, ROSTER, RosterPick, SafetyNote, StatusRows, Summary, WaitingConnection, fitNum, readings, type ScreenProps } from "./parts";

/*
 * P08-M02 refined direction (chosen by the owner 2026-12-13: "Go with your recommendation"):
 * A · Guided steps as the base; B's pass card for "Is this you?", the joined screen, the receipt and the Lock Screen;
 * C's full-screen recording state, which changes as a whole when something needs attention. Adds the
 * "waiting for GPS" state found missing in all three concepts.
 */

/** The recording state, shared with the other concepts and the Lock Screen (#194). */
export const recState = (st: FlowState) => recordingStatus(st);
const TONE = { ok: { bg: "var(--up)", fg: "var(--page)" }, warn: { bg: "var(--warn-bg)", fg: "var(--warn-fg)" } };

export function Refined({ st, dispatch }: ScreenProps) {
  const [who, setWho] = useState("");
  const [confirmStop, setConfirmStop] = useState(false);
  const step = st.step;
  // On the identity screen, the name being chosen; afterwards the athlete the flow confirmed (#189: it survives the
  // Lock Screen, which unmounts this screen).
  const me = step.s === "identity" ? (st.code === "invite" ? INVITEE : ROSTER.find((r) => r.id === who)) : (joinedAs(st) ?? undefined);

  switch (step.s) {
    case "identity":
      return (
        <Screen
          title={st.code === "invite" ? "Is this you?" : "Who are you?"}
          step={joinStepIndex(step)}
          actions={
            <>
              <Btn onClick={() => dispatch({ t: "confirmIdentity", who: me?.id })} disabled={!me} tip={me ? `Confirm you are ${me.label}` : "Choose your name first"} testid="aa-confirm-identity">
                {me ? `Yes, I’m ${me.label}` : "Choose your name"}
              </Btn>
              <Btn kind="secondary" onClick={() => dispatch({ t: "notMe" })} tip="This is not you: stop here; nothing is shared">No, this isn’t me</Btn>
            </>
          }
        >
          <PassCard state="review" name={me?.label} marker={me?.marker}>
            {st.code === "invite" ? (
              <p className="text-sm muted" data-testid="aa-invitee">This invitation is for {DEMO.athlete} only.</p>
            ) : (
              <RosterPick value={who} onChange={setWho} />
            )}
          </PassCard>
          {st.code === "session" && <JoinRequestNote />}
          <p className="text-sm muted">If you don’t recognise this school or session, stop and ask your coach.</p>
        </Screen>
      );
    case "waiting":
      return (
        <Screen title="Show your coach this number" step={joinStepIndex(step)} actions={<Btn kind="secondary" onClick={() => dispatch({ t: "restart" })} tip={JOIN_REQUEST_TEXT.cancelTip}>Cancel</Btn>}>
          <p className="leading-none font-bold num text-center tracking-[0.12em] py-6 whitespace-nowrap" style={{ fontSize: fitNum(DEMO.matchCode, 96, 40, 0.12) }} data-testid="aa-match" aria-label={`Number ${DEMO.matchCode.split("").join(" ")}`}>{DEMO.matchCode}</p>
          <WaitingConnection st={st} />
          <p className="text-[17px]" aria-live="polite">Waiting for your coach to approve {me?.label ?? "you"}… Your coach checks that their screen shows the same number. You don’t type it anywhere.</p>
          <p className="text-[15px]" data-testid="aa-waiting-note">{JOIN_REQUEST_TEXT.waiting(me?.label ?? "the name you chose")} {JOIN_REQUEST_TEXT.expires}</p>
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
          <PassCard state="active" name={me?.label} marker={me?.marker} />
          <SafetyNote />
          <p className="text-[15px]">Start when your coach says so, then lock the phone and put it in a secure pocket or armband. The Lock Screen shows that it is recording.</p>
        </Screen>
      );
    case "recording": {
      const r = recState(st);
      const t = TONE[r.tone];
      return (
        <>
          <div className="px-5 pt-4 pb-5 flex flex-col gap-2" style={{ background: t.bg, color: t.fg }} aria-live="polite">
            <h2 className="text-[34px] leading-[1.05] font-extrabold tracking-tight" data-testid="aa-state">
              <span aria-hidden="true">{r.glyph} </span>
              {r.title}
            </h2>
            <p className="leading-none font-extrabold num whitespace-nowrap" style={{ fontSize: fitNum(clock(st.elapsed), 80, 40) }} aria-label={timerLabel(st)} data-testid="aa-timer">{clock(st.elapsed)}</p>
            <p className="text-[19px] font-bold">{r.line}</p>
            {!r.capturing && r.backlog && <p className="text-[17px] font-semibold">{r.backlog}.</p>}
          </div>
          <div className="flex-1 px-5 pt-3 pb-4 flex flex-col gap-2">
            <StatusRows st={st} dense />
            <p className="text-sm muted">Recording stops by itself when your coach ends the session.</p>
          </div>
          <div className="sticky bottom-0 px-5 pt-3 pb-6" style={{ background: "var(--page)" }}>
            <Btn big kind="danger" onClick={() => setConfirmStop(true)} tip="Stop sharing: asks you to confirm" testid="aa-stop">■ Stop sharing</Btn>
          </div>
          {confirmStop && (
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
          )}
        </>
      );
    }
    case "done":
      return (
        <Screen title="Done" actions={<Btn onClick={() => dispatch({ t: "restart" })} tip="Start again: join another session" testid="aa-again">Join another session</Btn>}>
          <p className="text-[17px]" data-testid="aa-state"><span aria-hidden="true">✓ </span>Tracking is off. Kinetics is not using your location.</p>
          <PassCard state="closed" name={me?.label} marker={me?.marker}>
            <Summary st={st} />
          </PassCard>
          {step.reason === "credentialRefused" && st.discarded > 0 && <p className="text-[15px]">The readings that were still on this phone were deleted, because the server no longer accepts them.</p>}
          <p className="text-[15px] muted">Nothing from this session is kept on this phone. Ask your coach to see, export or delete your data.</p>
        </Screen>
      );
    default:
      // Code, disclosure, location, declined and finishing the upload: concept A's screens unchanged.
      return <Guided st={st} dispatch={dispatch} />;
  }
}

/** Lock Screen Live Activity: B's pass, one line of state; never location or heart rate. #194: the same state as the app. */
export function RefinedActivity({ st }: ScreenProps) {
  const rec = st.step.s === "recording";
  const r = recState(st);
  const state = rec ? `${r.glyph} ${r.title}` : "■ Stopped · uploading";
  const lines = rec && !r.capturing ? ["Nothing recorded until GPS is back", ...(r.backlog ? [`${readings(st.queued)} on phone · will upload`] : [])] : [st.queued > 0 ? `${readings(st.queued)} on phone · will upload` : st.recorded === 0 ? "Nothing recorded yet" : "All readings sent"];
  return (
    <div className="rounded-[22px] p-4 flex flex-col gap-2" style={{ background: rec && r.tone === "warn" ? "#fcd34d" : "rgba(255,255,255,0.12)", color: rec && r.tone === "warn" ? "#0b0e13" : "#f3f4f6" }} data-testid="aa-activity">
      <div className="flex items-center gap-2 text-[13px] font-semibold">
        <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">KINETICS · {DEMO.organization}</span>
      </div>
      <div className="flex flex-wrap items-end gap-x-3 gap-y-1">
        <span className="flex-1 min-w-0 flex flex-col">
          <span className="text-[20px] font-extrabold leading-tight">{state}</span>
          {lines.map((l) => (
            <span key={l} className="text-[15px] font-semibold">{l}</span>
          ))}
        </span>
        <span className="ml-auto leading-none font-bold num whitespace-nowrap" style={{ fontSize: fitNum(clock(st.elapsed), 36, 64) }} aria-label={timerLabel(st)}>{clock(st.elapsed)}</span>
      </div>
    </div>
  );
}
