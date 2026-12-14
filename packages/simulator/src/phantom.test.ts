import { describe, expect, it } from "vitest";
import { isOnField, SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { telemetryBatchSchema, type TelemetryBatch } from "@kinetics/telemetry";
import { buildRoster, joinSyntheticSession, registerRoster, runPhantomDevice, runPhantomSquad, type ApiTarget, type PhantomSpec } from "./phantom";

/** A minimal in-memory stand-in for POST /v1/telemetry: validates with the real schema and dedupes by seq. */
function fakeServer(opts: { failStatus?: (call: number) => number | null; endedFromCall?: number } = {}) {
  const stored = new Map<string, TelemetryBatch["samples"]>();
  const arrivals: Array<{ deviceId: string; seq: number }> = [];
  let calls = 0;
  let rejected = 0;
  const fetchImpl = (async (_url: URL, init?: RequestInit) => {
    calls++;
    const forced = opts.failStatus?.(calls);
    if (forced) return new Response(JSON.stringify({ error: "forced" }), { status: forced });
    const parsed = telemetryBatchSchema.safeParse(JSON.parse(String(init!.body)));
    if (!parsed.success) {
      rejected++;
      return new Response(JSON.stringify({ error: "invalid_request" }), { status: 400 });
    }
    const list = stored.get(parsed.data.deviceId) ?? [];
    let accepted = 0;
    for (const s of parsed.data.samples) {
      if (list.some((x) => x.seq === s.seq)) continue;
      list.push(s);
      arrivals.push({ deviceId: parsed.data.deviceId, seq: s.seq });
      accepted++;
    }
    stored.set(parsed.data.deviceId, list);
    const ended = opts.endedFromCall !== undefined && calls >= opts.endedFromCall ? { sessionEnded: true, afterEnd: 0 } : {};
    return new Response(JSON.stringify({ accepted, duplicates: parsed.data.samples.length - accepted, ...ended }), { status: 202 });
  }) as typeof fetch;
  return { fetchImpl, stored, arrivals, calls: () => calls, rejected: () => rejected };
}

const field = SYNTHETIC_DEMO_FIELD;
const noSleep = async () => {};
let clock = Date.UTC(2026, 0, 1);
const now = () => clock;

function run(spec: PhantomSpec, server: ReturnType<typeof fakeServer>, count = 40) {
  return runPhantomDevice({
    target: { baseUrl: "http://fake", token: "t", fetchImpl: server.fetchImpl },
    sessionId: "ses_x", spec, field, hz: 1, count, now, sleep: noSleep,
  });
}
const byRole = (roster: PhantomSpec[], text: string) => roster.find((s) => s.role.includes(text))!;

describe("buildRoster", () => {
  const roster = buildRoster(22, field, 1);
  it("builds 22 synthetic athletes with unique device ids, athlete ids and markers", () => {
    expect(roster).toHaveLength(22);
    for (const k of ["deviceId", "athleteId", "marker"] as const) expect(new Set(roster.map((s) => s[k])).size).toBe(22);
    expect(roster.every((s) => s.athleteLabel.startsWith("Synthetic"))).toBe(true);
  });
  it("keeps every phantom on the field at plausible running speeds (≤ 8 m/s)", () => {
    for (const s of roster) {
      for (let t = 0; t < 120; t += 0.5) {
        const m = s.motion(t);
        expect(isOnField(m), s.deviceId).toBe(true);
        expect(m.speed, s.deviceId).toBeLessThanOrEqual(8);
      }
    }
  });
  it("mixes capabilities and position inputs; demo preset puts one fault on each of the last five", () => {
    expect(roster.some((s) => s.capabilities.hr) && roster.some((s) => !s.capabilities.hr)).toBe(true);
    expect(roster.some((s) => s.positionInput === "field") && roster.some((s) => s.positionInput === "geographic")).toBe(true);
    expect(roster.filter((s) => s.role.includes("FAULT")).map((s) => s.marker)).toEqual(["18", "19", "20", "21", "22"]);
    expect(buildRoster(22, field, 1, "none").some((s) => s.role.includes("FAULT"))).toBe(false);
  });
});

describe("runPhantomDevice faults (through the real wire schema)", () => {
  const roster = buildRoster(22, field, 1);

  it("a clean device delivers every sample once, in order, all valid", async () => {
    const server = fakeServer();
    const r = await run(roster[0]!, server);
    expect(r).toMatchObject({ samplesTaken: 40, samplesAccepted: 40, duplicates: 0, rejectedBatches: 0, pending: 0 });
    expect(server.arrivals.map((a) => a.seq)).toEqual([...Array(40).keys()]);
  });

  it("heart-rate-capable phantoms send synthetic heart rate labelled as such; others send null", async () => {
    const server = fakeServer();
    const hrSpec = roster.find((s) => s.capabilities.hr)!;
    const noHr = roster.find((s) => !s.capabilities.hr && !s.role.includes("FAULT"))!;
    await run(hrSpec, server, 3);
    await run(noHr, server, 3);
    const hr = server.stored.get(hrSpec.deviceId)!;
    expect(hr.every((s) => s.source.hr === "synthetic.hr-model/1" && s.synthetic)).toBe(true);
    expect(hr.every((s) => s.hr !== null && s.hr >= 40 && s.hr <= 215)).toBe(true);
    expect(server.stored.get(noHr.deviceId)!.every((s) => s.hr === null)).toBe(true);
  });

  it("disconnect: stops transmitting at 15 s and leaves the rest unsent", async () => {
    const server = fakeServer();
    const r = await run(byRole(roster, "silent"), server);
    expect(r.samplesAccepted).toBe(15);
    expect(r.pending).toBe(25);
  });

  it("delayed samples arrive after newer ones (late / out of order)", async () => {
    const server = fakeServer();
    const r = await run(byRole(roster, "delayed"), server);
    const seqs = server.arrivals.map((a) => a.seq);
    const outOfOrder = seqs.filter((s, i) => i > 0 && s < Math.max(...seqs.slice(0, i)));
    expect(outOfOrder.length).toBeGreaterThanOrEqual(6);
    expect(r.samplesAccepted + r.pending).toBe(40);
  });

  it("resends produce duplicates that the server ignores", async () => {
    const server = fakeServer();
    const r = await run(byRole(roster, "duplicates"), server);
    expect(r.duplicates).toBe(39);
    expect(r.samplesAccepted).toBe(40);
  });

  it("position gaps send null coordinates and null accuracy, never 0", async () => {
    const server = fakeServer();
    await run(byRole(roster, "gaps"), server);
    const gaps = server.stored.get(byRole(roster, "gaps").deviceId)!.filter((s) => s.lat === null && s.x === null);
    expect(gaps.length).toBeGreaterThanOrEqual(9);
    expect(gaps.every((s) => s.hAcc === null && s.source.position === null)).toBe(true);
  });

  it("the malformed packet is rejected by the schema; battery is null when not capable", async () => {
    const server = fakeServer();
    const spec = byRole(roster, "malformed");
    const r = await run(spec, server);
    expect(server.rejected()).toBe(1);
    expect(r.samplesAccepted).toBe(40);
    expect(server.stored.get(spec.deviceId)!.every((s) => s.battery === null)).toBe(true);
  });

  it("drops a batch refused as invalid instead of retrying it forever; keeps one that failed transiently", async () => {
    const invalid = fakeServer({ failStatus: (n) => (n === 2 ? 422 : null) });
    const r1 = await run(roster[0]!, invalid, 5);
    expect(r1).toMatchObject({ samplesAccepted: 4, rejectedBatches: 1, pending: 0 });
    const transient = fakeServer({ failStatus: (n) => (n === 2 ? 503 : null) });
    const r2 = await run(roster[0]!, transient, 5);
    expect(r2).toMatchObject({ samplesAccepted: 5, rejectedBatches: 0, pending: 0 });
  });

  it("stops on session end (409)", async () => {
    const server = fakeServer({ failStatus: (n) => (n >= 3 ? 409 : null) });
    const r = await run(roster[0]!, server, 10);
    expect(r.samplesTaken).toBe(3);
  });

  it("stops when a 202 says the session ended (P08-M04)", async () => {
    const server = fakeServer({ endedFromCall: 3 });
    const r = await run(roster[0]!, server, 10);
    expect(server.calls()).toBe(3);
    expect(r.samplesAccepted).toBe(3);
    expect(r.stopReason).toBe("session_ended");
  });

  it("reports mixed late-upload accepted/duplicate/afterEnd counts, pending samples, and session_ended stopReason (audit #238)", async () => {
    let calls = 0;
    const events: { kind: string; detail?: string }[] = [];
    const fetchImpl = (async (_url: URL, init?: RequestInit) => {
      calls++;
      const body = JSON.parse(String(init!.body)) as { samples: unknown[] };
      if (calls === 1) {
        return new Response(JSON.stringify({ accepted: body.samples.length, duplicates: 0 }), { status: 202 });
      }
      // Second batch returns a mixed 202: 1 accepted, 1 duplicate, 2 afterEnd refused, sessionEnded: true.
      return new Response(
        JSON.stringify({ accepted: 1, duplicates: 1, sessionEnded: true, afterEnd: 2 }),
        { status: 202 },
      );
    }) as typeof fetch;
    // Use delayEvery so a delayed sample stays in flight (pending) when call 2 returns sessionEnded: true.
    const spec = {
      ...roster[0]!,
      faults: { delayEvery: 2 },
      profile: {
        ...roster[0]!.profile,
        samplingHz: 1,
        transmitIntervalS: 4,
      },
    };
    const r = await runPhantomDevice({
      target: { baseUrl: "http://fake", token: "t", fetchImpl },
      sessionId: "ses_mixed",
      spec,
      field,
      count: 15,
      startMs: Date.UTC(2026, 0, 1),
      now: () => 0,
      sleep: async () => {},
      onEvent: (e) => events.push({ kind: e.kind, detail: e.detail }),
    });
    expect(calls).toBe(2);
    expect(r.samplesAccepted).toBe(4); // 3 from call 1 (1 delayed) + 1 from call 2
    expect(r.duplicates).toBe(1);
    expect(r.afterEndRefused).toBe(2);
    expect(r.rejectedBatches).toBe(0);
    expect(r.droppedByLoss).toBe(0);
    expect(r.pending).toBeGreaterThan(0);
    expect(r.stopReason).toBe("session_ended");
    expect(r.samplesTaken).toBeLessThan(15);
    expect(events.at(-1)?.detail).toContain("session_ended");
  });

  it("runs a whole squad concurrently", async () => {
    clock += 1;
    const server = fakeServer();
    const results = await runPhantomSquad({
      target: { baseUrl: "http://fake", token: "t", fetchImpl: server.fetchImpl },
      sessionId: "ses_x", roster, field, hz: 1, count: 20, now, sleep: noSleep,
    });
    expect(results).toHaveLength(22);
    expect(server.stored.size).toBe(22);
  });
});

describe("joinSyntheticSession", () => {
  const roster = buildRoster(2, field, 1);
  function fake(session: Record<string, unknown>, registerStatus = 201) {
    const registered: string[] = [];
    const fetchImpl = (async (url: URL, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET") return new Response(JSON.stringify({ session, devices: [] }), { status: 200 });
      registered.push(JSON.parse(String(init!.body)).deviceId);
      return new Response("{}", { status: registerStatus });
    }) as typeof fetch;
    return { target: { baseUrl: "http://fake", token: "t", fetchImpl }, registered };
  }
  const base = { id: "ses_web", name: "From web", sport: "american_football", startedAt: "2026-01-01T00:00:00Z", field };

  it("registers the roster to an open synthetic session started elsewhere", async () => {
    const f = fake({ ...base, synthetic: true, endedAt: null });
    const s = await joinSyntheticSession(f.target, { sessionId: "ses_web", hz: 1, roster });
    expect(s.id).toBe("ses_web");
    expect(f.registered).toEqual(["phantom-01", "phantom-02"]);
  });
  it("refuses real or ended sessions, and explains a repeat join", async () => {
    await expect(joinSyntheticSession(fake({ ...base, synthetic: false, endedAt: null }).target, { sessionId: "ses_web", hz: 1, roster })).rejects.toThrow(/not synthetic/);
    await expect(joinSyntheticSession(fake({ ...base, synthetic: true, endedAt: "2026-01-01T01:00:00Z" }).target, { sessionId: "ses_web", hz: 1, roster })).rejects.toThrow(/has ended/);
    await expect(joinSyntheticSession(fake({ ...base, synthetic: true, endedAt: null }, 409).target, { sessionId: "ses_web", hz: 1, roster })).rejects.toThrow(/already registered/);
  });
});

describe("device credentials (P07-M01)", () => {
  it("keeps the credential each registration returns and sends each device's telemetry with its own", async () => {
    const roster = buildRoster(2, field, 1);
    const auths: { path: string; auth: string | null }[] = [];
    const fetchImpl = (async (url: URL, init?: RequestInit) => {
      const path = new URL(url).pathname;
      auths.push({ path, auth: new Headers(init?.headers).get("authorization") });
      if (path.endsWith("/devices")) {
        const deviceId = JSON.parse(String(init!.body)).deviceId as string;
        return new Response(JSON.stringify({ deviceId, credential: `kd_${deviceId}` }), { status: 201 });
      }
      if (path === "/v1/telemetry") return new Response(JSON.stringify({ accepted: 1, duplicates: 0 }), { status: 202 });
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const target: ApiTarget = { baseUrl: "http://fake", token: "kt_coach", fetchImpl };
    await registerRoster(target, "ses_x", roster, 1);
    expect([...target.deviceTokens!.entries()]).toEqual([["ses_x/phantom-01", "kd_phantom-01"], ["ses_x/phantom-02", "kd_phantom-02"]]);
    expect(auths.filter((a) => a.path.endsWith("/devices")).every((a) => a.auth === "Bearer kt_coach")).toBe(true);
    await runPhantomDevice({ target, sessionId: "ses_x", spec: roster[1]!, field, count: 2, startMs: Date.UTC(2026, 0, 1), now: () => 0, sleep: async () => {} });
    const sent = auths.filter((a) => a.path === "/v1/telemetry");
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((a) => a.auth === "Bearer kd_phantom-02")).toBe(true);
  });
});
