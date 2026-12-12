#!/usr/bin/env -S npx tsx
import { parseArgs } from "node:util";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { PROFILES, validateProfile, type DeviceProfile } from "./device";
import { SCENARIOS, SCENARIO_NAMES, FIXED_SQUAD, type ScenarioName } from "./football";
import { buildRoster, createSyntheticSession, joinSyntheticSession, postSessionEvent, runPhantomSquad, type FaultPreset } from "./phantom";

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: {
    api: { type: "string", default: process.env.KINETICS_API_URL ?? "http://localhost:4000" },
    web: { type: "string", default: process.env.KINETICS_WEB_URL ?? "http://localhost:3000" },
    token: { type: "string", default: process.env.KINETICS_API_TOKEN },
    hz: { type: "string" },
    profile: { type: "string", default: "ideal" },
    seed: { type: "string", default: "1" },
    tx: { type: "string" },
    "noise-m": { type: "string" },
    "drift-m": { type: "string" },
    "drift-tau-s": { type: "string" },
    "clock-offset-ms": { type: "string" },
    "clock-ppm": { type: "string" },
    "battery-start": { type: "string" },
    "battery-drain": { type: "string" },
    "latency-ms": { type: "string" },
    "jitter-ms": { type: "string" },
    loss: { type: "string" },
    "no-retransmit": { type: "boolean", default: false },
    "failures-per-hour": { type: "string" },
    "outage-s": { type: "string" },
    outage: { type: "string", multiple: true },
    missing: { type: "string" },
    "list-profiles": { type: "boolean", default: false },
    scenario: { type: "string" },
    minutes: { type: "string" },
    "list-scenarios": { type: "boolean", default: false },
    athletes: { type: "string" },
    faults: { type: "string" },
    count: { type: "string" },
    session: { type: "string" },
    quiet: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

if (values["list-profiles"]) {
  for (const [name, make] of Object.entries(PROFILES)) console.log(`${name.padEnd(15)} ${make().description}`);
  process.exit(0);
}

if (values["list-scenarios"]) {
  for (const n of SCENARIO_NAMES) {
    const d = SCENARIOS[n];
    console.log(`${n.padEnd(13)} ${d.title}: ${d.description} (${d.defaultAthletes} athletes${FIXED_SQUAD.includes(n) ? ", fixed" : ""}, ${d.defaultMinutes} min)`);
  }
  process.exit(0);
}

if (values.help || !values.token) {
  console.log(`Kinetics phantom squad — sends SYNTHETIC telemetry through the real ingestion API.

Usage: pnpm simulate -- [--athletes 22] [--profile ideal] [--hz 1] [--seed 1] [--faults demo|none]
                        [--count N] [--session ID] [--api URL] [--web URL] [--token TOKEN] [--quiet]
  --session   join a session started in the web app (default: create a new one)
  --athletes  number of phantom athletes (1–99, default 22)
  --faults    demo (default): the last five phantoms each inject one fault —
              disconnect, delayed samples, duplicate resends, position gaps,
              no battery reporting + one malformed packet. none: no faults.
  --count     samples per phantom, then stop (default: run until Ctrl-C, a flat battery
              or the end of the scenario)

Football scenarios (docs/football-movement.md). SYNTHETIC movement from researched ranges.
  --scenario NAME       warmup, conditioning, routes, passing, coverage, scrimmage (--list-scenarios);
                        "play" (a drawn play) runs from the Simulation Lab only
                        default faults with a scenario: none
  --minutes N           scenario length (default: the scenario's own)
  --token     an API token with the coach role (kt_…), defaults to $KINETICS_API_TOKEN (required).
              An administrator creates one in Kinetics: Administration → API tokens.
              Each phantom then sends with its own device credential, issued when it is registered.

Device model (docs/simulator.md). Same --seed and settings ⇒ the same telemetry.
  --profile NAME        ideal (default), phone-gnss, watch-gnss-hr, vest-gnss-10hz, lps-20hz
                        (illustrative settings, not real products; --list-profiles)
  --hz HZ               sampling rate, 0 < HZ ≤ 20 (0.1, 1, 5, 10, 20 verified)
  --tx S                seconds between transmissions (samples in between are batched)
  --noise-m M           position noise SD          --drift-m M / --drift-tau-s S  GNSS drift
  --clock-offset-ms MS  device clock offset        --clock-ppm PPM               clock drift
  --battery-start 0..1  --battery-drain PER_HOUR   (the device stops when it runs out)
  --latency-ms MS       --jitter-ms MS             network delay per transmission
  --loss P              lost transmissions (0–1);  --no-retransmit drops their samples
  --failures-per-hour N random outages;  --outage-s S mean length;  --outage AT:DUR scheduled
                        (seconds; DUR "forever" = never reconnects; repeatable)
  --missing P           probability that each measurement is missing (sent as null)`);
  process.exit(values.token ? 0 : 1);
}

/** Settings errors: one clear line and exit code 2, no stack trace. */
function fail(message: string): never {
  console.error(`Error: ${message}`);
  process.exit(2);
}
const num = (k: keyof typeof values) => {
  if (values[k] === undefined) return undefined;
  const v = Number(values[k]);
  if (!Number.isFinite(v)) fail(`--${String(k)} must be a number (got "${values[k]}")`);
  return v;
};
const hz = values.hz === undefined ? null : Number(values.hz);
if (hz !== null && Number.isNaN(hz)) fail(`--hz must be a number (got "${values.hz}")`);
if (hz !== null && !(hz > 0 && hz <= 20)) fail("--hz must be in (0, 20]");
if (!PROFILES[values.profile!]) fail(`--profile must be one of ${Object.keys(PROFILES).join(", ")}`);
const base = PROFILES[values.profile!]!(hz === null ? undefined : { samplingHz: hz });
const set = <T,>(v: T | undefined, fallback: T) => (v === undefined || Number.isNaN(v as number) ? fallback : v);
const missingP = num("missing");
const profile: DeviceProfile = {
  ...base,
  transmitIntervalS: set(num("tx"), base.transmitIntervalS),
  accuracy: { ...base.accuracy, noiseM: set(num("noise-m"), base.accuracy.noiseM) },
  gpsDrift:
    num("drift-m") === undefined ? base.gpsDrift : { sigmaM: num("drift-m")!, tauS: set(num("drift-tau-s"), base.gpsDrift?.tauS ?? 60) },
  clock: { offsetMs: set(num("clock-offset-ms"), base.clock.offsetMs), driftPpm: set(num("clock-ppm"), base.clock.driftPpm) },
  battery:
    num("battery-start") === undefined && num("battery-drain") === undefined
      ? base.battery
      : {
          startLevel: set(num("battery-start"), base.battery?.startLevel ?? 1),
          drainPerHour: set(num("battery-drain"), base.battery?.drainPerHour ?? 0),
          shutdownAt: base.battery?.shutdownAt ?? 0,
        },
  latency: { meanMs: set(num("latency-ms"), base.latency.meanMs), jitterMs: set(num("jitter-ms"), base.latency.jitterMs) },
  packetLoss: { probability: set(num("loss"), base.packetLoss.probability), retransmit: values["no-retransmit"] ? false : base.packetLoss.retransmit },
  connection: {
    failuresPerHour: set(num("failures-per-hour"), base.connection.failuresPerHour),
    meanOutageS: set(num("outage-s"), base.connection.meanOutageS),
    outages: [
      ...base.connection.outages,
      ...(values.outage ?? []).map((o) => {
        const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?|forever)$/.exec(o);
        if (!m) fail(`--outage must be AT:DURATION in seconds, or AT:forever (got "${o}")`);
        return { atS: Number(m[1]), durationS: m[2] === "forever" ? null : Number(m[2]) };
      }),
    ],
  },
  missing: missingP === undefined ? base.missing : { position: missingP, speed: missingP, heading: missingP, hr: missingP, battery: missingP },
};
const problems = validateProfile(profile);
if (problems.length) fail(`Invalid device settings: ${problems.join("; ")}`);
const seed = Number(values.seed);
if (!Number.isInteger(seed) || seed < 0) fail("--seed must be a non-negative integer");
let scenario: ScenarioName | undefined;
if (values.scenario !== undefined) {
  if (!(SCENARIO_NAMES as string[]).includes(values.scenario)) fail(`--scenario must be one of ${SCENARIO_NAMES.join(", ")}`);
  scenario = values.scenario as ScenarioName;
  if (scenario === "play") fail("--scenario play runs a play drawn in the playbook: start it from the Simulation Lab (/lab)");
}
const minutes = num("minutes");
if (minutes !== undefined && !(minutes > 0 && minutes <= 180)) fail("--minutes must be in (0, 180]");
if (scenario && values.athletes !== undefined && FIXED_SQUAD.includes(scenario)) fail(`--athletes cannot be changed for the ${scenario} scenario (its squad is fixed)`);
const athletes = Number(values.athletes ?? (scenario ? SCENARIOS[scenario].defaultAthletes : 22));
if (!Number.isInteger(athletes) || athletes < 1 || athletes > 99) fail("--athletes must be a whole number from 1 to 99");
const preset = (values.faults ?? (scenario ? "none" : "demo")) as FaultPreset;
if (preset !== "demo" && preset !== "none") fail("--faults must be demo or none");

const target = { baseUrl: values.api!, token: values.token };
let session;
let roster;
if (values.session) {
  // Use the joined session's own field calibration.
  const probe = await fetch(new URL(`/v1/sessions/${encodeURIComponent(values.session)}`, target.baseUrl), {
    headers: { authorization: `Bearer ${target.token}` },
  });
  if (!probe.ok) throw new Error(`Session ${values.session}: ${probe.status} ${await probe.text()}`);
  const { session: s } = (await probe.json()) as { session: { field: typeof SYNTHETIC_DEMO_FIELD } };
  roster = buildRoster(athletes, s.field, null, preset, { profile, seed, scenario, minutes });
  session = await joinSyntheticSession(target, { sessionId: values.session, roster });
} else {
  roster = buildRoster(athletes, SYNTHETIC_DEMO_FIELD, null, preset, { profile, seed, scenario, minutes });
  session = await createSyntheticSession(target, { field: SYNTHETIC_DEMO_FIELD, roster, name: scenario ? `${SCENARIOS[scenario].title} (synthetic)` : undefined });
}
const field = session.field;
console.log(
  `SYNTHETIC session ${session.id}${values.session ? " (joined)" : ""} · ${roster.length} phantom athletes · ` +
    `profile ${profile.name} · ${profile.samplingHz} Hz sampling · ` +
    `${profile.transmitIntervalS === null ? "sent every sample" : `sent every ${profile.transmitIntervalS} s`} · seed ${seed} · faults: ${preset}`,
);
const endS = roster[0]?.scenarioEndS;
if (scenario && endS !== undefined) {
  console.log(`Scenario: ${SCENARIOS[scenario].title} — ${Math.round(endS / 60)} min of synthetic movement (docs/football-movement.md).`);
  for (const s of roster) console.log(`  #${s.marker} ${s.athleteLabel}: ${s.role}`);
}
for (const s of roster) {
  if (s.role.includes("FAULT")) console.log(`  #${s.marker} ${s.deviceId}: ${s.role}`);
}
const withHr = roster.filter((s) => s.capabilities.hr).length;
if (withHr > 0) {
  console.log(
    `Heart rate (${withHr} devices): SIMULATED by a model (docs/physiology.md), labelled synthetic.hr-model/1. ` +
      "Illustrative and unvalidated; not for medical, clinical or safety use.",
  );
}
console.log(`Watch live: ${values.web}/sessions/${session.id}`);

// The drill on the session's timeline (P04-M01), shown in the live view.
const drill = scenario ? `${SCENARIOS[scenario].title} (synthetic)` : null;
const noteDrill = async (kind: "drill_start" | "drill_end") => {
  if (!drill) return;
  await postSessionEvent(target, session.id, { kind, label: drill, source: "simulator" }).catch((e: Error) =>
    console.warn(`Could not record the drill ${kind === "drill_start" ? "start" : "end"}: ${e.message}`),
  );
};
await noteDrill("drill_start");

const ac = new AbortController();
process.on("SIGINT", () => ac.abort());
process.on("SIGTERM", () => ac.abort());
const results = await runPhantomSquad({
  target,
  sessionId: session.id,
  roster,
  field,
  count: values.count ? Number(values.count) : endS !== undefined ? Math.ceil(endS * profile.samplingHz) + 1 : undefined,
  signal: ac.signal,
  onEvent: (e) => {
    if (values.quiet || e.kind === "sent" || e.kind === "lost") return;
    console.warn(`${e.deviceId} seq ${e.seq} ${e.kind}: ${e.detail ?? ""}`);
  },
});
await noteDrill("drill_end");
const sum = (k: "samplesTaken" | "samplesAccepted" | "duplicates" | "rejectedBatches" | "pending" | "lostTransmissions" | "droppedByLoss" | "outages") =>
  results.reduce((n, r) => n + r[k], 0);
console.log(
  `Done: ${sum("samplesTaken")} taken, ${sum("samplesAccepted")} accepted, ${sum("duplicates")} duplicates, ` +
    `${sum("rejectedBatches")} rejected batches, ${sum("pending")} unsent (${results.length} devices). ` +
    `Simulated: ${sum("lostTransmissions")} lost transmissions, ${sum("droppedByLoss")} samples dropped, ${sum("outages")} outages, ` +
    `${results.filter((r) => r.stopReason === "battery").length} flat batteries.`,
);
