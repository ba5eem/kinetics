import { describe, expect, it } from "vitest";
import {
  DEMO,
  DRAIN_PER_SECOND,
  JOIN_REQUEST_TEXT,
  REQUEST_TIMEOUT_S,
  clock,
  flowReducer,
  initialFlow,
  joinStepIndex,
  joinedAs,
  recordingStatus,
  scenarioCode,
  sharesNothingYet,
  statusAnnouncement,
  timerLabel,
  typedCodeProblem,
  type CodeCase,
  type FlowAction,
  type FlowState,
} from "./athlete-flow";

const run = (st: FlowState, ...actions: FlowAction[]) => actions.reduce(flowReducer, st);
const toJoined = (st: FlowState) =>
  run(st, { t: "type" }, { t: "codeRead" }, { t: "confirmIdentity", who: "a22" }, { t: "agree" }, { t: "askPermission" }, { t: "answer", answer: "precise" });

describe("athlete app flow (P08-M02 preview)", () => {
  it("an invitation joins without approval, in the order of the workflow", () => {
    const seen: string[] = [];
    let st = initialFlow("invite");
    for (const a of [
      { t: "scan" },
      { t: "codeRead" },
      { t: "confirmIdentity" },
      { t: "agree" },
      { t: "askPermission" },
      { t: "answer", answer: "precise" },
      { t: "startRecording" },
    ] as FlowAction[]) {
      st = flowReducer(st, a);
      seen.push(st.step.s === "permissions" ? `permissions:${st.step.stage}` : st.step.s);
    }
    expect(seen).toEqual(["scan", "identity", "disclosure", "permissions:explain", "permissions:prompt", "joined", "recording"]);
  });

  it("a session code waits for the coach's approval or refusal", () => {
    const waiting = toJoined(initialFlow("session"));
    expect(waiting.step.s).toBe("waiting");
    expect(sharesNothingYet(waiting)).toBe(true);
    expect(flowReducer(waiting, { t: "coachApproves" }).step.s).toBe("joined");
    const declined = flowReducer(waiting, { t: "coachDeclines" });
    expect(declined.step.s).toBe("declined");
    expect(flowReducer(declined, { t: "back" }).step.s).toBe("start");
  });

  it("wrong, expired and used codes stop before anything is shown or shared", () => {
    for (const code of ["wrong", "expired", "used"] as const) {
      const st = run(initialFlow(code), { t: "type" }, { t: "codeRead" });
      expect(st.step).toEqual({ s: "codeProblem", reason: code });
      expect(flowReducer(st, { t: "confirmIdentity" })).toBe(st);
    }
  });

  it("approximate or denied location does not join; fixing it in Settings does", () => {
    const asked = run(initialFlow("invite"), { t: "type" }, { t: "codeRead" }, { t: "confirmIdentity" }, { t: "agree" }, { t: "askPermission" });
    for (const answer of ["approximate", "denied"] as const) {
      const st = flowReducer(asked, { t: "answer", answer });
      expect(st.step).toEqual({ s: "permissions", stage: answer });
      expect(flowReducer(st, { t: "startRecording" })).toBe(st);
      expect(flowReducer(st, { t: "fixedInSettings" }).step.s).toBe("joined");
    }
  });

  it("not me / do not agree goes back to the start, sharing nothing", () => {
    const id = run(initialFlow(), { t: "scan" }, { t: "codeRead" });
    expect(flowReducer(id, { t: "notMe" }).step.s).toBe("start");
    expect(flowReducer(flowReducer(id, { t: "confirmIdentity" }), { t: "decline" }).step.s).toBe("start");
  });

  it("records one reading a second; offline readings wait on the phone and go when back online", () => {
    let st = run(toJoined(initialFlow()), { t: "startRecording" }, { t: "tick", seconds: 10 });
    expect(st).toMatchObject({ elapsed: 10, recorded: 10, sent: 10, queued: 0 });
    st = run(st, { t: "setOnline", on: false }, { t: "tick", seconds: 30 });
    expect(st).toMatchObject({ elapsed: 40, recorded: 40, sent: 10, queued: 30 });
    st = run(st, { t: "setOnline", on: true }, { t: "tick", seconds: 1 });
    expect(st).toMatchObject({ recorded: 41, sent: 41, queued: 0 });
  });

  it("after a stop, what is left uploads, then the flow is done with the stop reason", () => {
    let st = run(toJoined(initialFlow()), { t: "startRecording" }, { t: "setOnline", on: false }, { t: "tick", seconds: 600 });
    st = flowReducer(st, { t: "stop", reason: "sessionEnded" });
    expect(st.step).toEqual({ s: "stopped", reason: "sessionEnded" });
    st = flowReducer(st, { t: "tick", seconds: 1 });
    expect(st.queued).toBe(600); // still offline: nothing drains
    st = run(st, { t: "setOnline", on: true }, { t: "tick", seconds: 1 });
    expect(st.queued).toBe(600 - DRAIN_PER_SECOND);
    st = flowReducer(st, { t: "tick", seconds: 2 });
    expect(st.step).toEqual({ s: "done", reason: "sessionEnded" });
    expect(st).toMatchObject({ recorded: 600, sent: 600, queued: 0, discarded: 0 });
    expect(flowReducer(st, { t: "tick", seconds: 5 })).toBe(st); // stopped means stopped
  });

  it("a removed device deletes what it could not upload; leaving early deletes the rest too", () => {
    const rec = run(toJoined(initialFlow()), { t: "startRecording" }, { t: "setOnline", on: false }, { t: "tick", seconds: 20 });
    const removed = flowReducer(rec, { t: "stop", reason: "credentialRefused" });
    expect(removed.step).toEqual({ s: "done", reason: "credentialRefused" });
    expect(removed).toMatchObject({ queued: 0, discarded: 20, sent: 0 });
    const left = run(rec, { t: "stop", reason: "stoppedByPerson" }, { t: "finish" });
    expect(left).toMatchObject({ step: { s: "done", reason: "stoppedByPerson" }, discarded: 20, queued: 0 });
  });

  it("the step indicator and clock", () => {
    expect(joinStepIndex({ s: "type" })).toBe(0);
    expect(joinStepIndex({ s: "permissions", stage: "denied" })).toBe(3);
    expect(joinStepIndex({ s: "recording" })).toBeNull();
    expect(clock(0)).toBe("0:00");
    expect(clock(605)).toBe("10:05");
    expect(clock(3725)).toBe("1:02:05");
  });
});

describe("waiting for GPS (P08-M02 refinement)", () => {
  it("records nothing until the phone has a position, and nothing while it searches again", () => {
    let st = run(toJoined(initialFlow("invite", false, true, false)), { t: "startRecording" }, { t: "tick", seconds: 20 });
    expect(st).toMatchObject({ step: { s: "recording" }, elapsed: 20, recorded: 0, sent: 0 });
    st = run(st, { t: "setGps", on: true }, { t: "tick", seconds: 10 });
    expect(st).toMatchObject({ elapsed: 30, recorded: 10, sent: 10 });
    st = run(st, { t: "setOnline", on: false }, { t: "tick", seconds: 5 }, { t: "setGps", on: false }, { t: "tick", seconds: 5 });
    expect(st).toMatchObject({ elapsed: 40, recorded: 15, queued: 5 });
    st = run(st, { t: "setOnline", on: true }, { t: "tick", seconds: 1 });
    expect(st).toMatchObject({ recorded: 15, sent: 15, queued: 0 }); // queued readings still upload while searching
  });

  it("restart keeps the scenario, including GPS", () => {
    const st = run(initialFlow("session", true, false, false), { t: "scan" }, { t: "restart" });
    expect(st).toMatchObject({ step: { s: "start" }, code: "session", strap: true, online: false, gps: false });
  });
});

describe("join attempts (#188)", () => {
  const run = (st: FlowState, ...as: FlowAction[]) => as.reduce(flowReducer, st);
  const toIdentity = (st: FlowState) => run(st, { t: "scan" }, { t: "codeRead" });
  it("every return to the first screen starts a new attempt", () => {
    const s0 = initialFlow("session");
    const id = toIdentity(s0);
    expect(id.attempt).toBe(s0.attempt); // moving forward stays in the attempt
    const notMe = run(id, { t: "notMe" });
    expect(notMe.step.s).toBe("start");
    expect(notMe.attempt).toBe(s0.attempt + 1);
    const declined = run(toIdentity(notMe), { t: "confirmIdentity", who: "a4" }, { t: "decline" });
    expect(declined.attempt).toBe(notMe.attempt + 1);
    const denied = run(toIdentity(declined), { t: "confirmIdentity", who: "a4" }, { t: "agree" }, { t: "askPermission" }, { t: "answer", answer: "denied" }, { t: "decline" });
    expect(denied.step.s).toBe("start");
    expect(denied.attempt).toBe(declined.attempt + 1);
    const coachNo = run(toIdentity(denied), { t: "confirmIdentity", who: "a4" }, { t: "agree" }, { t: "askPermission" }, { t: "answer", answer: "precise" }, { t: "coachDeclines" }, { t: "back" });
    expect(coachNo.attempt).toBe(denied.attempt + 1);
    expect(run(coachNo, { t: "restart" }).attempt).toBe(coachNo.attempt + 1);
    expect(run(coachNo, { t: "setCode", code: "invite" }).attempt).toBe(coachNo.attempt + 1);
    // Going back within the attempt (permissions → disclosure → identity) keeps it.
    const back = run(toIdentity(s0), { t: "confirmIdentity", who: "a4" }, { t: "agree" }, { t: "back" }, { t: "back" });
    expect(back.step.s).toBe("identity");
    expect(back.attempt).toBe(s0.attempt);
  });
});

/** Every reading recorded is accounted for exactly once (#191, #195). */
const balanced = (st: FlowState) => expect(st.sent + st.queued + st.discarded + st.lapsed).toBe(st.recorded);

describe("identity above the screens (#189)", () => {
  it("keeps the confirmed athlete through recording and the receipt; a new attempt clears it", () => {
    const rec = run(toJoined(initialFlow("session")), { t: "coachApproves" }, { t: "startRecording" }, { t: "tick", seconds: 5 });
    expect(joinedAs(rec)).toMatchObject({ label: "Jordan Lee", marker: "22" });
    const done = run(rec, { t: "stop", reason: "credentialRefused" });
    expect(done.step.s).toBe("done");
    expect(joinedAs(done)?.label).toBe("Jordan Lee");
    expect(run(done, { t: "restart" }).who).toBeNull();
    expect(run(done, { t: "setCode", code: "invite" }).who).toBeNull();
    // An invitation is always its own athlete, whatever is sent.
    const inv = run(initialFlow("invite"), { t: "scan" }, { t: "codeRead" }, { t: "confirmIdentity", who: "a22" });
    expect(joinedAs(inv)?.label).toBe(DEMO.athlete);
  });

  it("a session code needs a roster name to continue; Not me forgets it", () => {
    const id = run(initialFlow("session"), { t: "scan" }, { t: "codeRead" });
    expect(flowReducer(id, { t: "confirmIdentity" })).toBe(id);
    expect(flowReducer(id, { t: "confirmIdentity", who: "nobody" })).toBe(id);
    const chosen = flowReducer(id, { t: "confirmIdentity", who: "a4" });
    expect(chosen).toMatchObject({ step: { s: "disclosure" }, who: "a4" });
    expect(run(chosen, { t: "decline" }).who).toBeNull();
  });
});

describe("stopping with nothing to upload (#190)", () => {
  it("offline with no fix at all: straight to the receipt", () => {
    const st = run(toJoined(initialFlow("invite", false, true, false)), { t: "startRecording" }, { t: "setOnline", on: false }, { t: "tick", seconds: 60 }, { t: "stop", reason: "stoppedByPerson" });
    expect(st.step).toEqual({ s: "done", reason: "stoppedByPerson" });
    expect(st).toMatchObject({ elapsed: 60, recorded: 0, sent: 0, queued: 0 });
  });
  it("offline after every reading was acknowledged: straight to the receipt, keeping the reason and counts", () => {
    const st = run(toJoined(initialFlow()), { t: "startRecording" }, { t: "tick", seconds: 30 }, { t: "setOnline", on: false }, { t: "stop", reason: "sessionEnded" });
    expect(st.step).toEqual({ s: "done", reason: "sessionEnded" });
    expect(st).toMatchObject({ recorded: 30, sent: 30, queued: 0 });
    balanced(st);
  });
  it("a non-empty offline queue still waits for a connection", () => {
    const st = run(toJoined(initialFlow()), { t: "startRecording" }, { t: "setOnline", on: false }, { t: "tick", seconds: 30 }, { t: "stop", reason: "stoppedByPerson" }, { t: "tick", seconds: 10 });
    expect(st.step).toEqual({ s: "stopped", reason: "stoppedByPerson" });
    expect(st.queued).toBe(30);
  });
});

describe("the pass running out (#191)", () => {
  const offlineRec = () => run(toJoined(initialFlow()), { t: "startRecording" }, { t: "tick", seconds: 10 }, { t: "setOnline", on: false }, { t: "tick", seconds: 60 });
  it("before a stop: recording ends, the queue is never reported as uploaded, even after reconnecting", () => {
    const st = run(offlineRec(), { t: "passExpires" });
    expect(st.step).toEqual({ s: "done", reason: "credentialExpired" });
    expect(st).toMatchObject({ sent: 10, queued: 0, lapsed: 60, passExpired: true });
    const later = run(st, { t: "setOnline", on: true }, { t: "tick", seconds: 5 });
    expect(later.sent).toBe(10);
    balanced(later);
    // The coach control and the stop reason behave the same.
    expect(run(offlineRec(), { t: "stop", reason: "credentialExpired" })).toEqual(st);
  });
  it("while draining: what was uploaded stays, the rest is deleted and counted, the first stop reason is kept", () => {
    let st = run(offlineRec(), { t: "stop", reason: "sessionEnded" }, { t: "setOnline", on: true });
    // A larger backlog, so the expiry lands mid-upload.
    st = { ...st, recorded: st.recorded + 1000, queued: st.queued + 1000 };
    st = run(st, { t: "tick", seconds: 1 });
    expect(st.step.s).toBe("stopped");
    const sentBefore = st.sent;
    st = run(st, { t: "passExpires" }, { t: "tick", seconds: 10 });
    expect(st.step).toEqual({ s: "done", reason: "sessionEnded" });
    expect(st.sent).toBe(sentBefore);
    expect(st.lapsed).toBe(1060 - DRAIN_PER_SECOND);
    balanced(st);
  });
  it("after the queue emptied: nothing changes", () => {
    const done = run(toJoined(initialFlow()), { t: "startRecording" }, { t: "tick", seconds: 10 }, { t: "stop", reason: "stoppedByPerson" });
    expect(done.step.s).toBe("done");
    expect(flowReducer(done, { t: "passExpires" })).toBe(done);
  });
  it("removal, expiry and a normal stop stay distinct", () => {
    const removed = run(offlineRec(), { t: "stop", reason: "credentialRefused" });
    expect(removed).toMatchObject({ discarded: 60, lapsed: 0, passExpired: false });
    const expired = run(offlineRec(), { t: "passExpires" });
    expect(expired).toMatchObject({ discarded: 0, lapsed: 60 });
    const stopped = run(offlineRec(), { t: "stop", reason: "stoppedByPerson" }, { t: "setOnline", on: true }, { t: "tick", seconds: 1 });
    expect(stopped).toMatchObject({ discarded: 0, lapsed: 0, sent: 70, step: { s: "done", reason: "stoppedByPerson" } });
    for (const st of [removed, expired, stopped]) balanced(st);
  });
});

describe("typed codes (#192)", () => {
  const cases: CodeCase[] = ["invite", "session", "wrong", "expired", "used"];
  it("refuses malformed codes, other characters and other lengths", () => {
    for (const bad of ["0000000", "ABCDEFG", "ABCDE", "ABCDEFGHJ", "7KQM4XPD9", "H4T9W", "H4T-9WO", "7KQM-4XP!", "", "IIIIII", "7KQM 4XP"]) {
      for (const c of cases) expect(typedCodeProblem(c, bad, DEMO.server), `${c} ${bad}`).not.toBeNull();
    }
  });
  it("accepts only the chosen case's code, normalised, and only the simulated server", () => {
    for (const c of cases) {
      expect(typedCodeProblem(c, scenarioCode(c), DEMO.server)).toBeNull();
      expect(typedCodeProblem(c, scenarioCode(c).toLowerCase().replace("-", " "), ` https://${DEMO.server.toUpperCase()}/ `)).toBeNull();
      expect(typedCodeProblem(c, scenarioCode(c), "other.school.example")).toMatch(/one simulated school server/);
    }
    // The session code under the invitation case (and the other way round) is refused, never resolved to the other.
    expect(typedCodeProblem("invite", DEMO.sessionCode, DEMO.server)).toMatch(/uses the code/);
    expect(typedCodeProblem("session", DEMO.inviteCode, DEMO.server)).toMatch(/uses the code/);
  });
  it("the reducer never advances on a refused typed code; the session code always needs the coach", () => {
    const typing = run(initialFlow("invite"), { t: "type" });
    expect(flowReducer(typing, { t: "codeRead", typed: { code: "0000000", server: DEMO.server } })).toBe(typing);
    expect(flowReducer(typing, { t: "codeRead", typed: { code: DEMO.sessionCode, server: DEMO.server } })).toBe(typing);
    expect(flowReducer(typing, { t: "codeRead", typed: { code: DEMO.inviteCode, server: "other.school.example" } })).toBe(typing);
    const session = run(initialFlow("session"), { t: "type" }, { t: "codeRead", typed: { code: DEMO.sessionCode, server: DEMO.server } }, { t: "confirmIdentity", who: "a22" }, { t: "agree" }, { t: "askPermission" }, { t: "answer", answer: "precise" });
    expect(session.step.s).toBe("waiting");
  });
});

describe("no connection before joining (#193)", () => {
  it("an offline lookup shows nothing from the server; retry works once online, without a second join", () => {
    let st = run(initialFlow("invite", false, false), { t: "scan" }, { t: "codeRead" });
    expect(st.step).toEqual({ s: "noConnection", op: "lookup", tries: 0 });
    expect(sharesNothingYet(st)).toBe(true);
    expect(flowReducer(st, { t: "confirmIdentity" })).toBe(st);
    st = flowReducer(st, { t: "retry" });
    expect(st.step).toEqual({ s: "noConnection", op: "lookup", tries: 1 });
    st = run(st, { t: "setOnline", on: true }, { t: "retry" });
    expect(st.step.s).toBe("identity");
    expect(flowReducer(st, { t: "retry" })).toBe(st);
  });
  it("typed while offline: the same", () => {
    const st = run(initialFlow("session", false, false), { t: "type" }, { t: "codeRead", typed: { code: DEMO.sessionCode, server: DEMO.server } });
    expect(st.step.s).toBe("noConnection");
  });
  it("an offline join is not sent; Don't join returns to the start", () => {
    const asked = run(initialFlow("invite"), { t: "scan" }, { t: "codeRead" }, { t: "confirmIdentity" }, { t: "agree" }, { t: "askPermission" }, { t: "setOnline", on: false });
    const st = flowReducer(asked, { t: "answer", answer: "precise" });
    expect(st.step).toEqual({ s: "noConnection", op: "claim", tries: 0 });
    expect(flowReducer(st, { t: "startRecording" })).toBe(st);
    expect(run(st, { t: "decline" }).step.s).toBe("start");
    expect(run(st, { t: "setOnline", on: true }, { t: "retry" }).step.s).toBe("joined");
  });
  it("an approval given while the phone is offline reaches it only when it reconnects, once", () => {
    const waiting = toJoined(initialFlow("session"));
    let st = run(waiting, { t: "setOnline", on: false }, { t: "coachApproves" });
    expect(st).toMatchObject({ step: { s: "waiting" }, coachDecision: "approved" });
    expect(flowReducer(st, { t: "startRecording" })).toBe(st);
    expect(flowReducer(st, { t: "coachDeclines" })).toBe(st); // one answer per request
    st = run(st, { t: "setOnline", on: true });
    expect(st).toMatchObject({ step: { s: "joined" }, online: true, coachDecision: null });
    expect(run(st, { t: "setOnline", on: false }, { t: "setOnline", on: true }).step.s).toBe("joined");
    // Declined while offline, and cancelling while offline.
    expect(run(waiting, { t: "setOnline", on: false }, { t: "coachDeclines" }, { t: "setOnline", on: true }).step.s).toBe("declined");
    const cancelled = run(waiting, { t: "setOnline", on: false }, { t: "coachApproves" }, { t: "restart" });
    expect(cancelled).toMatchObject({ step: { s: "start" }, coachDecision: null, who: null });
    expect(run(cancelled, { t: "setOnline", on: true }).step.s).toBe("start");
  });
});

describe("recording status and the receipt (#194, #195)", () => {
  const rec = (gps: boolean, online = true) => run(toJoined(initialFlow("invite", false, true, gps)), { t: "startRecording" }, { t: "setOnline", on: online });
  it("searching first, then lost: never recording, precise or sent", () => {
    const searching = run(rec(false), { t: "tick", seconds: 60 });
    expect(recordingStatus(searching)).toMatchObject({ kind: "searching", capturing: false, title: "Waiting for GPS" });
    expect(recordingStatus(searching).line).not.toMatch(/Sent|precise/i);
    expect(timerLabel(searching)).toBe("Session time 1:00; not recording: waiting for GPS");
    const lost = run(searching, { t: "setGps", on: true }, { t: "tick", seconds: 5 }, { t: "setGps", on: false });
    expect(recordingStatus(lost)).toMatchObject({ kind: "lost", capturing: false, backlog: null });
    const backlog = run(rec(true, false), { t: "tick", seconds: 60 }, { t: "setGps", on: false });
    expect(recordingStatus(backlog)).toMatchObject({ kind: "lost", capturing: false });
    expect(recordingStatus(backlog).backlog).toMatch(/^60 readings/);
    expect(recordingStatus(run(backlog, { t: "setGps", on: true }))).toMatchObject({ kind: "holding", capturing: true });
    expect(recordingStatus(run(backlog, { t: "setGps", on: true }, { t: "setOnline", on: true }, { t: "tick", seconds: 1 }))).toMatchObject({ kind: "sending" });
    expect(recordingStatus(rec(true))).toMatchObject({ kind: "starting", capturing: true });
  });
  it("a minute without a fix records nothing; a mixed session keeps elapsed and captured apart", () => {
    const none = run(rec(false), { t: "tick", seconds: 60 }, { t: "stop", reason: "stoppedByPerson" });
    expect(none).toMatchObject({ step: { s: "done" }, elapsed: 60, recorded: 0, sent: 0 });
    const mixed = run(rec(true), { t: "tick", seconds: 20 }, { t: "setGps", on: false }, { t: "tick", seconds: 30 }, { t: "setGps", on: true }, { t: "setOnline", on: false }, { t: "tick", seconds: 10 }, { t: "stop", reason: "credentialRefused" });
    expect(mixed).toMatchObject({ elapsed: 60, recorded: 30, sent: 20, discarded: 10 });
    balanced(mixed);
  });
});

describe("join request copy (audit #198)", () => {
  const all = [JOIN_REQUEST_TEXT.review, JOIN_REQUEST_TEXT.waiting("Jordan Lee"), JOIN_REQUEST_TEXT.waitingShort, JOIN_REQUEST_TEXT.cancelTip, JOIN_REQUEST_TEXT.declined];

  it("never says nothing is shared once a request can reach the coach", () => {
    for (const t of all) expect(t.toLowerCase()).not.toContain("nothing is shared");
    for (const t of all) expect(t.toLowerCase()).not.toContain("nothing was shared");
  });

  it("says what the coach receives before the request is sent and while it waits", () => {
    expect(JOIN_REQUEST_TEXT.review).toMatch(/name and number you choose/);
    expect(JOIN_REQUEST_TEXT.review).toMatch(/description of this phone/);
    expect(JOIN_REQUEST_TEXT.review).toMatch(/4-digit number/);
    expect(JOIN_REQUEST_TEXT.waiting("Jordan Lee")).toContain("Jordan Lee");
    expect(JOIN_REQUEST_TEXT.waiting("Jordan Lee")).toMatch(/can see this join request now/);
  });

  it("keeps tracking separate: no location until approval and Start", () => {
    expect(JOIN_REQUEST_TEXT.review).toMatch(/until your coach approves and you press Start recording/);
    expect(JOIN_REQUEST_TEXT.waiting("x")).toMatch(/until your coach approves and you press Start recording/);
    expect(JOIN_REQUEST_TEXT.declined).toMatch(/saw the join request/);
    expect(JOIN_REQUEST_TEXT.declined).toMatch(/No location was recorded or sent/);
  });

  it("waiting, approval and decline record and send nothing before Start", () => {
    const waiting = toJoined(initialFlow("session"));
    expect(waiting.step.s).toBe("waiting");
    for (const st of [waiting, flowReducer(waiting, { t: "coachApproves" }), flowReducer(waiting, { t: "coachDeclines" })]) {
      expect(st).toMatchObject({ recorded: 0, sent: 0, queued: 0 });
    }
  });
});

describe("ten-minute coach approval timeout (audit #199)", () => {
  it("stays waiting at 599 s and expires at 600 s (REQUEST_TIMEOUT_S), independently of code expiry", () => {
    const waiting = toJoined(initialFlow("session"));
    expect(waiting.step.s).toBe("waiting");
    const justBefore = flowReducer(waiting, { t: "tick", seconds: REQUEST_TIMEOUT_S - 1 });
    expect(justBefore.step.s).toBe("waiting");
    expect(justBefore.waitElapsed).toBe(REQUEST_TIMEOUT_S - 1);

    const expired = flowReducer(justBefore, { t: "tick", seconds: 1 });
    expect(expired.step.s).toBe("requestExpired");
    expect(expired.waitElapsed).toBe(REQUEST_TIMEOUT_S);
    expect(sharesNothingYet(expired)).toBe(true);
    expect(joinStepIndex(expired.step)).toBe(4);
  });

  it("expires directly via requestExpires, ignores late approval/decline, and allows a fresh attempt", () => {
    const waiting = toJoined(initialFlow("session"));
    const expired = flowReducer(waiting, { t: "requestExpires" });
    expect(expired.step.s).toBe("requestExpired");

    // Late coach actions leave the expired request terminal.
    expect(flowReducer(expired, { t: "coachApproves" }).step.s).toBe("requestExpired");
    expect(flowReducer(expired, { t: "coachDeclines" }).step.s).toBe("requestExpired");

    // Back / Restart starts a fresh attempt with clean state.
    const retry = flowReducer(expired, { t: "back" });
    expect(retry.step.s).toBe("start");
    expect(retry.attempt).toBe(expired.attempt + 1);
    expect(retry.who).toBeNull();
    expect(retry.waitElapsed).toBe(0);
    const rejoined = flowReducer(toJoined(retry), { t: "coachApproves" });
    expect(rejoined.step.s).toBe("joined");
  });
});

describe("polite live status announcements (audit #200)", () => {
  it("does not change across ticks when recording state is unchanged (online, offline, searching, or uploading)", () => {
    const recOnline = flowReducer(toJoined(initialFlow("invite")), { t: "startRecording" });
    const a0 = statusAnnouncement(recOnline);
    const a1 = statusAnnouncement(flowReducer(recOnline, { t: "tick", seconds: 1 }));
    const a60 = statusAnnouncement(flowReducer(recOnline, { t: "tick", seconds: 60 }));
    expect(a0).toBe("Recording. Sending to your coach.");
    expect(a1).toBe(a0);
    expect(a60).toBe(a0);

    const recOffline = flowReducer(recOnline, { t: "setOnline", on: false });
    const o0 = statusAnnouncement(recOffline);
    const o10 = statusAnnouncement(flowReducer(recOffline, { t: "tick", seconds: 10 }));
    expect(o0).toMatch(/No connection/);
    expect(o10).toBe(o0);

    const stopped = flowReducer(flowReducer(recOffline, { t: "tick", seconds: 10 }), { t: "stop", reason: "stoppedByPerson" });
    expect(stopped.step.s).toBe("stopped");
    const s0 = statusAnnouncement(stopped);
    const s1 = statusAnnouncement(flowReducer(stopped, { t: "tick", seconds: 1 }));
    expect(s0).toMatch(/You stopped sharing/);
    expect(s1).toBe(s0);
  });

  it("changes concisely on GPS loss, recovery, connection loss, stop, and completion", () => {
    let st = flowReducer(toJoined(initialFlow("invite")), { t: "startRecording" });
    st = flowReducer(st, { t: "tick", seconds: 5 });
    expect(statusAnnouncement(st)).toBe("Recording. Sending to your coach.");

    st = flowReducer(st, { t: "setGps", on: false });
    expect(statusAnnouncement(st)).toMatch(/Position lost/);

    st = flowReducer(st, { t: "setGps", on: true });
    expect(statusAnnouncement(st)).toBe("Recording. Sending to your coach.");

    st = flowReducer(st, { t: "setOnline", on: false });
    expect(statusAnnouncement(st)).toMatch(/No connection/);

    st = flowReducer(st, { t: "tick", seconds: 5 });
    st = flowReducer(st, { t: "stop", reason: "stoppedByPerson" });
    expect(statusAnnouncement(st)).toMatch(/You stopped sharing/);

    st = flowReducer(st, { t: "finish" });
    expect(statusAnnouncement(st)).toBe("Tracking is off. Kinetics is not using your location.");
  });
});

