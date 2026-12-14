import { TRACKING_DISCLOSURE, formatCode } from "@kinetics/telemetry";

/*
 * P08-M02: the athlete app's workflow as a state machine, shared by the three design concepts. It is a design
 * preview: nothing here talks to a server or reads a sensor. Every value is synthetic and labelled so on screen.
 * The steps and stop reasons follow the planned iOS app (docs/ios/architecture.md §4–§6, KineticsCore RecordingGate).
 */

/** What the coach's code turns out to be (chosen in the preview controls). */
export type CodeCase = "invite" | "session" | "wrong" | "expired" | "used";
export const CODE_CASES: { id: CodeCase; label: string; tip: string }[] = [
  { id: "invite", label: "Invitation", tip: "The code is an invitation for one athlete: joining needs no approval" },
  { id: "session", label: "Session code", tip: "The code is a session code: the coach approves each join by matching a 4-digit number" },
  { id: "wrong", label: "Wrong", tip: "The code does not exist (typo or wrong QR code)" },
  { id: "expired", label: "Expired", tip: "The code's time ran out" },
  { id: "used", label: "Used", tip: "The invitation was already used on another device" },
];

/** Why recording stopped: the same reasons as KineticsCore's StopReason. */
export type StopReason = "stoppedByPerson" | "sessionEnded" | "credentialRefused" | "credentialExpired" | "permissionWithdrawn";

export type PermStage = "explain" | "prompt" | "approximate" | "denied";
export type Step =
  | { s: "start" }
  | { s: "scan" }
  | { s: "type" }
  | { s: "codeProblem"; reason: "wrong" | "expired" | "used" }
  | { s: "identity" }
  | { s: "disclosure" }
  | { s: "permissions"; stage: PermStage }
  | { s: "waiting" }
  | { s: "declined" }
  | { s: "joined" }
  | { s: "recording" }
  | { s: "stopped"; reason: StopReason }
  | { s: "done"; reason: StopReason };
export type StepName = Step["s"];

export interface FlowState {
  step: Step;
  /**
   * The join attempt (#188). It changes every time the flow returns to the first screen (Not me, Don't join, a
   * declined or refused join, Back, Restart, a new code), so the screens can scope the chosen name, the disclosure
   * progress and the agreement to one attempt: nothing chosen or agreed in an earlier attempt survives.
   */
  attempt: number;
  code: CodeCase;
  /** Simulated heart-rate strap paired. */
  strap: boolean;
  /** Simulated network reachability of the school's server. */
  online: boolean;
  /** Simulated GPS: true once the phone has a usable position; false while it searches (no positions are recorded). */
  gps: boolean;
  /** Seconds recorded. */
  elapsed: number;
  /** Readings recorded (1 per second, the GPS rate). */
  recorded: number;
  /** Readings the server acknowledged. */
  sent: number;
  /** Readings waiting on the phone. */
  queued: number;
  /** Readings deleted on the phone without upload (device removed: the server refuses them). */
  discarded: number;
}

export type FlowAction =
  | { t: "restart" }
  | { t: "setCode"; code: CodeCase }
  | { t: "setStrap"; on: boolean }
  | { t: "setOnline"; on: boolean }
  | { t: "setGps"; on: boolean }
  | { t: "scan" }
  | { t: "type" }
  | { t: "back" }
  | { t: "codeRead" }
  | { t: "confirmIdentity" }
  | { t: "notMe" }
  | { t: "agree" }
  | { t: "decline" }
  | { t: "askPermission" }
  | { t: "answer"; answer: "precise" | "approximate" | "denied" }
  | { t: "fixedInSettings" }
  | { t: "coachApproves" }
  | { t: "coachDeclines" }
  | { t: "startRecording" }
  | { t: "stop"; reason: StopReason }
  | { t: "tick"; seconds: number }
  | { t: "finish" };

/** Readings uploaded per second while finishing (a batch holds at most 500; one batch every 2 s is assumed). */
export const DRAIN_PER_SECOND = 250;

export const initialFlow = (code: CodeCase = "invite", strap = false, online = true, gps = true, attempt = 0): FlowState => ({
  step: { s: "start" },
  attempt,
  code,
  strap,
  online,
  gps,
  elapsed: 0,
  recorded: 0,
  sent: 0,
  queued: 0,
  discarded: 0,
});

/** Steps before the device holds a credential: leaving shares nothing. */
const BEFORE_JOIN: StepName[] = ["start", "scan", "type", "codeProblem", "identity", "disclosure", "permissions", "waiting", "declined"];
export const sharesNothingYet = (s: FlowState) => BEFORE_JOIN.includes(s.step.s);

export function flowReducer(st: FlowState, a: FlowAction): FlowState {
  const at = st.step.s;
  // Returning to the first screen ends the attempt: a new one starts with nothing chosen or agreed.
  const go = (step: Step): FlowState => ({ ...st, step, attempt: step.s === "start" && at !== "start" ? st.attempt + 1 : st.attempt });
  switch (a.t) {
    case "restart":
      return initialFlow(st.code, st.strap, st.online, st.gps, st.attempt + 1);
    case "setCode":
      return initialFlow(a.code, st.strap, st.online, st.gps, st.attempt + 1);
    case "setGps":
      return { ...st, gps: a.on };
    case "setStrap":
      return { ...st, strap: a.on };
    case "setOnline":
      return { ...st, online: a.on };
    case "scan":
      return at === "start" || at === "type" || at === "codeProblem" ? go({ s: "scan" }) : st;
    case "type":
      return at === "start" || at === "scan" || at === "codeProblem" ? go({ s: "type" }) : st;
    case "back":
      if (at === "scan" || at === "type" || at === "codeProblem" || at === "declined") return go({ s: "start" });
      if (at === "disclosure") return go({ s: "identity" });
      if (at === "permissions") return go({ s: "disclosure" });
      return st;
    case "codeRead":
      if (at !== "scan" && at !== "type") return st;
      if (st.code === "wrong" || st.code === "expired" || st.code === "used") return go({ s: "codeProblem", reason: st.code });
      return go({ s: "identity" });
    case "confirmIdentity":
      return at === "identity" ? go({ s: "disclosure" }) : st;
    case "notMe":
    case "decline":
      return at === "identity" || at === "disclosure" || at === "permissions" ? go({ s: "start" }) : st;
    case "agree":
      return at === "disclosure" ? go({ s: "permissions", stage: "explain" }) : st;
    case "askPermission":
      return at === "permissions" ? go({ s: "permissions", stage: "prompt" }) : st;
    case "answer":
      if (at !== "permissions") return st;
      if (a.answer === "precise") return afterPermission(st);
      return go({ s: "permissions", stage: a.answer });
    case "fixedInSettings":
      return at === "permissions" ? afterPermission(st) : st;
    case "coachApproves":
      return at === "waiting" ? go({ s: "joined" }) : st;
    case "coachDeclines":
      return at === "waiting" ? go({ s: "declined" }) : st;
    case "startRecording":
      return at === "joined" ? go({ s: "recording" }) : st;
    case "stop": {
      if (at === "joined") return go({ s: "done", reason: a.reason });
      if (at !== "recording") return st;
      // A removed device's credential is refused: what is still on the phone can never be accepted and is deleted.
      if (a.reason === "credentialRefused") return { ...st, step: { s: "done", reason: a.reason }, discarded: st.queued, queued: 0 };
      return go({ s: "stopped", reason: a.reason });
    }
    case "tick": {
      const n = Math.max(0, Math.floor(a.seconds));
      if (n === 0) return st;
      if (at === "recording") {
        // Without a usable position nothing is recorded: the time runs, the reading count does not.
        if (!st.gps) return { ...st, elapsed: st.elapsed + n, sent: st.online ? st.sent + st.queued : st.sent, queued: st.online ? 0 : st.queued };
        const queued = st.queued + n;
        return st.online
          ? { ...st, elapsed: st.elapsed + n, recorded: st.recorded + n, sent: st.sent + queued, queued: 0 }
          : { ...st, elapsed: st.elapsed + n, recorded: st.recorded + n, queued };
      }
      if (at === "stopped" && st.online) {
        const up = Math.min(st.queued, DRAIN_PER_SECOND * n);
        const next = { ...st, sent: st.sent + up, queued: st.queued - up };
        return next.queued === 0 ? { ...next, step: { s: "done", reason: st.step.reason } } : next;
      }
      return st;
    }
    case "finish":
      // From "stopped": the person leaves before the upload finished; what is left is deleted from the phone.
      if (at === "stopped") return { ...st, step: { s: "done", reason: st.step.reason }, discarded: st.queued, queued: 0 };
      return st;
  }
}

/** An invitation is bound to one athlete and joins at once; a session code waits for the coach to match a number. */
const afterPermission = (st: FlowState): FlowState => ({ ...st, step: st.code === "session" ? { s: "waiting" } : { s: "joined" } });

/* ---- Synthetic preview content (labelled synthetic wherever it is shown). ---- */

export const DEMO = {
  server: "kinetics.school.example",
  organization: "Synthetic High School",
  team: "Varsity football (synthetic)",
  session: "Tuesday practice · non-contact conditioning",
  athlete: "Sam Rivera",
  marker: "11",
  inviteCode: formatCode("7KQM4XPD"),
  sessionCode: formatCode("H4T9WM"),
  matchCode: "3852",
  codeUntil: "4:15 PM",
  credentialUntil: "10:00 PM",
  disclosure: TRACKING_DISCLOSURE,
} as const;

/**
 * What the coach sees around a session-code join (audit #198). Sending the request already shows the coach the
 * chosen name and number, a short description of the phone and the match number (`EnrollmentRequest`), so the
 * copy never says "nothing is shared" once it is sent. Tracking is a separate thing: no location is recorded or
 * sent until the coach approves and the athlete presses Start recording.
 */
export const JOIN_REQUEST_TEXT = {
  /** Before the request is sent (session code only; an invitation already names the athlete). */
  review:
    "When you join, your coach gets a join request with the name and number you choose, a short description of this phone (for example “iPhone”) and a 4-digit number to compare. No location is recorded or sent until your coach approves and you press Start recording.",
  waiting: (name: string) =>
    `Your coach can see this join request now: ${name}, this phone’s description and this number. No location is recorded or sent until your coach approves and you press Start recording.`,
  waitingShort: "Your coach sees your name and this number now. No location is recorded until you press Start.",
  expires: "The request ends in 10 minutes if your coach doesn’t approve it.",
  cancelTip: "Cancel: withdraw the join request; no location was recorded",
  declined: "Your coach saw the join request and didn’t approve this phone. No location was recorded or sent.",
} as const;

export const STOP_TEXT: Record<StopReason, { title: string; body: string }> = {
  stoppedByPerson: { title: "You stopped sharing", body: "This phone stopped recording when you asked." },
  sessionEnded: { title: "Your coach ended the session", body: "This phone stopped recording when the session ended." },
  credentialRefused: {
    title: "Your coach removed this phone",
    body: "The server no longer accepts readings from this phone, so recording stopped.",
  },
  credentialExpired: { title: "This phone's permission to join ran out", body: "Recording stopped at the time the coach set." },
  permissionWithdrawn: { title: "Location access was turned off", body: "Recording stopped because Settings no longer allows location." },
};

/** "12:05" for seconds; "1:02:05" past an hour. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Share of the recorded readings the server holds, 0–1 (1 when nothing was recorded). */
export const uploadedShare = (st: FlowState) => (st.recorded === 0 ? 1 : st.sent / st.recorded);

/** Position in the five-step join path, for step indicators (null once joined). */
export const JOIN_STEPS = ["Code", "You", "Sharing", "Location", "Join"] as const;
export function joinStepIndex(step: Step): number | null {
  switch (step.s) {
    case "start":
    case "scan":
    case "type":
    case "codeProblem":
      return 0;
    case "identity":
      return 1;
    case "disclosure":
      return 2;
    case "permissions":
      return 3;
    case "waiting":
    case "declined":
      return 4;
    default:
      return null;
  }
}
