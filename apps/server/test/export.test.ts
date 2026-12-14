import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { TELEMETRY_SCHEMA_ID } from "@kinetics/telemetry";
import { buildApp } from "../src/app";
import { CSV_COLUMNS } from "../src/export";
import { makeOrg, resetDb, TEST_AUTH, type TestOrg } from "./helpers";

/**
 * Audit #7: a multi-page export reads one consistent snapshot, whatever is written while it streams, and an
 * aborted download releases its connection and transaction. Real PostgreSQL, real HTTP, synthetic data only.
 */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";
let pool: pg.Pool;
let app: FastifyInstance;
let base: string;
let org: TestOrg;
/** Called before the export reads each page after the first. */
let between: ((index: number) => Promise<void>) | null = null;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url });
  await resetDb(pool);
  org = await makeOrg(pool, "Export");
  app = await buildApp({
    pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH,
    exportOptions: { pageSize: 3, beforePage: async (i) => between?.(i) },
  });
  base = await app.listen({ port: 0, host: "127.0.0.1" });
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const CAPS = { position: true, speed: true, heading: false, hr: false, battery: false };

async function fixture() {
  const s = await app.inject({ method: "POST", url: "/v1/sessions", headers: org.coach, payload: { name: "Export", synthetic: true, field: SYNTHETIC_DEMO_FIELD } });
  const id = s.json().id as string;
  const creds = new Map<string, string>();
  const register = async (deviceId: string) => {
    const d = await app.inject({ method: "POST", url: `/v1/sessions/${id}/devices`, headers: org.coach, payload: { deviceId, athleteId: `ath-${deviceId}`, athleteLabel: `Synthetic ${deviceId}`, marker: deviceId, expectedIntervalS: 1, synthetic: true, capabilities: CAPS } });
    expect(d.statusCode).toBe(201);
    creds.set(deviceId, d.json().credential as string);
  };
  const ingest = async (deviceId: string, seqs: number[]) => {
    const r = await app.inject({
      method: "POST", url: "/v1/telemetry", headers: { authorization: `Bearer ${creds.get(deviceId)!}` },
      payload: { schema: TELEMETRY_SCHEMA_ID, sessionId: id, deviceId, samples: seqs.map((seq) => ({ seq, t: new Date(T0 + seq * 1000).toISOString(), x: 10 + seq, y: 20, speed: 2, synthetic: true })) },
    });
    expect(r.statusCode).toBe(202);
  };
  await register("A");
  await register("B");
  await ingest("A", [0, 5, 10, 15]);
  await ingest("B", [0, 5, 10, 15]);
  return { id, register, ingest };
}

const exportOf = (id: string, format: "csv" | "json", signal?: AbortSignal) =>
  fetch(`${base}/v1/sessions/${id}/export?format=${format}`, { headers: org.coach, signal });

/** The export's audit events, start and end, by exportId (audit #94). Waits for the end event, written on close. */
async function exportAudit(sessionId: string) {
  for (let i = 0; i < 60; i++) {
    const { rows } = await pool.query<{ action: string; outcome: string; detail: Record<string, unknown> }>(
      "SELECT action, outcome, detail FROM audit_event WHERE target_id = $1 AND action LIKE 'session.export%' ORDER BY id", [sessionId],
    );
    if (rows.some((r) => r.action === "session.export_end")) return rows;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("no session.export_end event");
}

describe("export reads one snapshot (audit #7)", () => {
  for (const format of ["csv", "json"] as const) {
    it(`${format}: writes on either side of the cursor while it streams are not in it, nor a device registered meanwhile`, async () => {
      const f = await fixture();
      // After the first page (A0, A5, A10): a delayed sample before the cursor, new ones after it, a new device.
      between = async (i) => {
        if (i !== 1) return;
        await f.ingest("A", [3, 20]);
        await f.ingest("B", [20]);
        await f.register("C");
        await f.ingest("C", [1]);
      };
      try {
        const res = await exportOf(f.id, format);
        expect(res.status).toBe(200);
        expect(res.headers.get("x-kinetics-synthetic")).toBe("true");
        const body = await res.text();
        let rows: { device: string; seq: number; synthetic: boolean }[];
        let devices: string[];
        if (format === "csv") {
          const lines = body.trim().split("\n");
          expect(lines[0]).toBe(CSV_COLUMNS.join(","));
          const col = (n: string) => CSV_COLUMNS.indexOf(n as (typeof CSV_COLUMNS)[number]);
          rows = lines.slice(1).map((l) => l.split(",")).map((c) => ({ device: c[col("device_id")]!, seq: Number(c[col("seq")]), synthetic: c[col("synthetic")] === "true" }));
          // Every row's athlete comes from the same snapshot's devices.
          devices = [...new Set(lines.slice(1).map((l) => l.split(",")[col("athlete_id")]!))];
          expect(devices).toEqual(["ath-A", "ath-B"]);
        } else {
          const doc = JSON.parse(body) as { synthetic: boolean; notice: string; devices: { deviceId: string }[]; samples: { deviceId: string; seq: number; synthetic: boolean }[] };
          expect(doc.synthetic).toBe(true);
          expect(doc.notice).toMatch(/SYNTHETIC DATA/);
          rows = doc.samples.map((x) => ({ device: x.deviceId, seq: x.seq, synthetic: x.synthetic }));
          devices = doc.devices.map((d) => d.deviceId);
          expect(devices).toEqual(["A", "B"]);
        }
        expect(rows.map((r) => `${r.device}${r.seq}`)).toEqual(["A0", "A5", "A10", "A15", "B0", "B5", "B10", "B15"]);
        expect(rows.every((r) => r.synthetic)).toBe(true);
        // Audit #94: started, then sent completely, under one exportId; no content in either event.
        const events = await exportAudit(f.id);
        expect(events.map((e) => [e.action, e.outcome])).toEqual([["session.export", "ok"], ["session.export_end", "ok"]]);
        expect(events[0]!.detail).toMatchObject({ format, synthetic: true });
        expect(events[1]!.detail).toEqual({ exportId: events[0]!.detail.exportId });
        expect(String(events[0]!.detail.exportId)).toMatch(/^exp_/);
        // The writes did happen: a new export has them.
        between = null;
        const again = await (await exportOf(f.id, "json")).json() as { samples: unknown[]; devices: unknown[] };
        expect([again.samples.length, again.devices.length]).toEqual([12, 3]);
      } finally {
        between = null;
      }
    });
  }

  it("an aborted download releases its connection and ends its transaction", async () => {
    const f = await fixture();
    // Far more pages than a stream buffers: without the abort ending it, the read would stall holding its snapshot.
    await f.ingest("A", Array.from({ length: 300 }, (_, i) => 100 + i));
    let reached!: () => void;
    const atPage = new Promise<void>((r) => { reached = r; });
    let resume!: () => void;
    const held = new Promise<void>((r) => { resume = r; });
    let pagesRead = 0;
    between = async () => {
      pagesRead++;
      reached();
      await held;
    };
    try {
      const ac = new AbortController();
      const res = await exportOf(f.id, "csv", ac.signal);
      const reader = res.body!.getReader();
      await reader.read();
      await atPage;
      const open = await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'");
      expect(open.rows[0].n).toBe(1); // the export's snapshot, waiting
      ac.abort();
      await reader.cancel().catch(() => {});
      await new Promise((r) => setTimeout(r, 100));
      resume();
      for (let i = 0; i < 50; i++) {
        const n = (await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'")).rows[0].n as number;
        if (n === 0 && pool.totalCount === pool.idleCount) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const left = await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'");
      expect(left.rows[0].n).toBe(0);
      expect(pool.totalCount - pool.idleCount).toBe(0);
      expect(pagesRead).toBeLessThan(20); // of about 104
      // Audit #94: the interrupted download is not recorded as a completed export.
      const events = await exportAudit(f.id);
      expect(events.map((e) => [e.action, e.outcome, e.detail.reason ?? null])).toEqual([["session.export", "ok", null], ["session.export_end", "failed", "interrupted"]]);
      expect(events[1]!.detail.exportId).toBe(events[0]!.detail.exportId);
    } finally {
      between = null;
    }
  });

  it("a read that fails part-way is recorded as a failed export, not a completed one (audit #94)", async () => {
    const f = await fixture();
    between = async (i) => {
      if (i === 1) throw new Error("injected read failure");
    };
    try {
      const res = await exportOf(f.id, "csv");
      expect(res.status).toBe(200); // headers were sent before the failure
      await res.text().catch(() => "");
      const events = await exportAudit(f.id);
      expect(events.map((e) => [e.action, e.outcome, e.detail.reason ?? null])).toEqual([["session.export", "ok", null], ["session.export_end", "failed", "error"]]);
      for (let i = 0; i < 50 && pool.totalCount !== pool.idleCount; i++) await new Promise((r) => setTimeout(r, 50));
      expect(pool.totalCount - pool.idleCount).toBe(0);
    } finally {
      between = null;
    }
  });

  it("an unknown session answers 404 and holds no connection", async () => {
    const res = await exportOf("ses_missing", "csv");
    expect(res.status).toBe(404);
    expect(pool.totalCount - pool.idleCount).toBe(0);
  });
});
