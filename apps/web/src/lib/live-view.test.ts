import { describe, expect, it } from "vitest";
import type { SessionEvent, StoredSample } from "@kinetics/telemetry";
import type { DeviceView } from "./live-state";
import {
  MAX_COMPARE,
  NO_FILTER,
  compassText,
  currentDrill,
  directionOf,
  eventText,
  filterText,
  fmtElapsed,
  isFiltering,
  lastDrill,
  matchesFilter,
  positionGroupsOf,
  positionsOf,
  teamStyle,
  teamsOf,
  showsEnrollment,
  toggleCompare,
  waitingHelp,
} from "./live-view";

const sample = (over: Partial<StoredSample> = {}): StoredSample => ({
  seq: 1, t: "2026-01-11T15:00:00.000Z", receivedAt: "2026-01-11T15:00:00.100Z", lat: null, lon: null, positionInput: "field",
  x: 50, y: 20, hAcc: 2, speed: 3, heading: 90, hr: null, hrSource: null, battery: null, synthetic: true, ...over,
});

const dev = (id: string, over: Partial<DeviceView> = {}): DeviceView => ({
  deviceId: id, athleteId: `a-${id}`, athleteLabel: `Synthetic ${id}`, marker: id, team: null, playingPosition: null,
  capabilities: { position: true, speed: true, heading: true, hr: false, battery: false }, expectedIntervalS: 1, synthetic: true,
  counters: { accepted: 1, duplicates: 0, late: 0 }, state: "live", lastReceivedAt: "2026-01-11T15:00:00.100Z",
  latest: sample(), lastFix: { x: 50, y: 20, t: "2026-01-11T15:00:00.000Z" }, ...over,
});

const ev = (id: number, kind: SessionEvent["kind"], label: string | null = null, deviceId: string | null = null): SessionEvent => ({
  id: String(id), sessionId: "s", kind, t: new Date(Date.UTC(2026, 0, 11, 15, 0, id)).toISOString(), label, deviceId, source: "coach",
  createdAt: "2026-01-11T15:10:00.000Z",
});

describe("teams and positions", () => {
  it("lists distinct teams sorted, and gives the first two different marker styles", () => {
    const list = [dev("1", { team: "Offense" }), dev("2", { team: "Defense" }), dev("3"), dev("4", { team: "Offense" })];
    const teams = teamsOf(list);
    expect(teams).toEqual(["Defense", "Offense"]);
    expect(teamStyle("Defense", teams)).toBe("dark");
    expect(teamStyle("Offense", teams)).toBe("light");
    expect(teamStyle(null, teams)).toBe("dark");
    expect(teamStyle("Offense", ["Offense"])).toBe("dark"); // one team: everyone looks the same
    expect(teamStyle("Kickers", ["A", "B", "Kickers"])).toBe("dark"); // third team keeps the default
  });

  it("orders positions offense first, then defense, then anything else", () => {
    const list = ["CB", "WR", "QB", "XX", "OL", "S", "AA"].map((p, i) => dev(String(i), { playingPosition: p }));
    expect(positionsOf([...list, dev("n")])).toEqual(["QB", "WR", "OL", "CB", "S", "AA", "XX"]);
  });
});

describe("group filter", () => {
  const list = [
    dev("1", { team: "Offense", playingPosition: "QB" }),
    dev("2", { team: "Offense", playingPosition: "WR" }),
    dev("3", { team: "Defense", playingPosition: "CB", state: "stale" }),
    dev("4", { team: null, playingPosition: null }),
  ];
  const ids = (f: typeof NO_FILTER) => list.filter((d) => matchesFilter(d, f)).map((d) => d.deviceId);

  it("everyone by default", () => {
    expect(ids(NO_FILTER)).toEqual(["1", "2", "3", "4"]);
    expect(isFiltering(NO_FILTER)).toBe(false);
    expect(filterText(NO_FILTER)).toBe("everyone");
  });

  it("combines team, position and attention", () => {
    expect(ids({ ...NO_FILTER, team: "Offense" })).toEqual(["1", "2"]);
    expect(ids({ ...NO_FILTER, position: "CB" })).toEqual(["3"]);
    expect(ids({ ...NO_FILTER, attentionOnly: true })).toEqual(["3"]);
    expect(ids({ team: "Offense", position: "WR", attentionOnly: false })).toEqual(["2"]);
    expect(ids({ team: "Offense", position: "CB", attentionOnly: false })).toEqual([]);
    expect(filterText({ team: "Offense", position: "WR", attentionOnly: true })).toBe("Offense · WR · needs attention");
    expect(isFiltering({ ...NO_FILTER, position: "QB" })).toBe(true);
  });
});

describe("drills", () => {
  it("finds the drill running now, and the last one that ended", () => {
    expect(currentDrill([])).toBeNull();
    const a = [ev(1, "drill_start", "Warm-up"), ev(2, "mark"), ev(3, "drill_end", "Warm-up")];
    expect(currentDrill(a)).toBeNull();
    expect(lastDrill(a)).toMatchObject({ start: { id: "1" }, end: { id: "3" } });
    const b = [...a, ev(4, "drill_start", "7-on-7")];
    expect(currentDrill(b)).toMatchObject({ id: "4", label: "7-on-7" });
    expect(lastDrill(b)).toBeNull(); // a drill is running
    // A new start replaces a drill that was never ended.
    expect(currentDrill([ev(1, "drill_start", "A"), ev(2, "drill_start", "B")])).toMatchObject({ label: "B" });
  });

  it("words events for the log", () => {
    const marker = (id: string) => (id === "dev-7" ? "7" : null);
    expect(eventText(ev(1, "mark"), marker)).toBe("Marked");
    expect(eventText(ev(1, "mark", "Good rep", "dev-7"), marker)).toBe("Marked: Good rep · #7");
    expect(eventText(ev(1, "drill_start", "Routes"), marker)).toBe("Drill started: Routes");
    expect(eventText(ev(1, "drill_end"), marker)).toBe("Drill ended");
  });
});

describe("movement direction", () => {
  const cal = { bearingDeg: 75 };
  it("uses the reported heading, turned into the field frame", () => {
    expect(directionOf(dev("1", { latest: sample({ heading: 75 }) }), cal)).toBe(0);
    expect(directionOf(dev("1", { latest: sample({ heading: 165 }) }), cal)).toBe(90);
    expect(directionOf(dev("1", { latest: sample({ heading: 0 }) }), cal)).toBe(285);
  });

  it("is unknown when not reported, standing, or not live — never guessed", () => {
    expect(directionOf(dev("1", { latest: sample({ heading: null }) }), cal)).toBeNull();
    expect(directionOf(dev("1", { latest: sample({ speed: null }) }), cal)).toBeNull();
    expect(directionOf(dev("1", { latest: sample({ speed: 0.3 }) }), cal)).toBeNull();
    expect(directionOf(dev("1", { state: "stale" }), cal)).toBeNull();
    expect(directionOf(dev("1", { latest: sample({ x: null, y: null }) }), cal)).toBeNull(); // no fix
  });

  it("writes headings as degrees and a compass point", () => {
    expect(compassText(0)).toBe("0° N");
    expect(compassText(44.6)).toBe("45° NE");
    expect(compassText(359.7)).toBe("0° N");
    expect(compassText(200)).toBe("200° S");
  });
});

describe("comparison", () => {
  it("adds and removes athletes, at most three", () => {
    let c: string[] = [];
    for (const id of ["a", "b", "c", "d"]) c = toggleCompare(c, id);
    expect(c).toEqual(["a", "b", "c"]);
    expect(c).toHaveLength(MAX_COMPARE);
    expect(toggleCompare(c, "b")).toEqual(["a", "c"]);
  });
});

it("formats elapsed time", () => {
  expect(fmtElapsed(0)).toBe("0:00");
  expect(fmtElapsed(61_900)).toBe("1:01");
  expect(fmtElapsed(3_725_000)).toBe("1:02:05");
  expect(fmtElapsed(-5)).toBe("0:00");
});

describe("position groups (P04-M02)", () => {
  it("offers only groups present and filters by group", () => {
    const list = [dev("1", { playingPosition: "CB" }), dev("2", { playingPosition: "S" }), dev("3", { playingPosition: "WR" }), dev("4")];
    const groups = positionGroupsOf(positionsOf(list));
    expect(groups.map((g) => g.label)).toEqual(["Receivers", "Defensive backs"]);
    const db = { ...NO_FILTER, position: "group:db" };
    expect(list.filter((d) => matchesFilter(d, db)).map((d) => d.deviceId)).toEqual(["1", "2"]);
    expect(filterText(db)).toBe("Defensive backs");
    expect(list.filter((d) => matchesFilter(d, { ...NO_FILTER, position: "WR" })).map((d) => d.deviceId)).toEqual(["3"]);
  });
});

describe("connecting devices by role (#103, #168)", () => {
  it("gives a coach or administrator the enrollment link, the simulator command and how to supply its token", () => {
    for (const role of ["coach", "admin"] as const) {
      const help = waitingHelp("ses_1", role);
      expect(help.kind).toBe("coach");
      if (help.kind !== "coach") continue;
      expect(help.command).toBe("docker compose run --rm simulator --session ses_1");
      expect(help.tokenNote).toMatch(/KINETICS_API_TOKEN/);
      expect(help.tokenNote).toMatch(/Administration → API tokens/);
      expect(help.tokenNote).not.toMatch(/kt_[a-z0-9]{4}/i); // a placeholder only, never a real-looking token
      expect(showsEnrollment(role)).toBe(true);
    }
  });
  it("shows a viewer no enrollment link and no command, and says who connects devices", () => {
    const help = waitingHelp("ses_1", "viewer");
    expect(help).toEqual({ kind: "viewer", note: expect.stringMatching(/coach or administrator connects devices/) });
    expect(showsEnrollment("viewer")).toBe(false);
  });
  it("offers nothing while the role is not known", () => {
    expect(waitingHelp("ses_1", null)).toEqual({ kind: "unknown" });
    expect(waitingHelp("ses_1", undefined)).toEqual({ kind: "unknown" });
    expect(showsEnrollment(null)).toBe(false);
  });
});
