"use client";

import { CoachOnly } from "@/components/account/CoachOnly";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import type { LabCatalog, LabRun } from "@kinetics/telemetry";
import { controlRun, disconnectDevice, reproduceRun } from "@/app/lab/actions";
import { API_URL, getJson } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import { STATUS_TEXT, fmtSimTime, isActive } from "@/lib/lab";
import { SyntheticChip } from "../SyntheticChip";
import { Card, ErrorText, Field, Notice, fieldStyle, inputCls, primaryCls, secondaryCls } from "./ui";

const DISCONNECT: { label: string; s: number | null }[] = [
  { label: "for 10 s", s: 10 },
  { label: "for 30 s", s: 30 },
  { label: "for 2 min", s: 120 },
  { label: "for good", s: null },
];

export function RunView({ id }: { id: string }) {
  const router = useRouter();
  const [run, setRun] = useState<LabRun | null>(null);
  const [catalog, setCatalog] = useState<LabCatalog | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [dev, setDev] = useState("0");
  const [dur, setDur] = useState("0");

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      setRun(await getJson<LabRun>(`/v1/lab/runs/${encodeURIComponent(id)}`, signal));
      setLoadError(null);
    } catch (e) {
      if (!signal?.aborted) setLoadError(`Cannot load the simulation from ${API_URL} (${(e as Error).message}).`);
    }
  }, [id]);

  useEffect(() => {
    const ac = new AbortController();
    getJson<LabRun>(`/v1/lab/runs/${encodeURIComponent(id)}`, ac.signal)
      .then(setRun)
      .catch((e: Error) => {
        if (!ac.signal.aborted) setLoadError(`Cannot load the simulation from ${API_URL} (${e.message}).`);
      });
    getJson<LabCatalog>("/v1/lab/catalog", ac.signal).then(setCatalog).catch(() => {});
    return () => ac.abort();
  }, [id]);

  const active = run ? isActive(run) : false;
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void load(), 1000);
    return () => clearInterval(t);
  }, [active, load]);

  const act = (fn: () => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>, done?: (d: unknown) => void) => {
    setError(null);
    setNote(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) return setError(r.error);
      done?.(r.data);
      await load();
    });
  };

  if (loadError && !run) return <main className="p-6"><ErrorText>{loadError}</ErrorText></main>;
  if (!run) return <main className="p-6"><p>Loading simulation…</p></main>;

  const progress = run.simElapsedS === null ? null : Math.min(1, run.simElapsedS / Math.max(1, run.durationS));
  const scenario = catalog?.scenarios.find((s) => s.name === run.spec.scenario);
  const d = run.spec.device;
  const deviceName = (i: number) => {
    const x = run.devices[i];
    return x ? `#${x.marker} ${x.athleteLabel.replace(/ \(#\d+\)$/, "")}` : `device ${i + 1}`;
  };

  return (
    <main className="flex-1 w-full max-w-4xl mx-auto p-6 flex flex-col gap-5">
      <header className="flex flex-wrap items-center gap-3">
        <Link href="/lab" className="font-bold text-lg no-underline" style={{ color: "var(--text)" }} data-tip="Simulation Lab: go back to the lab's simulations and teams">Simulation Lab</Link>
        <h1 className="text-2xl font-bold tracking-tight">{run.name}</h1>
        <SyntheticChip />
        <span className="text-sm font-semibold" data-testid="run-status" aria-live="polite">{STATUS_TEXT[run.status]}</span>
      </header>
      <Notice />

      <Card title="Simulated clock" id="run-clock">
        <p className="num text-3xl font-semibold" data-testid="run-clock">
          {fmtSimTime(run.simElapsedS)} <span className="text-lg" style={{ color: "var(--text-2)" }}>/ {fmtSimTime(run.durationS)}</span>
        </p>
        {progress !== null && (
          <div role="progressbar" aria-label="Simulated time" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} className="h-2 rounded-full" style={{ background: "var(--subtle)" }}>
            <div className="h-2 rounded-full" style={{ width: `${progress * 100}%`, background: "var(--text-2)" }} />
          </div>
        )}
        <p className="text-sm" style={{ color: "var(--text-2)" }}>
          Speed <b className="num" data-testid="run-rate">{run.rate}×</b>. Simulated time starts at{" "}
          <span className="num">{new Date(run.simStart).toISOString().replace("T", " ").slice(0, 19)} UTC</span>: lab runs are
          dated in the past so that no device clock is ever ahead of the server, at any speed.
        </p>

        <CoachOnly>
          {active && (
            <div className="flex flex-wrap items-center gap-2">
              {run.status === "running" ? (
                <button type="button" className={primaryCls} style={{ background: "var(--accent)", color: "var(--on-accent)" }} disabled={pending} onClick={() => act(() => controlRun(run.id, { action: "pause" }))} data-tip="Pause: freeze the simulated clock; the phantom devices stop sending until you resume">
                  Pause
                </button>
              ) : (
                <button type="button" className={primaryCls} style={{ background: "var(--accent)", color: "var(--on-accent)" }} disabled={pending} onClick={() => act(() => controlRun(run.id, { action: "resume" }))} data-tip="Resume: start the simulated clock again from where it was paused">
                  Resume
                </button>
              )}
              <div role="group" aria-label="Simulation speed" className="flex flex-wrap gap-1">
                {(catalog?.rates ?? [0.5, 1, 2, 4, 10]).map((r) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={run.rate === r}
                    disabled={pending || r > run.maxRate}
                    className={secondaryCls + " num"}
                    style={{ borderColor: run.rate === r ? "var(--text)" : "var(--border)", borderWidth: run.rate === r ? 2 : 1 }}
                    onClick={() => act(() => controlRun(run.id, { action: "speed", rate: r }))}
                    data-tip={r > run.maxRate ? `${r}×: not available, this run allows at most ${run.maxRate}× for its number of devices and sampling` : `${r}×: run the simulated clock at ${r} times real time`}
                  >
                    {r}×
                  </button>
                ))}
              </div>
              <span className="flex-1" />
              <button type="button" className={secondaryCls} style={{ borderColor: "var(--down)", color: "var(--down)" }} disabled={pending} onClick={() => act(() => controlRun(run.id, { action: "stop" }))} data-tip="Stop simulation: end this run now, without asking; the rest of the scenario is never simulated, and the telemetry recorded so far is kept">
                Stop simulation
              </button>
            </div>
          )}
        </CoachOnly>
        {!active && (
          <div className="flex flex-wrap items-center gap-2">
            <CoachOnly>
              <button
                type="button"
                className={primaryCls}
                style={{ background: "var(--accent)", color: "var(--on-accent)" }}
                disabled={pending}
                onClick={() => act(() => reproduceRun(run.id), (d) => router.push(`/lab/runs/${(d as LabRun).id}`))}
                data-tip="Reproduce this run: start a new simulation with the same seed, settings, team copy and failures, and open it"
              >
                Reproduce this run
              </button>
            </CoachOnly>
            <span className="text-xs" style={{ color: "var(--text-2)" }}>
              Same seed, settings, team copy, simulated start and injected failures: the stored telemetry is identical.
            </span>
          </div>
        )}
        {error && <ErrorText>{error}</ErrorText>}
        {note && <p className="text-sm" role="status">{note}</p>}
      </Card>

      <Card title="Watch and export" id="run-links">
        <div className="flex flex-wrap gap-2">
          <Link href={`/sessions/${run.sessionId}`} className={secondaryCls} style={{ borderColor: "var(--border)", color: "var(--text)" }} data-tip="Watch live: open this run's synthetic session on the live field">Watch live</Link>
          <Link href={`/sessions/${run.sessionId}/replay`} className={secondaryCls} style={{ borderColor: "var(--border)", color: "var(--text)" }} data-tip="Replay: play this run's session back from its stored data, with a timeline">Replay</Link>
          {run.spec.play && (
            <Link href={`/sessions/${run.sessionId}/plays?play=${encodeURIComponent(run.spec.play.id)}`} className={secondaryCls} style={{ borderColor: "var(--border)", color: "var(--text)" }} data-testid="run-plays" data-tip="Plays run: find this run's reps of the drawn play and compare each with the drawing">Plays run</Link>
          )}
          <a href={`/v1/sessions/${run.sessionId}/export?format=csv`} className={secondaryCls} style={{ borderColor: "var(--border)", color: "var(--text)" }} data-testid="export-csv" data-tip="Export CSV: download this run's stored telemetry as a CSV file, every row marked synthetic">Export CSV</a>
          <a href={`/v1/sessions/${run.sessionId}/export?format=json`} className={secondaryCls} style={{ borderColor: "var(--border)", color: "var(--text)" }} data-testid="export-json" data-tip="Export JSON: download this run's stored telemetry and full lab configuration as a JSON file">Export JSON</a>
        </div>
        <p className="text-xs" style={{ color: "var(--text-2)" }}>
          Exports mark every row synthetic and carry the full lab configuration (JSON). Session <span className="num">{run.sessionId}</span>.
        </p>
      </Card>

      <Card title={`Devices (${run.devices.length})`} id="run-devices">
        {active && (
          <CoachOnly>
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const i = Number(dev);
                const s = DISCONNECT[Number(dur)]!.s;
                act(() => disconnectDevice(run.id, i, s), (x) => setNote(`${deviceName(i)} disconnected at ${fmtSimTime((x as { atS: number }).atS)} simulated, ${DISCONNECT[Number(dur)]!.label}.`));
              }}
            >
              <Field label="Disconnect a device now" htmlFor="dc-device" className="min-w-[220px] flex-1">
                <select id="dc-device" className={inputCls} style={fieldStyle} value={dev} onChange={(e) => setDev(e.target.value)} data-tip="Device: choose which simulated device to disconnect">
                  {run.devices.map((x) => (
                    <option key={x.index} value={x.index}>{deviceName(x.index)}</option>
                  ))}
                </select>
              </Field>
              <Field label="Duration" htmlFor="dc-duration">
                <select id="dc-duration" className={inputCls} style={fieldStyle} value={dur} onChange={(e) => setDur(e.target.value)} data-tip="Duration: choose how long the device stays disconnected">
                  {DISCONNECT.map((x, i) => (
                    <option key={x.label} value={i}>{x.label}</option>
                  ))}
                </select>
              </Field>
              <button type="submit" className={secondaryCls} style={{ borderColor: "var(--border)" }} disabled={pending} data-tip="Disconnect: stop the chosen device sending from its next sample, for the chosen duration (recorded, so a reproduction does the same)">Disconnect</button>
            </form>
          </CoachOnly>
        )}
        <div className="relative overflow-x-auto" tabIndex={0}>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left" style={{ color: "var(--text-2)" }}>
                <th className="py-1 pr-3">#</th>
                <th className="py-1 pr-3">Synthetic athlete</th>
                <th className="py-1">Role and failures</th>
              </tr>
            </thead>
            <tbody>
              {run.devices.map((x) => (
                <tr key={x.index} className="border-t" style={{ borderColor: "var(--border)" }} data-testid="run-device">
                  <td className="py-1 pr-3 num font-semibold">{x.marker}</td>
                  <td className="py-1 pr-3">{x.athleteLabel.replace(/ \(#\d+\)$/, "")}</td>
                  <td className="py-1">{x.role}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {run.injections.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold">Disconnects injected while running (replayed by a reproduction)</h3>
            <ul className="text-sm list-disc pl-5" data-testid="run-injections">
              {run.injections.map((i, k) => (
                <li key={k}>{deviceName(i.device)}: at <span className="num">{fmtSimTime(i.atS)}</span>, {i.durationS === null ? "for good" : `for ${i.durationS} s`}</li>
              ))}
            </ul>
          </div>
        )}
      </Card>

      <Card title="Configuration" id="run-config">
        <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
          <dt style={{ color: "var(--text-2)" }}>Scenario</dt><dd>{scenario?.title ?? run.spec.scenario} · {run.spec.minutes} min requested</dd>
          <dt style={{ color: "var(--text-2)" }}>Team</dt><dd>{run.team ? `${run.team.name} (a copy of its ${run.spec.team?.length ?? 0} athletes at the start)` : "None (generated squad)"}</dd>
          <dt style={{ color: "var(--text-2)" }}>Seed</dt><dd className="num" data-testid="run-seed">{run.spec.seed}</dd>
          <dt style={{ color: "var(--text-2)" }}>Devices</dt>
          <dd>
            {d.profile} at <span className="num">{d.samplingHz} Hz</span>
            {d.packetLoss !== null && <> · loss {d.packetLoss * 100}%</>}
            {d.latencyMs !== null && <> · latency {d.latencyMs} ms</>}
            {d.failuresPerHour !== null && <> · {d.failuresPerHour} random outages/h</>}
            {d.missing !== null && <> · {d.missing * 100}% missing</>}
            {d.noiseM !== null && <> · noise {d.noiseM} m</>}
          </dd>
          <dt style={{ color: "var(--text-2)" }}>Planned failures</dt><dd>{run.spec.failures.length === 0 ? "None" : `${run.spec.failures.length} (see Devices)`}</dd>
          <dt style={{ color: "var(--text-2)" }}>Started</dt><dd>{fmtTime(run.createdAt)}{run.endedAt && <> · ended {fmtTime(run.endedAt)}</>}</dd>
          {run.reproducedFrom && (
            <>
              <dt style={{ color: "var(--text-2)" }}>Reproduces</dt>
              <dd><Link href={`/lab/runs/${run.reproducedFrom}`} className="underline" data-tip={`${run.reproducedFrom}: open the original run this one reproduces`}>{run.reproducedFrom}</Link></dd>
            </>
          )}
        </dl>
      </Card>

      {run.result && (
        <Card title="Result" id="run-result">
          <p className="text-sm num" data-testid="run-result">
            {run.result.samplesTaken} samples taken · {run.result.samplesAccepted} accepted · {run.result.duplicates} duplicates ·{" "}
            {run.result.rejectedBatches} rejected batches · {run.result.lostTransmissions} lost transmissions ·{" "}
            {run.result.droppedByLoss} samples dropped · {run.result.outages} outages · {run.result.flatBatteries} flat batteries ·{" "}
            {run.result.pending} unsent
          </p>
          {run.error && <ErrorText>{run.error}</ErrorText>}
        </Card>
      )}
      {!run.result && run.error && <ErrorText>{run.error}</ErrorText>}
    </main>
  );
}
