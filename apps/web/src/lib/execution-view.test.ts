import { findStatus } from "./execution-view";
import { describe, expect, it } from "vitest";
import { FIELD_WIDTH_M, YARD_M } from "@kinetics/field";
import { HASH_Y_M, newPlay, playTiming } from "@kinetics/playbook";
import { setAssignment } from "./playbook-edit";
import type { PlayerComparison, SnapSuggestion } from "@kinetics/metrics";
import {
  acrossText,
  alongText,
  assignmentsToSave,
  clockText,
  drawnAt,
  firstDrawnStartS,
  fromSnapText,
  generatedRepLabel,
  labelForRealignment,
  matchDistanceText,
  noMatchText,
  placementText,
  placementToSave,
  offsetText,
  parsePlaysQuery,
  placed,
  rebaseDraft,
  recordedAt,
  repName,
  spotAcrossText,
  snapStartersText,
  spotLineText,
  startText,
  statusText,
  timeDiffText,
  trailOf,
  trailRuns,
  unconfirmedDefenders,
  viewBoxOf,
  withinError,
} from "./execution-view";

const yd = (n: number) => n * YARD_M;

describe("execution view wording", () => {
  it("says offsets from the offense's point of view, in yards", () => {
    expect(alongText(yd(1.24))).toBe("1.2 yd downfield");
    expect(alongText(-yd(0.8))).toBe("0.8 yd upfield");
    expect(alongText(0.01)).toBe("on the drawing");
    expect(alongText(null)).toBe("—");
    expect(acrossText(yd(0.5))).toBe("0.5 yd right");
    expect(acrossText(-yd(2))).toBe("2.0 yd left");
    expect(offsetText(yd(1), 0)).toBe("1.0 yd downfield");
    expect(offsetText(0, 0)).toBe("on the drawing");
    expect(offsetText(null, 1)).toBe("—");
  });

  it("says time differences and times from the snap", () => {
    expect(timeDiffText(0.34)).toBe("0.3 s later than drawn");
    expect(timeDiffText(-0.2)).toBe("0.2 s earlier than drawn");
    expect(timeDiffText(0.01)).toBe("as drawn");
    expect(fromSnapText(0)).toBe("snap");
    expect(fromSnapText(1.42)).toBe("+1.4 s");
    expect(fromSnapText(-0.8)).toBe("−0.8 s");
    expect(withinError(1.5, 2)).toBe(true);
    expect(withinError(-2.5, 2)).toBe(false);
    expect(withinError(null, 2)).toBe(false);
  });

  it("places the ball for either direction of attack", () => {
    // Field x: the left end line is 0; the left goal line is 10 yd.
    expect(spotLineText({ x: yd(45), y: 20 }, 1)).toBe("own 35");
    expect(spotLineText({ x: yd(45), y: 20 }, -1)).toBe("opponent 35");
    expect(spotLineText({ x: yd(60), y: 20 }, 1)).toBe("50");
    expect(spotLineText({ x: yd(5), y: 20 }, 1)).toBe("own goal line");
    expect(spotAcrossText({ x: 0, y: FIELD_WIDTH_M / 2 }, 1)).toBe("middle");
    expect(spotAcrossText({ x: 0, y: HASH_Y_M.left }, 1)).toBe("left hash");
    // Attacking the other way, the same hash is on the offense's right.
    expect(spotAcrossText({ x: 0, y: HASH_Y_M.left }, -1)).toBe("right hash");
    expect(spotAcrossText({ x: 0, y: HASH_Y_M.left - yd(3) }, 1)).toBe("3 yd outside the left hash");
    expect(spotAcrossText({ x: 0, y: FIELD_WIDTH_M / 2 + yd(2) }, 1)).toBe("2 yd right of the middle");
    expect(spotAcrossText({ x: 0, y: HASH_Y_M.right - yd(2) }, 1)).toBe("2 yd inside the right hash");
  });

  it("places the drawing and finds stored positions without interpolating", () => {
    const doc = newPlay("t", "gun-2x2");
    const rep = { spot: { x: 50, y: 20 }, dir: -1 as const };
    const qb = doc.players.find((p) => p.label === "QB")!;
    expect(placed(qb, rep)).toEqual({ x: 50 - qb.x, y: 20 - qb.y });
    expect(drawnAt(doc, rep, 0).get(qb.id)).toEqual({ x: 50 - qb.x, y: 20 - qb.y });
    const rec = [{ t: 0, x: 1, y: 1 }, { t: 1, x: 2, y: 2 }];
    expect(recordedAt(rec, 0.4)).toEqual({ x: 1, y: 1 });
    expect(recordedAt(rec, 0.6)).toEqual({ x: 2, y: 2 });
    expect(recordedAt(rec, 2)).toBeNull();
    const vb = viewBoxOf(doc, rep, null);
    expect(vb.w).toBeGreaterThanOrEqual(40);
    expect(vb.h).toBeGreaterThanOrEqual(25);
  });

  it("reads the plays page query", () => {
    expect(parsePlaysQuery("from=1000&to=2000")).toEqual({ from: 1000, to: 2000, at: null });
    expect(parsePlaysQuery("from=2000&to=1000")).toEqual({ from: null, to: null, at: null });
    expect(parsePlaysQuery("at=1500")).toEqual({ from: null, to: null, at: 1500 });
    expect(parsePlaysQuery("at=x")).toEqual({ from: null, to: null, at: null });
    expect(clockText(new Date(2026, 0, 1, 15, 2, 13, 470).toISOString())).toBe("15:02:13.4");
  });
});

describe("trailOf (P06-M04)", () => {
  it("draws from half a second before the first movement up to the time shown", () => {
    const rec = [-2, -0.6, -0.4, 0, 1, 2.5].map((t) => ({ t, x: t, y: 0 }));
    expect(trailOf(rec, 0, 1).map((p) => p.t)).toEqual([-0.4, 0, 1]);
    expect(trailOf(rec, -1.5, -0.5).map((p) => p.t)).toEqual([-2, -0.6]);
    expect(trailOf(rec, null, 3)).toEqual([]);
  });
});

describe("snap finder wording and saving (P08-R01 #69, #70)", () => {
  const base = {
    assignments: [{ playerId: "o1", deviceId: "a" }, { playerId: "d1", deviceId: "b" }],
    spot: { x: 30, y: 20 },
    dir: 1 as const,
    dirFrom: "alignment" as const,
    spotUncertaintyM: 1,
    withoutUnconfirmed: null,
    excluded: [],
    sideUnknown: [] as string[],
  };
  const snap = (sg: Partial<NonNullable<SnapSuggestion["suggestion"]>>): SnapSuggestion => ({
    snapAt: "2026-01-11T15:00:10.000Z",
    started: null,
    of: null,
    suggestion: { ...base, meanDistanceM: null, meanDistanceUncertaintyM: null, meanDistanceOf: 0, meanDistanceUnavailable: "accuracy", ...sg },
    devicesAtSnap: ["a", "b"],
  });
  const players = [{ id: "o1", side: "offense" as const }, { id: "d1", side: "defense" as const }];

  it("never shows a number without its possible error, and says why none is shown", () => {
    expect(matchDistanceText(snap({}).suggestion!)).toBe("distance from the drawing not shown (device accuracy worse than 5 m)");
    expect(matchDistanceText(snap({ meanDistanceUnavailable: "accuracy_unknown" }).suggestion!)).toContain("not reported");
    expect(matchDistanceText(snap({ meanDistanceM: yd(1), meanDistanceUncertaintyM: yd(2), meanDistanceOf: 2, meanDistanceUnavailable: null }).suggestion!)).toBe("on average 1.0 yd ± 2.0 yd from the drawing");
    expect(
      matchDistanceText(snap({ meanDistanceM: yd(1), meanDistanceUncertaintyM: yd(2), meanDistanceOf: 1, meanDistanceUnavailable: null, excluded: [{ deviceId: "b", reason: "accuracy" }] }).suggestion!),
    ).toBe("on average 1.0 yd ± 2.0 yd from the drawing (1 of 2 matched devices; 1 left out for accuracy)");
  });

  it("defenders on devices with no recorded side are saved only once confirmed", () => {
    const s = snap({ sideUnknown: ["o1", "d1"] });
    expect(unconfirmedDefenders(s, players)).toEqual(["d1"]);
    expect(assignmentsToSave(s, players, false)).toEqual([{ playerId: "o1", deviceId: "a" }]);
    expect(assignmentsToSave(s, players, true)).toHaveLength(2);
    expect(assignmentsToSave(snap({}), players, false)).toHaveLength(2);
  });

  it("a fitted spot of unknown error explains why the player is not compared", () => {
    expect(statusText({ status: "spot", medianAccM: 1 } as PlayerComparison, { compareMaxAccuracyM: 5 })).toMatch(/possible error is unknown/);
  });

  it("the alignment shown is the one saved: with or without the unconfirmed defenders (#71)", () => {
    const without = { spot: { x: 31, y: 21 }, dir: -1 as const, dirFrom: "movement" as const, uncertaintyM: 1 };
    const s = snap({ sideUnknown: ["d1"], withoutUnconfirmed: without });
    expect(placementToSave(s, players, true)).toEqual({ spot: base.spot, dir: 1, dirFrom: "alignment", uncertaintyM: 1 });
    expect(placementToSave(s, players, false)).toEqual(without);
    expect(placementToSave(snap({}), players, false)).toMatchObject({ spot: base.spot, dir: 1 });
    // Only an unconfirmed defender matched: nothing to fit until it is confirmed.
    const onlyD = snap({ assignments: [{ playerId: "d1", deviceId: "b" }], sideUnknown: ["d1"], withoutUnconfirmed: null });
    expect(placementToSave(onlyD, players, false)).toBeNull();
    expect(placementText({ ...base, dirFrom: "none" })).toMatch(/not determined by the positions/);
    expect(placementText(base)).not.toMatch(/not determined/);
  });

  it("explains a snap without an automatic match, with or without devices (#76)", () => {
    const none: SnapSuggestion = { snapAt: "2026-01-11T15:00:10.000Z", started: null, of: null, suggestion: null, devicesAtSnap: [] };
    expect(noMatchText(none)).toMatch(/No athlete has a stored position at this moment/);
    expect(noMatchText({ ...none, devicesAtSnap: ["a"] })).toMatch(/Only 1 device has a position.*Choose who wore it and the direction/);
    expect(noMatchText({ ...none, devicesAtSnap: ["a", "b"] })).toMatch(/2 devices have a position/);
  });
});

describe("snap starters and movement starts (#78, #79)", () => {
  const snap: SnapSuggestion = { snapAt: "2026-01-11T15:00:10.000Z", started: 2, of: 2, suggestion: null, devicesAtSnap: [] };

  it("an all-speed group conveys timing without implying positions", () => {
    expect(snapStartersText(snap)).toBe("2 of 2 athletes with data started moving together (timing from speed only: none has a stored position at this moment)");
  });

  it("a mixed group says how many can be matched; a fully positioned group says nothing more", () => {
    expect(snapStartersText({ ...snap, of: 3, devicesAtSnap: ["b"] })).toBe("2 of 3 athletes with data started moving together (1 of the 3 has a stored position at this moment)");
    expect(snapStartersText({ ...snap, of: 3, devicesAtSnap: ["b", "c"] })).toMatch(/\(2 of the 3 have a stored position/);
    expect(snapStartersText({ ...snap, devicesAtSnap: ["a", "b"] })).toBe("2 of 2 athletes with data started moving together");
    expect(snapStartersText({ ...snap, started: null, of: null })).toBe("your snap time");
  });

  it("a start, continuous movement and no start are told apart", () => {
    const a = { kind: "route" as const, plannedStartS: 0.4 };
    expect(startText({ ...a, startedS: 0.6, startEvidence: "start" })).toBe("+0.6 s (0.2 s later than drawn)");
    expect(startText({ ...a, startedS: null, startEvidence: "moving" })).toMatch(/already moving at the drawn start/);
    expect(startText({ ...a, startedS: null, startEvidence: "none" })).toMatch(/no start from standing within 1 s/);
    expect(startText({ ...a, kind: "motion", startedS: 0, startEvidence: "start" })).toBe("—");
  });
});

describe("findStatus (audit #82)", () => {
  const snap = (k: number) => ({ snapAt: new Date(Date.UTC(2026, 0, 11, 15, 0, k)).toISOString() }) as SnapSuggestion;
  const base = { minStarted: 2, truncated: false, moreSnaps: false, searchedTo: "2026-01-11T15:10:00.000Z", continueFrom: null, from: "2026-01-11T15:00:00.000Z" };
  it("tells exactly 40 in a fully searched window apart from 40 of more", () => {
    const forty = Array.from({ length: 40 }, (_, k) => snap(k));
    expect(findStatus({ ...base, snaps: forty })).toBe("40 snaps suggested.");
    const more = findStatus({ ...base, snaps: forty, moreSnaps: true, searchedTo: "2026-01-11T15:04:05.000Z", continueFrom: "2026-01-11T15:04:05.000Z" });
    expect(more).toMatch(/^40 snaps suggested up to .+\. The search stopped there because at most 40 snaps are listed at a time: more snaps may follow\. Use “Find the next snaps” to continue\.$/);
  });
  it("says when the telemetry limit cut the search, and when only a shorter range can help", () => {
    expect(findStatus({ ...base, snaps: [snap(1)], truncated: true, moreSnaps: true, continueFrom: "2026-01-11T15:02:00.000Z" })).toMatch(/more telemetry than one search reads: more snaps may follow/);
    expect(findStatus({ ...base, snaps: [], truncated: true, moreSnaps: true })).toBe(
      "The search could not cover this window: the window holds more telemetry than one search reads. Choose a shorter range in the replay.",
    );
  });
  it("keeps the plain answers for a complete search", () => {
    expect(findStatus({ ...base, snaps: [snap(1)] })).toBe("1 snap suggested.");
    expect(findStatus({ ...base, snaps: [] })).toMatch(/^No snap found: no moment when at least 2 athletes/);
  });
});

describe("recorded trails across gaps and for withheld players (P08-R01 #74, #75)", () => {
  const rec = (ts: number[], dx = 10) => ts.map((t) => ({ t, x: 30 + t * dx, y: 24 }));

  it("never joins positions 4.8 s apart: the audit's fixture gives two runs", () => {
    const four = [
      { t: 0, x: 30, y: 24 },
      { t: 0.1, x: 31, y: 24 },
      { t: 4.9, x: 40, y: 24 },
      { t: 5.0, x: 41, y: 24 },
    ];
    expect(trailRuns(four, 0.1).map((r) => r.map((p) => p.t))).toEqual([[0, 0.1], [4.9, 5.0]]);
    // Without the device's interval, the positions' own median interval (0.1 s) gives the same rule.
    expect(trailRuns(four, null)).toHaveLength(2);
  });

  it("keeps regular 1 Hz and 10 Hz runs continuous, and marks a lone fix as its own run", () => {
    const tenHz = Array.from({ length: 51 }, (_, i) => i / 10);
    expect(trailRuns(rec(tenHz), 0.1)).toHaveLength(1);
    const oneHz = [0, 1, 2, 3, 4, 5];
    expect(trailRuns(rec(oneHz), 1)).toHaveLength(1);
    // 1 Hz with one missing second (2 s apart) is within 3 intervals: not a break.
    expect(trailRuns(rec([0, 1, 3, 4]), 1)).toHaveLength(1);
    // 10 Hz, silent for 2.5 s around a single fix: three runs, the middle one a lone fix.
    const runs = trailRuns(rec([0, 0.1, 0.2, 2.8, 5.4, 5.5]), 0.1);
    expect(runs.map((r) => r.length)).toEqual([3, 1, 2]);
    expect(trailRuns([], 0.1)).toEqual([]);
  });

  it("the first drawn movement comes from the drawing, not from the comparison", () => {
    let doc = newPlay("t", "gun-2x2");
    const z = doc.players.find((p) => p.label === "Z")!;
    doc = setAssignment(doc, z.id, "go");
    const timing = playTiming(doc);
    expect(firstDrawnStartS(timing, z.id)).toBe(0);
    const qb = doc.players.find((p) => p.label === "QB")!;
    expect(firstDrawnStartS(timing, qb.id)).toBeNull();
    // A withheld player (no compared actions) still gets a trail from the drawing's start.
    const r = rec([-1, -0.4, 0, 0.5, 1]);
    expect(trailOf(r, firstDrawnStartS(timing, z.id), 1).map((p) => p.t)).toEqual([-0.4, 0, 0.5, 1]);
    expect(trailOf(r, firstDrawnStartS(timing, qb.id), 1)).toEqual([]);
  });

  it("says whether the withheld path has a band, none, or is not drawn", () => {
    const params = { compareMaxAccuracyM: 5 };
    const poor = { status: "accuracy", medianAccM: 7 } as PlayerComparison;
    const unknown = { status: "accuracy", medianAccM: null } as PlayerComparison;
    expect(statusText(poor, params)).toBe("Not compared: typical accuracy 7.0 m is worse than 5 m. The recorded path is drawn with its band.");
    expect(statusText(unknown, params)).toMatch(/did not report its accuracy\. The recorded path is drawn without a band/);
    expect(statusText(poor, params, false)).toMatch(/No movement is drawn for this player, so no recorded path is shown/);
    expect(statusText({ status: "untracked" } as PlayerComparison, params)).toMatch(/Nothing is shown/);
  });
});

describe("adjustment edits made while Apply is in flight (P08-R01 #80)", () => {
  const v1 = { snapMs: 1000, spot: null, dir: 1 as const, assignments: { o1: "a", o2: "b" } };

  it("a snap change made during the save stays pending on the returned version", () => {
    const submitted = { ...v1, snapMs: 1100 };
    const later = { ...submitted, snapMs: 1200 };
    const saved = { ...submitted }; // the server stored what was sent
    expect(rebaseDraft(later, submitted, saved)).toEqual(later);
    // Nothing changed during the save: the draft is the saved alignment.
    expect(rebaseDraft(submitted, submitted, saved)).toEqual(saved);
  });

  it("a ball or athlete change during the save is kept; what was not touched follows the saved version", () => {
    const submitted = { ...v1, snapMs: 1100 };
    const later = { ...submitted, spot: { x: 30, y: 20 }, dir: -1 as const, assignments: { o1: "a", o2: "c" } };
    // The server normalised the snap (e.g. rounding) and kept the rest.
    const saved = { ...submitted, snapMs: 1101 };
    expect(rebaseDraft(later, submitted, saved)).toEqual({ snapMs: 1101, spot: { x: 30, y: 20 }, dir: -1, assignments: { o1: "a", o2: "c" } });
    // A device removed during the save stays removed; one added stays added.
    const removed = { ...submitted, assignments: { o1: "a" } };
    expect(rebaseDraft(removed, submitted, saved).assignments).toEqual({ o1: "a" });
    const added = { ...submitted, assignments: { ...submitted.assignments, d1: "z" } };
    expect(rebaseDraft(added, submitted, saved).assignments).toEqual({ d1: "z", o1: "a", o2: "b" });
  });

  it("after a conflict, the whole draft stays pending on top of the other editor's version", () => {
    const mine = { ...v1, snapMs: 1300 };
    const theirs = { ...v1, spot: { x: 50, y: 24 }, assignments: { o1: "x", o2: "b" } };
    expect(rebaseDraft(mine, v1, theirs)).toEqual({ snapMs: 1300, spot: { x: 50, y: 24 }, dir: 1, assignments: { o1: "x", o2: "b" } });
  });
});

describe("generated vs custom rep labels on snap realignment (audit #84)", () => {
  const doc = newPlay("Alternate", "gun-2x2");
  const snapA = "2026-12-12T20:13:20.000Z";
  const snapB = "2026-12-12T20:14:00.100Z";

  it("derives the name from the current snap when label is null and updates after realignment", () => {
    const before = { label: null, document: doc, snapAt: snapA };
    expect(repName(before)).toBe(`Alternate · ${clockText(snapA)}`);
    const after = { label: labelForRealignment(before), document: doc, snapAt: snapB };
    expect(after.label).toBeNull();
    expect(repName(after)).toBe(`Alternate · ${clockText(snapB)}`);
  });

  it("clears legacy generated labels on realignment so they track the new snap, while preserving explicit custom labels", () => {
    const legacy = { label: generatedRepLabel({ document: doc, snapAt: snapA }), document: doc, snapAt: snapA };
    expect(labelForRealignment(legacy)).toBeNull();
    expect(repName({ label: labelForRealignment(legacy), document: doc, snapAt: snapB })).toBe(`Alternate · ${clockText(snapB)}`);

    const custom = { label: "3rd & 7 conversion", document: doc, snapAt: snapA };
    expect(labelForRealignment(custom)).toBe("3rd & 7 conversion");
    expect(repName({ label: labelForRealignment(custom), document: doc, snapAt: snapB })).toBe("3rd & 7 conversion");
  });
});

