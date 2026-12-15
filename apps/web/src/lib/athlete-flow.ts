import { CODE_ALPHABET, INVITE_CODE_LENGTH, SESSION_CODE_LENGTH, TRACKING_DISCLOSURE, codeShapeOk, formatCode, normalizeCode } from "@kinetics/telemetry";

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
  /**
   * #193: a step that needs the school's server (looking the code up, or sending the join) found no connection.
   * Nothing was looked up or sent; `tries` counts the retries that also found none.
   */
  | { s: "noConnection"; op: "lookup" | "claim"; tries: number }
  | { s: "identity" }
  | { s: "disclosure" }
  | { s: "permissions"; stage: PermStage }
  | { s: "waiting" }
  | { s: "requestExpired" }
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
  /**
   * #189: the athlete this phone joined as (a DEMO_ROSTER id), confirmed on the identity screen. It lives here, above
   * the screens and the Lock Screen, so locking the phone never loses it; a new attempt clears it.
   */
  who: string | null;
  /**
   * #193: the coach answered a session-code join while this phone was offline. The phone learns the answer only
   * when it reconnects (its next check), so it keeps waiting until then.
   */
  coachDecision: "approved" | "declined" | null;
  /** #199: seconds spent waiting for coach approval on the current session-code request (expires at REQUEST_TIMEOUT_S). */
  waitElapsed: number;
  /** #191: the pass (device credential) ran out; nothing more can be uploaded with it. */
  passExpired: boolean;
  /** Simulated heart-rate strap paired. */
  strap: boolean;
  /** Simulated network reachability of the school's server. */
  online: boolean;
  /** Simulated GPS: true once the phone has a usable position; false while it searches (no positions are recorded). */
  gps: boolean;
  /** Seconds since Start (session time), with or without a GPS position (#195: not the time recorded). */
  elapsed: number;
  /** Readings recorded (1 per second, the GPS rate, only while the phone has a position). */
  recorded: number;
  /** Readings the server acknowledged. */
  sent: number;
  /** Readings waiting on the phone. */
  queued: number;
  /** Readings deleted on the phone without upload (device removed: the server refuses them; or the person left). */
  discarded: number;
  /** #191: readings still on the phone when the pass ran out: never uploaded, deleted and counted. */
  lapsed: number;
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
  /** The code came into view (scan) or was typed (#192: a typed code and server must pass `typedCodeProblem`). */
  | { t: "codeRead"; typed?: { code: string; server: string } }
  /** #193: try a server step again after no connection. */
  | { t: "retry" }
  /** `who`: the DEMO_ROSTER id chosen for a session code (an invitation names its athlete). */
  | { t: "confirmIdentity"; who?: string }
  | { t: "notMe" }
  | { t: "agree" }
  | { t: "decline" }
  | { t: "askPermission" }
  | { t: "answer"; answer: "precise" | "approximate" | "denied" }
  | { t: "fixedInSettings" }
  | { t: "coachApproves" }
  | { t: "coachDeclines" }
  /** #199: the pending session-code join request timed out after 10 minutes without approval. */
  | { t: "requestExpires" }
  | { t: "startRecording" }
  | { t: "stop"; reason: StopReason }
  /** #191: the pass's time runs out (while joined, recording or uploading). */
  | { t: "passExpires" }
  | { t: "tick"; seconds: number }
  | { t: "finish" };

/** Readings uploaded per second while finishing (a batch holds at most 500; one batch every 2 s is assumed). */
export const DRAIN_PER_SECOND = 250;
/** #199: pending session-code join requests expire after 10 minutes without coach approval. */
export const REQUEST_TIMEOUT_S = 600;

export const initialFlow = (code: CodeCase = "invite", strap = false, online = true, gps = true, attempt = 0): FlowState => ({
  step: { s: "start" },
  attempt,
  code,
  who: null,
  coachDecision: null,
  waitElapsed: 0,
  passExpired: false,
  strap,
  online,
  gps,
  elapsed: 0,
  recorded: 0,
  sent: 0,
  queued: 0,
  discarded: 0,
  lapsed: 0,
});

/** Steps before the device holds a credential: leaving shares nothing. */
const BEFORE_JOIN: StepName[] = ["start", "scan", "type", "codeProblem", "noConnection", "identity", "disclosure", "permissions", "waiting", "requestExpired", "declined"];
export const sharesNothingYet = (s: FlowState) => BEFORE_JOIN.includes(s.step.s);

export function flowReducer(st: FlowState, a: FlowAction): FlowState {
  const at = st.step.s;
  // Returning to the first screen ends the attempt: a new one starts with nothing chosen or agreed.
  const go = (step: Step): FlowState =>
    step.s === "start" && at !== "start"
      ? { ...st, step, attempt: st.attempt + 1, who: null, coachDecision: null, waitElapsed: 0 }
      : { ...st, step };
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
      // A phone that reconnects while waiting checks with the server and receives the coach's answer (#193).
      if (a.on && at === "waiting" && st.coachDecision)
        return { ...st, online: true, coachDecision: null, waitElapsed: 0, step: { s: st.coachDecision === "approved" ? "joined" : "declined" } };
      return { ...st, online: a.on };
    case "scan":
      return at === "start" || at === "type" || at === "codeProblem" ? go({ s: "scan" }) : st;
    case "type":
      return at === "start" || at === "scan" || at === "codeProblem" ? go({ s: "type" }) : st;
    case "back":
      if (at === "scan" || at === "type" || at === "codeProblem" || at === "declined" || at === "requestExpired" || at === "noConnection") return go({ s: "start" });
      if (at === "disclosure") return go({ s: "identity" });
      if (at === "permissions") return go({ s: "disclosure" });
      return st;
    case "codeRead":
      if (at !== "scan" && at !== "type") return st;
      // #192: a typed code and address that do not pass the checks never advance (the form says why).
      if (a.typed && typedCodeProblem(st.code, a.typed.code, a.typed.server)) return st;
      // #193: the lookup needs the server; offline, nothing is looked up or shown.
      if (!st.online) return go({ s: "noConnection", op: "lookup", tries: 0 });
      return lookedUp(st);
    case "retry": {
      if (st.step.s !== "noConnection") return st;
      if (!st.online) return { ...st, step: { ...st.step, tries: st.step.tries + 1 } };
      return st.step.op === "lookup" ? lookedUp(st) : afterPermission(st);
    }
    case "confirmIdentity": {
      if (at !== "identity") return st;
      // An invitation names its athlete; a session code needs one of the roster's names.
      const who = st.code === "invite" ? INVITEE.id : a.who;
      if (!who || !DEMO_ROSTER.some((r) => r.id === who)) return st;
      return { ...st, step: { s: "disclosure" }, who };
    }
    case "notMe":
    case "decline":
      return at === "identity" || at === "disclosure" || at === "permissions" || at === "noConnection" ? go({ s: "start" }) : st;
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
    case "coachDeclines": {
      // One answer per request. Offline, the coach's answer waits on the server until this phone checks again (#193).
      // Once expired (step.s === "requestExpired"), any late approval is ignored (#199).
      if (at !== "waiting" || st.coachDecision) return st;
      const decision = a.t === "coachApproves" ? "approved" : "declined";
      if (!st.online) return { ...st, coachDecision: decision };
      return go({ s: decision === "approved" ? "joined" : "declined" });
    }
    case "requestExpires":
      // #199: pending request times out after 10 minutes without coach approval. Terminal: late approval cannot join.
      return at === "waiting" ? { ...st, waitElapsed: REQUEST_TIMEOUT_S, coachDecision: null, step: { s: "requestExpired" } } : st;
    case "startRecording":
      return at === "joined" ? go({ s: "recording" }) : st;
    case "stop": {
      if (a.reason === "credentialExpired") return passRunsOut(st);
      if (at === "joined") return go({ s: "done", reason: a.reason });
      if (at !== "recording") return st;
      // A removed device's credential is refused: what is still on the phone can never be accepted and is deleted.
      if (a.reason === "credentialRefused") return { ...st, step: { s: "done", reason: a.reason }, discarded: st.queued, queued: 0 };
      // #190: with nothing left to upload the receipt follows at once, online or not.
      if (st.queued === 0) return go({ s: "done", reason: a.reason });
      return go({ s: "stopped", reason: a.reason });
    }
    case "passExpires":
      return passRunsOut(st);
    case "tick": {
      const n = Math.max(0, Math.floor(a.seconds));
      if (n === 0) return st;
      if (at === "waiting") {
        // #199: advancing the clock while waiting expires the pending request at 10 minutes (REQUEST_TIMEOUT_S).
        const waitElapsed = st.waitElapsed + n;
        if (waitElapsed >= REQUEST_TIMEOUT_S) {
          return { ...st, waitElapsed: REQUEST_TIMEOUT_S, coachDecision: null, step: { s: "requestExpired" } };
        }
        return { ...st, waitElapsed };
      }
      if (at === "recording") {
        // Without a usable position nothing is recorded: the time runs, the reading count does not.
        if (!st.gps) return { ...st, elapsed: st.elapsed + n, sent: st.online ? st.sent + st.queued : st.sent, queued: st.online ? 0 : st.queued };
        const queued = st.queued + n;
        return st.online
          ? { ...st, elapsed: st.elapsed + n, recorded: st.recorded + n, sent: st.sent + queued, queued: 0 }
          : { ...st, elapsed: st.elapsed + n, recorded: st.recorded + n, queued };
      }
      if (at === "stopped" && st.queued === 0) return { ...st, step: { s: "done", reason: st.step.reason } };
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
const afterPermission = (st: FlowState): FlowState => {
  // #193: joining sends the claim to the server; offline, nothing is sent.
  if (!st.online) return { ...st, step: { s: "noConnection", op: "claim", tries: 0 } };
  return { ...st, step: st.code === "session" ? { s: "waiting" } : { s: "joined" }, coachDecision: null, waitElapsed: 0 };
};

/** The server's answer to a code lookup (online only). */
const lookedUp = (st: FlowState): FlowState =>
  st.code === "wrong" || st.code === "expired" || st.code === "used" ? { ...st, step: { s: "codeProblem", reason: st.code } } : { ...st, step: { s: "identity" } };

/**
 * #191: the pass runs out (docs/ios/architecture.md §6, "Pass expired on the phone's clock"). Recording stops and
 * uploading ends at that instant, online or not: whatever is still on the phone can never be accepted with this pass,
 * so it is deleted and counted (`lapsed`), never reported as uploaded. While uploading after another stop, that stop
 * stays the reason shown; the receipt adds what the expiry left unsent.
 */
function passRunsOut(st: FlowState): FlowState {
  const at = st.step.s;
  if (at === "joined") return { ...st, step: { s: "done", reason: "credentialExpired" }, passExpired: true };
  if (at === "recording") return { ...st, step: { s: "done", reason: "credentialExpired" }, passExpired: true, lapsed: st.lapsed + st.queued, queued: 0 };
  if (at === "stopped") return { ...st, step: { s: "done", reason: st.step.reason }, passExpired: true, lapsed: st.lapsed + st.queued, queued: 0 };
  return st;
}

/* ---- #192: typed codes. The preview resolves only its own synthetic examples and never contacts a typed address. ---- */

/** The code the coach shows in each scenario (synthetic). Expired and used are the invitation, too late or again. */
export function scenarioCode(code: CodeCase): string {
  return code === "session" ? DEMO.sessionCode : code === "wrong" ? DEMO.wrongCode : DEMO.inviteCode;
}

/** A typed server address, as it would be compared: no scheme, no trailing slash, lower case. */
export const normalizeServer = (s: string) => s.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");

/**
 * Why a typed code and server cannot be used, or null. The shape follows the shared rules (`codeShapeOk`: 6 or 8
 * characters of the code alphabet). The preview then accepts only the chosen scenario's own code and its one
 * simulated server, so a session code always needs the coach's match and an invitation always names its athlete.
 */
export function typedCodeProblem(scenario: CodeCase, code: string, server: string): string | null {
  if (normalizeServer(server) === "") return "Type the address of your school's Kinetics server.";
  if (normalizeServer(server) !== DEMO.server)
    return `This preview has one simulated school server, ${DEMO.server}. It never contacts an address you type.`;
  const c = normalizeCode(code);
  if (c === "") return "Type the code from your coach.";
  if (![...c].every((ch) => CODE_ALPHABET.includes(ch))) return "Use only letters and numbers, without 0, O, 1, I or L.";
  if (c.length !== SESSION_CODE_LENGTH && c.length !== INVITE_CODE_LENGTH)
    return `A code has ${SESSION_CODE_LENGTH} characters (session code) or ${INVITE_CODE_LENGTH} (invitation).`;
  if (!codeShapeOk(c)) return "That is not a code from Kinetics.";
  const expected = scenarioCode(scenario);
  if (c !== normalizeCode(expected)) {
    const label = CODE_CASES.find((x) => x.id === scenario)!.label;
    return `In this preview, the “${label}” case uses the code ${expected}. To try another code, choose another case under “The coach's code”.`;
  }
  return null;
}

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
  /** A well-formed code that does not exist (the "Wrong" case). */
  wrongCode: formatCode("7KQM4XPF"),
  codeUntil: "4:15 PM",
  credentialUntil: "10:00 PM",
  disclosure: TRACKING_DISCLOSURE,
} as const;

/** The synthetic roster of the demo session. An invitation is for the first entry. */
export const DEMO_ROSTER = [
  { id: "a11", label: DEMO.athlete, marker: DEMO.marker },
  { id: "a4", label: "Alex Kim", marker: "4" },
  { id: "a22", label: "Jordan Lee", marker: "22" },
] as const;
export type RosterEntry = (typeof DEMO_ROSTER)[number];
export const INVITEE: RosterEntry = DEMO_ROSTER[0];
/** #189: the athlete this phone joined as, once confirmed (null before). */
export const joinedAs = (st: FlowState): RosterEntry | null => DEMO_ROSTER.find((r) => r.id === st.who) ?? null;

/**
 * #194: what recording means right now, derived once and used by every concept's recording screen and Lock Screen.
 * Without a GPS position nothing is captured, so nothing claims "Recording", precision or delivery then.
 */
export interface RecordingStatus {
  kind: "searching" | "lost" | "holding" | "sending" | "starting";
  /** A reading is taken every second (the phone has a position). */
  capturing: boolean;
  tone: "ok" | "warn";
  glyph: string;
  title: string;
  line: string;
  /** Readings waiting on the phone, said in words (null when none). */
  backlog: string | null;
}
export function recordingStatus(st: FlowState): RecordingStatus {
  const backlog = st.queued > 0 ? `${st.queued.toLocaleString("en-US")} reading${st.queued === 1 ? "" : "s"} on this phone, waiting to upload` : null;
  if (!st.gps)
    return st.recorded === 0
      ? { kind: "searching", capturing: false, tone: "warn", glyph: "!", title: "Waiting for GPS", line: "Stay outdoors, away from buildings. Nothing is recorded until the position is good.", backlog }
      : { kind: "lost", capturing: false, tone: "warn", glyph: "!", title: "Waiting for GPS", line: "Position lost. Nothing is recorded until it is back.", backlog };
  if (!st.online)
    return {
      kind: "holding",
      capturing: true,
      tone: "warn",
      glyph: "!",
      title: "Recording · on phone",
      line: st.queued > 0 ? `No connection. ${st.queued.toLocaleString("en-US")} reading${st.queued === 1 ? "" : "s"} kept on this phone; they upload when it can.` : "No connection. Readings stay on this phone until it can upload.",
      backlog,
    };
  if (st.recorded === 0) return { kind: "starting", capturing: true, tone: "ok", glyph: "●", title: "Recording", line: "The first reading is taken in a moment.", backlog };
  return { kind: "sending", capturing: true, tone: "ok", glyph: "●", title: "Recording", line: "✓ Sent to your coach", backlog };
}

/** #195: the timer's accessible name says whether time is being recorded or only passing. */
export const timerLabel = (st: FlowState) =>
  st.step.s === "recording" && !st.gps ? `Session time ${clock(st.elapsed)}; not recording: waiting for GPS` : `Session time ${clock(st.elapsed)}`;

/**
 * #200: concise status text for a dedicated polite live region. Intentionally omits the per-second elapsed timer and
 * changing queued/uploaded counts so unchanged ticks never trigger speech or DOM mutations inside `aria-live="polite"`.
 * Transitions (GPS loss/recovery, offline/online, stop, completion) produce one concise announcement.
 */
export function statusAnnouncement(st: FlowState): string {
  switch (st.step.s) {
    case "recording":
      if (!st.gps) {
        return st.recorded === 0
          ? "Waiting for GPS. Nothing is recorded until the position is good."
          : "Waiting for GPS. Position lost. Nothing is recorded until it is back.";
      }
      if (!st.online) {
        return "Recording on phone. No connection; readings stay on this phone until it can upload.";
      }
      return "Recording. Sending to your coach.";
    case "stopped":
      return st.online
        ? `${STOP_TEXT[st.step.reason].title}. Finishing upload.`
        : `${STOP_TEXT[st.step.reason].title}. No connection; readings stay on this phone until it can upload.`;
    case "done":
      return "Tracking is off. Kinetics is not using your location.";
    default:
      return "";
  }
}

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
  expired: "Your join request ran out after 10 minutes without coach approval. No location was recorded or sent. Ask your coach for a current session code and start again to send a new request.",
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
    case "requestExpired":
    case "declined":
      return 4;
    default:
      return null;
  }
}
