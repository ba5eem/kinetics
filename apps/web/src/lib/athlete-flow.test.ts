import { describe, expect, it } from "vitest";
import { DRAIN_PER_SECOND, JOIN_REQUEST_TEXT, clock, flowReducer, initialFlow, joinStepIndex, sharesNothingYet, type FlowAction, type FlowState } from "./athlete-flow";

const run = (st: FlowState, ...actions: FlowAction[]) => actions.reduce(flowReducer, st);
const toJoined = (st: FlowState) =>
  run(st, { t: "type" }, { t: "codeRead" }, { t: "confirmIdentity" }, { t: "agree" }, { t: "askPermission" }, { t: "answer", answer: "precise" });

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
    const declined = run(toIdentity(notMe), { t: "confirmIdentity" }, { t: "decline" });
    expect(declined.attempt).toBe(notMe.attempt + 1);
    const denied = run(toIdentity(declined), { t: "confirmIdentity" }, { t: "agree" }, { t: "askPermission" }, { t: "answer", answer: "denied" }, { t: "decline" });
    expect(denied.step.s).toBe("start");
    expect(denied.attempt).toBe(declined.attempt + 1);
    const coachNo = run(toIdentity(denied), { t: "confirmIdentity" }, { t: "agree" }, { t: "askPermission" }, { t: "answer", answer: "precise" }, { t: "coachDeclines" }, { t: "back" });
    expect(coachNo.attempt).toBe(denied.attempt + 1);
    expect(run(coachNo, { t: "restart" }).attempt).toBe(coachNo.attempt + 1);
    expect(run(coachNo, { t: "setCode", code: "invite" }).attempt).toBe(coachNo.attempt + 1);
    // Going back within the attempt (permissions → disclosure → identity) keeps it.
    const back = run(toIdentity(s0), { t: "confirmIdentity" }, { t: "agree" }, { t: "back" }, { t: "back" });
    expect(back.step.s).toBe("identity");
    expect(back.attempt).toBe(s0.attempt);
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
