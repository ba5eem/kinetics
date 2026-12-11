#!/usr/bin/env -S npx tsx
import { parseArgs } from "node:util";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { buildRoster, createSyntheticSession, joinSyntheticSession, runPhantomSquad, type FaultPreset } from "./phantom";

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: {
    api: { type: "string", default: process.env.KINETICS_API_URL ?? "http://localhost:4000" },
    web: { type: "string", default: process.env.KINETICS_WEB_URL ?? "http://localhost:3000" },
    token: { type: "string", default: process.env.DEV_INGEST_TOKEN },
    hz: { type: "string", default: "1" },
    athletes: { type: "string", default: "22" },
    faults: { type: "string", default: "demo" },
    count: { type: "string" },
    session: { type: "string" },
    quiet: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

if (values.help || !values.token) {
  console.log(`Kinetics phantom squad — sends SYNTHETIC telemetry through the real ingestion API.

Usage: pnpm simulate -- [--athletes 22] [--hz 1] [--faults demo|none] [--count N]
                        [--session ID] [--api URL] [--web URL] [--token TOKEN] [--quiet]
  --session   join a session started in the web app (default: create a new one)
  --athletes  number of phantom athletes (1–99, default 22)
  --faults    demo (default): the last five phantoms each inject one fault —
              disconnect, delayed samples, duplicate resends, position gaps,
              no battery reporting + one malformed packet. none: no faults.
  --count     samples per phantom, then stop (default: run until Ctrl-C)
  --token     defaults to $DEV_INGEST_TOKEN (required)`);
  process.exit(values.token ? 0 : 1);
}

const hz = Number(values.hz);
if (!(hz > 0 && hz <= 20)) throw new Error("--hz must be in (0, 20]");
const athletes = Number(values.athletes);
const preset = values.faults as FaultPreset;
if (preset !== "demo" && preset !== "none") throw new Error("--faults must be demo or none");

const target = { baseUrl: values.api!, token: values.token };
let session;
let roster;
if (values.session) {
  // Use the joined session's own field calibration.
  const probe = await fetch(new URL(`/v1/sessions/${encodeURIComponent(values.session)}`, target.baseUrl));
  if (!probe.ok) throw new Error(`Session ${values.session}: ${probe.status} ${await probe.text()}`);
  const { session: s } = (await probe.json()) as { session: { field: typeof SYNTHETIC_DEMO_FIELD } };
  roster = buildRoster(athletes, s.field, hz, preset);
  session = await joinSyntheticSession(target, { sessionId: values.session, hz, roster });
} else {
  roster = buildRoster(athletes, SYNTHETIC_DEMO_FIELD, hz, preset);
  session = await createSyntheticSession(target, { field: SYNTHETIC_DEMO_FIELD, hz, roster });
}
const field = session.field;
console.log(`SYNTHETIC session ${session.id}${values.session ? " (joined)" : ""} · ${roster.length} phantom athletes · ${hz} Hz · faults: ${preset}`);
for (const s of roster) {
  if (s.role.includes("FAULT")) console.log(`  #${s.marker} ${s.deviceId}: ${s.role}`);
}
console.log(`Watch live: ${values.web}/sessions/${session.id}`);

const ac = new AbortController();
process.on("SIGINT", () => ac.abort());
process.on("SIGTERM", () => ac.abort());
const results = await runPhantomSquad({
  target,
  sessionId: session.id,
  roster,
  field,
  hz,
  count: values.count ? Number(values.count) : undefined,
  signal: ac.signal,
  onEvent: (e) => {
    if (values.quiet || e.kind === "sent") return;
    console.warn(`${e.deviceId} seq ${e.seq} ${e.kind}: ${e.detail ?? ""}`);
  },
});
const sum = (k: "samplesTaken" | "samplesAccepted" | "duplicates" | "rejectedBatches" | "pending") =>
  results.reduce((n, r) => n + r[k], 0);
console.log(
  `Done: ${sum("samplesTaken")} taken, ${sum("samplesAccepted")} accepted, ${sum("duplicates")} duplicates, ` +
    `${sum("rejectedBatches")} rejected batches, ${sum("pending")} unsent (${results.length} devices).`,
);
