#!/usr/bin/env -S npx tsx
import { parseArgs } from "node:util";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { createSyntheticSession, runPhantomDevice } from "./phantom";

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: {
    api: { type: "string", default: process.env.KINETICS_API_URL ?? "http://localhost:4000" },
    web: { type: "string", default: process.env.KINETICS_WEB_URL ?? "http://localhost:3000" },
    token: { type: "string", default: process.env.DEV_INGEST_TOKEN },
    hz: { type: "string", default: "1" },
    count: { type: "string" },
    help: { type: "boolean", default: false },
  },
});

if (values.help || !values.token) {
  console.log(`Kinetics phantom device — sends SYNTHETIC telemetry through the real ingestion API.

Usage: pnpm simulate -- [--api URL] [--web URL] [--token TOKEN] [--hz 1] [--count N]
  --token defaults to $DEV_INGEST_TOKEN (required)`);
  process.exit(values.token ? 0 : 1);
}

const hz = Number(values.hz);
if (!(hz > 0 && hz <= 20)) throw new Error("--hz must be in (0, 20]");
const target = { baseUrl: values.api!, token: values.token };
const setup = await createSyntheticSession(target, { field: SYNTHETIC_DEMO_FIELD, hz });
console.log(`SYNTHETIC session ${setup.session.id} · device ${setup.deviceId} · ${hz} Hz`);
console.log(`Watch live: ${values.web}/sessions/${setup.session.id}`);

const ac = new AbortController();
process.on("SIGINT", () => ac.abort());
const r = await runPhantomDevice({
  target,
  sessionId: setup.session.id,
  deviceId: setup.deviceId,
  field: SYNTHETIC_DEMO_FIELD,
  hz,
  count: values.count ? Number(values.count) : undefined,
  signal: ac.signal,
  onSent: ({ seq, pending, error }) => {
    if (error) console.warn(`seq ${seq}: send failed (${pending} pending): ${error}`);
  },
});
console.log(`Done: ${r.samplesTaken} taken, ${r.samplesAccepted} accepted, ${r.duplicates} duplicates, ${r.pending} unsent.`);
