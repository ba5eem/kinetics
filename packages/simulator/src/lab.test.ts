import { describe, expect, it } from "vitest";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { telemetryBatchSchema, type TelemetrySampleInput } from "@kinetics/telemetry";
import { SimClock } from "./clock";
import { PhantomDevice } from "./device";
import { buildScenario, castSlots, generateTeam, validateTeam, type TeamMember } from "./football";
import { buildLabRoster, labSimStartMs, maxRateFor, validateLabSpec, type LabRunSpec } from "./lab";
import { runPhantomSquad, type PhantomSpec } from "./phantom";
import { testPlay } from "./football/test-play";

const field = SYNTHETIC_DEMO_FIELD;

const spec = (o: Partial<LabRunSpec> = {}): LabRunSpec => ({
  scenario: "conditioning",
  minutes: 1,
  athletes: null,
  seed: 7,
  team: null,
  device: { profile: "watch-gnss-hr", samplingHz: 1, packetLoss: null, latencyMs: null, failuresPerHour: null, missing: null, noiseM: null },
  failures: [],
  ...o,
});

/** Every sample a device model produces, by ticking it offline (no clock, no network). */
function offline(s: PhantomSpec, startMs: number, n: number, edit?: (d: PhantomDevice, k: number) => void) {
  const d = new PhantomDevice({
    profile: s.profile, faults: s.faults, seed: s.seed, startMs, field, motion: s.motion, hrSignal: s.heartRate,
  });
  const sent: TelemetrySampleInput[][] = [];
  for (let k = 0; k < n; k++) {
    edit?.(d, k);
    for (const tx of d.tick()) if (tx.arriveAtMs !== null) sent.push(tx.samples);
  }
  return sent;
}

describe("virtual teams (P03-M04)", () => {
  it("generates a valid synthetic team with unique numbers, deterministically", () => {
    const a = generateTeam(3);
    expect(a).toHaveLength(28);
    expect(validateTeam(a)).toEqual([]);
    expect(new Set(a.map((m) => m.number)).size).toBe(28);
    expect(a.every((m) => m.name.startsWith("Synthetic "))).toBe(true);
    expect(generateTeam(3)).toEqual(a);
    expect(generateTeam(4)).not.toEqual(a);
  });

  it("validates numbers, names and characteristic limits", () => {
    const m: TeamMember = { ...generateTeam(1)[0]!, number: 7 };
    expect(validateTeam([m, { ...m, name: "Other" }])).toContain("number 7 is used twice");
    expect(validateTeam([{ ...m, topSpeedMps: 15 }]).join()).toMatch(/topSpeedMps/);
    expect(validateTeam([{ ...m, hrMaxBpm: 170, hrRestBpm: 120 }]).join()).toMatch(/resting HR/);
    expect(validateTeam([{ ...m, number: 100 }]).join()).toMatch(/0–99/);
    expect(validateTeam([{ ...m, name: " " }]).join()).toMatch(/name/);
  });

  it("casts members into slots by position and generates labelled fillers for the rest", () => {
    const team = generateTeam(1, ["QB", "WR", "WR"]);
    const slots = castSlots(["WR", "QB", "OL", "WR", "WR"], team);
    expect(slots.map((s) => s?.position ?? null)).toEqual(["WR", "QB", null, "WR", null]);
    const sc = buildScenario("passing", field, { seed: 1, minutes: 1, cast: team });
    expect(sc.athletes.filter((a) => a.number !== undefined)).toHaveLength(3);
    expect(sc.athletes.filter((a) => a.filler)).toHaveLength(11);
    expect(sc.athletes.find((a) => a.position === "QB")!.label).toBe(team[0]!.name);
  });

  it("a team without set characteristics does not change the simulation", () => {
    const plain = buildScenario("scrimmage", field, { seed: 5, minutes: 2 });
    const cast = buildScenario("scrimmage", field, { seed: 5, minutes: 2, cast: generateTeam(9) });
    expect(cast.athletes.every((a) => a.number !== undefined && !a.filler)).toBe(true);
    for (const t of [0, 17.3, 64, 100]) {
      for (let i = 0; i < plain.motions.length; i++) expect(cast.motions[i]!(t)).toEqual(plain.motions[i]!(t));
    }
  });

  it("set characteristics replace the drawn ones and change the movement and heart rate", () => {
    const team = generateTeam(2, ["WR", "WR"]);
    team[0] = { ...team[0]!, topSpeedMps: 6, accelMps2: 4, hrMaxBpm: 185, hrRestBpm: 55, vo2max: 60 };
    const sc = buildScenario("conditioning", field, { seed: 1, minutes: 3, cast: team });
    expect(sc.physiques[0]!.vmax).toBe(6);
    expect(sc.physiques[0]!.vmax / sc.physiques[0]!.tau).toBeCloseTo(4);
    expect(sc.physiques[0]!.physiology!.heart).toMatchObject({ hrMax: 185, hrRest: 55, vo2max: 60 });
    let top0 = 0;
    let top1 = 0;
    for (let t = 0; t < sc.durationS; t += 0.25) {
      top0 = Math.max(top0, sc.motions[0]!(t).speed);
      top1 = Math.max(top1, sc.motions[1]!(t).speed);
    }
    expect(top0).toBeLessThanOrEqual(6 + 1e-9);
    expect(top0).toBeGreaterThan(5);
    expect(top1).toBeGreaterThan(6.5); // the drawn WR is faster
    const hr = sc.heartRates[0]!;
    expect(hr(0)).toBeGreaterThanOrEqual(55);
    for (let t = 0; t < sc.durationS; t += 1) expect(hr(t)!).toBeLessThanOrEqual(185);
  });
});

describe("lab run specification (P03-M04)", () => {
  it("validates scenario, rate, squad and device settings", () => {
    expect(validateLabSpec(spec())).toEqual([]);
    expect(validateLabSpec(spec({ device: { ...spec().device, samplingHz: 3 } })).join()).toMatch(/sampling rate/);
    expect(validateLabSpec(spec({ scenario: "scrimmage", athletes: 10 })).join()).toMatch(/fixed/);
    expect(validateLabSpec(spec({ team: generateTeam(1), athletes: 5 })).join()).toMatch(/from the team/);
    expect(validateLabSpec(spec({ device: { ...spec().device, profile: "nope" } })).join()).toMatch(/profile/);
    expect(validateLabSpec(spec({ device: { ...spec().device, packetLoss: 2 } })).join()).toMatch(/probability/);
    // P06-M04: the play scenario needs a valid play with players; other scenarios take none.
    const play = { id: "p1", name: "Test play", version: 1, document: testPlay() };
    expect(validateLabSpec(spec({ scenario: "play", minutes: 2, play }))).toEqual([]);
    expect(validateLabSpec(spec({ scenario: "play", minutes: 2 })).join()).toMatch(/needs a play/);
    expect(validateLabSpec(spec({ scenario: "play", minutes: 2, play: { ...play, document: { ...play.document, players: [], actions: [] } } })).join()).toMatch(/no players/);
    expect(validateLabSpec(spec({ scenario: "play", minutes: 2, play: { ...play, document: { ...play.document, name: "" } } })).join()).toMatch(/^play: /);
    expect(validateLabSpec(spec({ play })).join()).toMatch(/only the play scenario/);
  });

  it("a play run has one labelled synthetic device per drawn player, with its side", () => {
    const doc = testPlay();
    const { roster } = buildLabRoster(spec({ scenario: "play", minutes: 2, athletes: null, play: { id: "p1", name: doc.name, version: 1, document: doc } }), field);
    expect(roster).toHaveLength(doc.players.length);
    expect(roster[0]!.athleteLabel).toMatch(/^Synthetic LT \(OL\)/);
    expect(roster.filter((r) => r.team === "Defense")).toHaveLength(11);
  });

  it("the same spec builds the same devices and the same telemetry; a different seed does not", () => {
    const s = spec({ team: generateTeam(4, ["WR", "CB", "OL", "DL"]), failures: [{ device: 1, kind: "outage", atS: 10, durationS: 5 }] });
    const a = buildLabRoster(s, field);
    const b = buildLabRoster(structuredClone(s), field);
    expect(a.roster.map((r) => r.athleteLabel)).toEqual(b.roster.map((r) => r.athleteLabel));
    expect(a.roster.map((r) => r.marker)).toEqual(s.team!.map((m) => String(m.number)));
    for (let i = 0; i < a.roster.length; i++) expect(offline(a.roster[i]!, 0, 60)).toEqual(offline(b.roster[i]!, 0, 60));
    const c = buildLabRoster({ ...s, seed: 8 }, field);
    expect(offline(c.roster[0]!, 0, 60)).not.toEqual(offline(a.roster[0]!, 0, 60));
  });

  it("applies impairments and failures to the right devices", () => {
    const r = buildLabRoster(
      spec({
        athletes: 4,
        device: { ...spec().device, packetLoss: 0.2, latencyMs: 800, missing: 0.1, noiseM: 5, failuresPerHour: 0 },
        failures: [
          { device: 0, kind: "outage", atS: 10, durationS: null },
          { device: 1, kind: "battery", atS: 30, durationS: null },
          { device: 2, kind: "late", atS: 0, durationS: null },
          { device: 3, kind: "duplicates", atS: 0, durationS: null },
        ],
      }),
      field,
    ).roster;
    expect(r[0]!.profile.packetLoss.probability).toBe(0.2);
    expect(r[0]!.profile.latency.meanMs).toBe(800);
    expect(r[0]!.profile.accuracy.noiseM).toBe(5);
    expect(r[0]!.profile.missing.hr).toBe(0.1);
    expect(r[0]!.profile.connection.outages).toEqual([{ atS: 10, durationS: null }]);
    expect(r[1]!.profile.connection.outages).toEqual([]); // not shared between devices
    // Device 1 stops at 30 s: battery.
    const d = new PhantomDevice({ profile: r[1]!.profile, seed: 1, startMs: 0, field, motion: r[1]!.motion });
    for (let k = 0; k < 40; k++) d.tick();
    expect(d.stopped).toBe("battery");
    expect(d.stats.taken).toBe(30);
    expect(r[2]!.faults.delayEvery).toBe(5);
    expect(r[3]!.faults.resendPrevious).toBe(true);
    expect(() => buildLabRoster(spec({ athletes: 2, failures: [{ device: 5, kind: "late", atS: 0, durationS: null }] }), field)).toThrow(/device 6/);
  });

  it("a disconnect injected while running equals the same outage configured from the start", () => {
    const r = buildLabRoster(spec({ athletes: 1 }), field).roster[0]!;
    let at: { atS: number; durationS: number | null } | null = null;
    const live = offline(r, 1000, 60, (d, k) => {
      if (k === 20) at = d.addOutage(12);
    });
    expect(at).toEqual({ atS: 20, durationS: 12 });
    const planned = offline({ ...r, profile: { ...r.profile, connection: { ...r.profile.connection, outages: [at!] } } }, 1000, 60);
    expect(live).toEqual(planned);
    expect(live).not.toEqual(offline(r, 1000, 60));
  });

  it("backdates the simulated start so samples are never ahead of the wall clock", () => {
    const wall = Date.UTC(2026, 11, 11, 15, 0, 0, 437);
    const start = labSimStartMs(wall, 600.3);
    expect(start % 1000).toBe(0);
    expect(start + 600.3 * 1000).toBeLessThanOrEqual(wall - 60_000);
  });

  it("limits the speed by the work per wall second (samples and requests)", () => {
    expect(maxRateFor(28, { samplingHz: 1, transmitIntervalS: 5 })).toBe(10);
    expect(maxRateFor(28, { samplingHz: 20, transmitIntervalS: 0.5 })).toBeCloseTo(2000 / 560);
    // Sending every sample on its own costs a request per sample.
    expect(maxRateFor(28, { samplingHz: 10, transmitIntervalS: null })).toBeCloseTo(500 / 280);
  });
});

describe("runs at any speed give the same telemetry (P03-M04)", () => {
  function capture() {
    const stored = new Map<string, TelemetrySampleInput[]>();
    const fetchImpl = (async (_url: URL, init?: RequestInit) => {
      const b = telemetryBatchSchema.parse(JSON.parse(String(init!.body)));
      const list = stored.get(b.deviceId) ?? [];
      let accepted = 0;
      for (const s of b.samples) if (!list.some((x) => x.seq === s.seq)) (list.push(s), accepted++);
      stored.set(b.deviceId, list);
      return new Response(JSON.stringify({ accepted, duplicates: b.samples.length - accepted }), { status: 202 });
    }) as typeof fetch;
    return { stored, fetchImpl };
  }
  const sorted = (m: Map<string, TelemetrySampleInput[]>) =>
    [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, [...v].sort((x, y) => x.seq - y.seq)]);

  it("10× straight through, and 4× with a pause and a speed change", async () => {
    const s = spec({ athletes: 3, device: { ...spec().device, profile: "vest-gnss-10hz", samplingHz: 10 } });
    const startMs = Date.now() - 600_000;
    const go = async (rate: number, during?: (c: SimClock) => Promise<void>) => {
      const { roster } = buildLabRoster(s, field);
      const srv = capture();
      const clock = new SimClock({ startMs, rate });
      const run = runPhantomSquad({
        target: { baseUrl: "http://lab.invalid", token: "t", fetchImpl: srv.fetchImpl },
        sessionId: "ses_x", roster, field, count: 40, startMs, now: clock.now, sleep: clock.sleep,
      });
      await during?.(clock);
      const res = await run;
      return { stored: sorted(srv.stored), taken: res.reduce((n, r) => n + r.samplesTaken, 0) };
    };
    const fast = await go(10);
    const slow = await go(4, async (c) => {
      await new Promise((r) => setTimeout(r, 150));
      c.pause();
      await new Promise((r) => setTimeout(r, 150));
      c.resume();
      c.setRate(10);
    });
    expect(fast.taken).toBe(120);
    expect(slow.stored).toEqual(fast.stored);
  });
});

describe("team membership and positions registered with the devices (P04-M01)", () => {
  it("scenarios with two sides register Offense / Defense; others the team's name; positions always", () => {
    const scrim = buildLabRoster(spec({ scenario: "scrimmage", athletes: null }), field, "Synthetic Hawks").roster;
    expect(new Set(scrim.map((s) => s.team))).toEqual(new Set(["Offense", "Defense"]));
    expect(scrim.every((s) => s.playingPosition !== null)).toBe(true);
    expect(scrim.filter((s) => s.playingPosition === "QB").every((s) => s.team === "Offense")).toBe(true);
    expect(scrim.filter((s) => s.playingPosition === "CB").every((s) => s.team === "Defense")).toBe(true);
    const cond = buildLabRoster(spec(), field, "Synthetic Hawks").roster;
    expect(cond.every((s) => s.team === "Synthetic Hawks" && s.playingPosition !== null)).toBe(true);
    expect(buildLabRoster(spec(), field).roster.every((s) => s.team === null)).toBe(true);
  });

  it("the team name changes nothing in the telemetry", () => {
    const a = buildLabRoster(spec(), field, "A").roster;
    const b = buildLabRoster(spec(), field).roster;
    const startMs = Date.UTC(2026, 0, 1);
    expect(offline(a[3]!, startMs, 30)).toEqual(offline(b[3]!, startMs, 30));
  });
});
