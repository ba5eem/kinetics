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
  ScanView,
  Summary,
  UploadBar,
  WaitingConnection,
  fitNum,
  readings,
  type ScreenProps,
} from "./parts";

/*
 * Concept C · Glance. Built to be read at arm's length in sunlight, by the athlete and by a coach looking over:
 * very large words, one state filling the screen, a glyph with every state. The disclosure is three short cards
 * with the full text one tap away. Recording is a full-screen state that changes as a whole when something needs
 * attention.
 */

type Tone = "ok" | "warn" | "off" | "plain";
const TONE: Record<Tone, { bg: string; fg: string }> = {
  ok: { bg: "var(--up)", fg: "var(--page)" },
  warn: { bg: "var(--warn-bg)", fg: "var(--warn-fg)" },
  off: { bg: "var(--text)", fg: "var(--page)" },
  plain: { bg: "var(--page)", fg: "var(--text)" },
};

function Big(p: { glyph?: string; title: string; tone?: Tone; children?: ReactNode; actions?: ReactNode; overlay?: ReactNode; testState?: boolean }) {
  const t = TONE[p.tone ?? "plain"];
  return (
    <>
      <div className="flex-1 flex flex-col gap-4 px-5 pt-4 pb-4" style={{ background: t.bg, color: t.fg }}>
        <h2 className="text-[40px] leading-[1.05] font-extrabold tracking-tight" data-testid={p.testState ? "aa-state" : undefined}>
          {p.glyph && <span aria-hidden="true">{p.glyph} </span>}
          {p.title}
        </h2>
        {p.children}
      </div>
      {p.actions && <div className="sticky bottom-0 px-5 pt-3 pb-6 flex flex-col gap-2" style={{ background: "var(--page)" }}>{p.actions}</div>}
      {p.overlay}
    </>
  );
}

const CARDS = [
  { glyph: "➤", title: "Your location", body: "Where you move, about once a second, and heart rate if you wear a strap. Only while you record in this session." },
  { glyph: "◉", title: "Who sees it", body: `The coaches and staff of ${DEMO.organization}. No ads. Never sold. Nothing goes to Cyclebyte.` },
  { glyph: "✕", title: "What it is not", body: "Not a medical device. It does not diagnose or predict injuries. Outdoor, non-contact training only." },
];

export function Glance({ st, dispatch }: ScreenProps) {
  // One join attempt's choices (#188): the screen is remounted for every new attempt; a different athlete reads
  // the disclosure cards from the first one again.
  const [who, setWhoRaw] = useState("");
  const [card, setCard] = useState(0);
  const setWho = (id: string) => {
    if (id === who) return;
    setWhoRaw(id);
    setCard(0);
  };
  const [full, setFull] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const step = st.step;
  // The name being chosen on the identity screen; afterwards the athlete the flow confirmed (#189).
  const me = step.s === "identity" ? (st.code === "invite" ? INVITEE : ROSTER.find((r) => r.id === who)) : (joinedAs(st) ?? undefined);

  switch (step.s) {
    case "start":
      return (
        <Big title="Join practice">
          <p className="text-[20px]">Scan your coach’s code, or type it.</p>
          <div className="grid grid-cols-1 gap-3 mt-2">
            {[
              { t: "scan" as const, glyph: "▣", label: "Scan", tip: "Scan the QR code on your coach's screen", id: "aa-start-scan" },
              { t: "type" as const, glyph: "⌨", label: "Type code", tip: "Type the code your coach reads out or shows", id: "aa-start-type" },
            ].map((b) => (
              <button key={b.t} type="button" className="min-h-32 rounded-[var(--radius-card)] flex flex-col items-center justify-center gap-1 text-[28px] font-extrabold" style={{ border: "3px solid var(--text)", color: "var(--text)", background: "var(--surface)" }} onClick={() => dispatch({ t: b.t })} data-tip={b.tip} data-testid={b.id}>
                <span aria-hidden="true" className="text-[40px] leading-none">{b.glyph}</span>
                {b.label}
              </button>
            ))}
          </div>
          <p className="text-[17px] muted">No account. Nothing shared until you join.</p>
        </Big>
      );
    case "scan":
      return (
        <Big title="Scan" actions={<Btn kind="quiet" onClick={() => dispatch({ t: "back" })} tip="Go back">Back</Btn>}>
          <ScanView st={st} dispatch={dispatch} tall />
        </Big>
      );
    case "type":
      return (
        <Big title="Type code" actions={<Btn kind="quiet" onClick={() => dispatch({ t: "back" })} tip="Go back">Back</Btn>}>
          <CodeForm st={st} dispatch={dispatch} />
        </Big>
      );
    case "codeProblem":
      return (
        <Big
          glyph="!"
          tone="warn"
          title={CODE_PROBLEM[step.reason].title}
          actions={
            <>
              <Btn onClick={() => dispatch({ t: "scan" })} tip="Scan the coach's QR code again">Scan again</Btn>
              <Btn kind="secondary" onClick={() => dispatch({ t: "type" })} tip="Type the code again">Type code</Btn>
            </>
          }
        >
          <p role="alert" className="text-[20px]">{CODE_PROBLEM[step.reason].body}</p>
          <p className="text-[17px]">Nothing was shared.</p>
        </Big>
      );
    case "noConnection":
      return (
        <Big glyph="!" tone="warn" title={step.op === "lookup" ? "No connection" : "Not joined yet"}>
          <NoConnection st={st} dispatch={dispatch} op={step.op} tries={step.tries} />
        </Big>
      );
    case "identity":
      return (
        <Big
          title={st.code === "invite" ? "Is this you?" : "Pick your name"}
          actions={
            <>
              <Btn big onClick={() => dispatch({ t: "confirmIdentity", who: me?.id })} disabled={!me} tip={me ? `Confirm you are ${me.label}` : "Choose your name first"} testid="aa-confirm-identity">
                {me ? "That’s me" : "Choose your name"}
              </Btn>
              <Btn kind="secondary" onClick={() => dispatch({ t: "notMe" })} tip="This is not you: stop here; nothing is shared">Not me</Btn>
            </>
          }
        >
          {st.code === "invite" ? (
            <div className="flex flex-col items-center gap-1 py-4">
              <span className="leading-none font-extrabold num whitespace-nowrap" style={{ fontSize: fitNum(DEMO.marker, 120, 40) }}>{DEMO.marker}</span>
              <span className="text-[34px] font-extrabold text-center leading-tight" data-testid="aa-invitee">{DEMO.athlete}</span>
            </div>
          ) : (
            <RosterPick value={who} onChange={setWho} />
          )}
          <p className="text-[17px]">{DEMO.organization}{DEMO.team ? <> · <span data-testid="aa-team">{DEMO.team}</span></> : null} · {DEMO.session}</p>
          {st.code === "session" && <JoinRequestNote className="text-[17px]" />}
          <p className="text-[15px] muted num [overflow-wrap:anywhere]">{DEMO.server}</p>
        </Big>
      );
    case "disclosure": {
      const c = CARDS[card]!;
      const last = card === CARDS.length - 1;
      return (
        <Big
          title={c.title}
          glyph={c.glyph}
          actions={
            <>
              {last ? (
                <Btn big onClick={() => dispatch({ t: "agree" })} tip="Agree to what this phone shares during this session" testid="aa-agree">I agree</Btn>
              ) : (
                <Btn big onClick={() => setCard(card + 1)} tip="Next: the next of three short cards" testid="aa-next-card">Next</Btn>
              )}
              <Btn kind="secondary" onClick={() => dispatch({ t: "decline" })} tip="Do not join: nothing is shared">Don’t join</Btn>
            </>
          }
        >
          <p className="text-[15px] font-bold tracking-wider" aria-live="polite">
            {card + 1} OF {CARDS.length} · BEFORE YOU JOIN
          </p>
          <p className="text-[24px] leading-snug font-semibold">{c.body}</p>
          {last && <p className="text-[17px]">Not sure? Ask your coach or a parent first.</p>}
          <button type="button" className="min-h-11 text-left text-[17px] font-semibold underline underline-offset-4" aria-expanded={full} onClick={() => setFull(!full)} data-tip="Show or hide the full text from the school's server">
            {full ? "Hide the full text" : "Read the full text"}
          </button>
          {full && <DisclosureText />}
        </Big>
      );
    }
    case "permissions":
      if (step.stage === "approximate" || step.stage === "denied")
        return (
          <Big title="Location" tone="warn">
            <PermissionProblem st={st} dispatch={dispatch} stage={step.stage} />
          </Big>
        );
      return (
        <Big
          glyph="➤"
          title="Location"
          actions={<Btn big onClick={() => dispatch({ t: "askPermission" })} tip="Continue: iPhone asks you about location next" testid="aa-perm-continue">Continue</Btn>}
          overlay={step.stage === "prompt" ? <IosLocationPrompt onAnswer={(answer) => dispatch({ t: "answer", answer })} /> : null}
        >
          <p className="text-[24px] leading-snug font-semibold">Choose “While Using the App”. Keep Precise on.</p>
          <p className="text-[17px]">The blue sign at the top of the screen means Kinetics is using location. Kinetics never asks for Always.</p>
        </Big>
      );
    case "waiting":
      return (
        <Big title="Show your coach" actions={<Btn kind="secondary" onClick={() => dispatch({ t: "restart" })} tip={JOIN_REQUEST_TEXT.cancelTip}>Cancel</Btn>}>
          <p className="leading-none font-extrabold num text-center py-6 whitespace-nowrap" style={{ fontSize: fitNum(DEMO.matchCode, 128, 40) }} data-testid="aa-match" aria-label={`Number ${DEMO.matchCode.split("").join(" ")}`}>{DEMO.matchCode}</p>
          <WaitingConnection st={st} />
          <p className="text-[20px]" aria-live="polite">Your coach checks the same number on their screen and approves. You don’t type it.</p>
          <p className="text-[17px]" data-testid="aa-waiting-note">{JOIN_REQUEST_TEXT.waitingShort}</p>
        </Big>
      );
    case "requestExpired":
      return (
        <Big glyph="!" tone="warn" title="Timed out" actions={<Btn onClick={() => dispatch({ t: "back" })} tip="Start again with a new join request" testid="aa-request-expired-again">Start again</Btn>}>
          <p role="alert" className="text-[20px]" data-testid="aa-request-expired">{JOIN_REQUEST_TEXT.expired}</p>
        </Big>
      );
    case "declined":
      return (
        <Big glyph="✕" tone="warn" title="Not approved" actions={<Btn onClick={() => dispatch({ t: "back" })} tip="Start again from the beginning">Start again</Btn>}>
          <p role="alert" className="text-[20px]">{JOIN_REQUEST_TEXT.declined}</p>
        </Big>
      );
    case "joined":
      return (
        <Big
          glyph="✓"
          title="Ready"
          actions={
            <>
              <Btn big onClick={() => dispatch({ t: "startRecording" })} tip="Start recording: this phone sends its location until you stop or the session ends" testid="aa-start-recording">Start</Btn>
              <Btn kind="quiet" onClick={() => dispatch({ t: "stop", reason: "stoppedByPerson" })} tip="Leave the session without recording">Leave</Btn>
            </>
          }
        >
          <p className="text-[28px] font-extrabold leading-tight">{me?.label} · #{me?.marker}</p>
          <p className="text-[20px]">Start when your coach says so. Then lock the phone and put it in a secure pocket.</p>
          <p className="text-[17px] font-bold"><span aria-hidden="true">! </span>Non-contact training only.</p>
        </Big>
      );
    case "recording": {
      // #194: one derived state: without a position nothing claims recording, precision or delivery.
      const r = recordingStatus(st);
      const stopSheet = confirmStop ? (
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
      ) : null;
      return (
        <Big
          glyph={r.glyph}
          tone={r.tone}
          title={r.title}
          testState
          actions={<Btn big kind="danger" onClick={() => setConfirmStop(true)} tip="Stop sharing: asks you to confirm" testid="aa-stop">■ Stop</Btn>}
          overlay={stopSheet}
        >
          <p className="leading-none font-extrabold num py-4 whitespace-nowrap" style={{ fontSize: fitNum(clock(st.elapsed), 88, 40) }} aria-label={timerLabel(st)} data-testid="aa-timer">{clock(st.elapsed)}</p>
          <p className="text-[22px] font-bold">{r.line}</p>
          {!r.capturing && r.backlog && <p className="text-[19px] font-bold">{r.backlog}.</p>}
          <p className="text-[17px] font-semibold">
            {st.gps ? "➤ Location precise" : "➤ Searching for GPS · not recording"} · {st.strap ? "♥ strap connected" : "♥ no strap (not measured)"}
          </p>
        </Big>
      );
    }
    case "stopped":
      return (
        <Big
          glyph="■"
          tone="off"
          title="Stopped"
          testState
          actions={st.queued > 0 ? <Btn kind="quiet" onClick={() => dispatch({ t: "finish" })} tip="Leave now: readings not yet uploaded are deleted from this phone">Leave now and delete {readings(st.queued)}</Btn> : undefined}
        >
          <p className="text-[22px] font-bold">{STOP_TEXT[step.reason].title}.</p>
          <div className="rounded-[var(--radius-card)] p-4 flex flex-col gap-2" style={{ background: "var(--page)", color: "var(--text)" }}>
            <UploadBar st={st} />
          </div>
        </Big>
      );
    case "done":
      return (
        <Big glyph="✓" title="Tracking off" testState actions={<Btn onClick={() => dispatch({ t: "restart" })} tip="Start again: join another session" testid="aa-again">Done</Btn>}>
          <p className="text-[22px] font-bold">{st.discarded > 0 || st.lapsed > 0 ? "Recording ended." : st.recorded === 0 ? "Nothing was recorded (no GPS position)." : "Everything was uploaded."}</p>
          <Summary st={st} />
          {step.reason === "credentialRefused" && st.discarded > 0 && <p className="text-[17px]">The readings still on this phone were deleted, because the server no longer accepts them.</p>}
          <p className="text-[17px] muted">Nothing from this session is kept on this phone.</p>
        </Big>
      );
  }
}

/** Lock Screen Live Activity: one word, one glyph, the time (#194: the same state as the app). */
export function GlanceActivity({ st }: ScreenProps) {
  const rec = st.step.s === "recording";
  const r = recordingStatus(st);
  const holding = st.queued > 0;
  return (
    <div className="rounded-[22px] p-4 flex flex-wrap items-center gap-x-4 gap-y-1" style={{ background: rec ? (r.tone === "warn" ? "#fcd34d" : "#34d399") : "#f3f4f6", color: "#0b0e13" }} data-testid="aa-activity">
      <span className="text-[40px] font-extrabold leading-none" aria-hidden="true">{rec ? r.glyph : "■"}</span>
      <span className="flex-1 min-w-0 flex flex-col">
        <span className="text-[24px] font-extrabold leading-tight">{rec ? r.title : "Stopped · uploading"}</span>
        {rec && !r.capturing && <span className="text-[15px] font-semibold">Nothing recorded until GPS is back</span>}
        <span className="text-[15px] font-semibold">Kinetics · {holding ? readings(st.queued) + " waiting" : st.recorded === 0 ? "nothing recorded yet" : "all sent"}</span>
      </span>
      <span className="font-extrabold num whitespace-nowrap ml-auto" style={{ fontSize: fitNum(clock(st.elapsed), 28, 64) }} aria-label={timerLabel(st)}>{clock(st.elapsed)}</span>
    </div>
  );
}
