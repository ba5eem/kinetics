"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import type { CreateLabRun, LabCatalog, LabFailureKind, LabPreview, LabTeam } from "@kinetics/telemetry";
import { previewRun, startRun } from "@/app/lab/actions";
import { fmtSimTime, newSeed, runRequest, type FailureRow, type RunForm } from "@/lib/lab";
import { choicePrompt, chosenText, groupPlays } from "@/lib/play-choices";
import { PlayChoiceControls, useChosenPlay, usePlayChoices } from "../playbook/play-choices";
import { Card, ErrorText, Field, fieldStyle, inputCls, primaryCls, secondaryCls } from "./ui";

/** The preview takes the run's settings without its name and speed (they do not change who runs). */
function withoutRun(r: CreateLabRun): Omit<CreateLabRun, "name" | "rate"> {
  const { name, rate, ...rest } = r;
  void name;
  void rate;
  return { ...rest, failures: [] };
}

const initial = (c: LabCatalog): RunForm => ({
  name: "Lab run",
  teamId: "",
  scenario: c.scenarios[0]?.name ?? "warmup",
  playId: "",
  minutes: String(c.scenarios[0]?.defaultMinutes ?? 5),
  athletes: "",
  seed: String(newSeed()),
  rate: "4",
  profile: "watch-gnss-hr",
  samplingHz: "1",
  packetLossPct: "",
  latencyMs: "",
  failuresPerHour: "",
  missingPct: "",
  noiseM: "",
  failures: [],
});

export function NewRunForm({ catalog, teams }: { catalog: LabCatalog; teams: LabTeam[] }) {
  const router = useRouter();
  const [f, setF] = useState<RunForm>(() => initial(catalog));
  const [preview, setPreview] = useState<LabPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof RunForm>(k: K, v: RunForm[K]) => setF((x) => ({ ...x, [k]: v }));
  const scenario = catalog.scenarios.find((s) => s.name === f.scenario);
  // P06-M04: the plays of the playbook, for the "play" scenario (loaded when it is chosen). Audit #81: the whole
  // playbook as light summaries, a page at a time and searchable; the chosen play is checked on its own.
  const wantPlays = f.scenario === "play";
  const choices = usePlayChoices(wantPlays);
  const groups = useMemo(() => groupPlays(choices.list.rows ?? []), [choices.list.rows]);
  const chosen = useChosenPlay(wantPlays ? f.playId : "");
  const chosenProblem = chosenText(chosen.state, chosen.error);
  const profile = catalog.profiles.find((p) => p.name === f.profile);

  // Who would run, how long and how fast: asked of the API (the same code that will run it).
  const local = useMemo(() => runRequest({ ...f, failures: [] }), [f]);
  const localError = "error" in local ? local.error : null;
  const previewReq = "req" in local ? JSON.stringify(withoutRun(local.req)) : null;
  useEffect(() => {
    if (previewReq === null) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      const p = await previewRun(JSON.parse(previewReq));
      if (cancelled) return;
      setPreview(p.ok ? p.data : null);
      setPreviewError(p.ok ? null : p.error);
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [previewReq]);

  const maxRate = preview?.maxRate ?? Math.max(...catalog.rates);
  // A speed the setup does not allow falls back to the fastest one it does.
  const allowed = catalog.rates.filter((r) => r <= maxRate);
  const rate = Number(f.rate) <= maxRate ? f.rate : String(allowed.length ? allowed[allowed.length - 1] : catalog.rates[0]);

  const deviceOptions = useMemo(
    () => (preview?.devices ?? []).map((d) => ({ value: String(d.index), label: `#${d.marker} ${d.athleteLabel.replace(/ \(#\d+\)$/, "")}` })),
    [preview],
  );

  const submit = () => {
    setError(null);
    const r = runRequest({ ...f, rate });
    if ("error" in r) return setError(r.error);
    start(async () => {
      const res = await startRun(r.req);
      if (!res.ok) return setError(res.error);
      router.push(`/lab/runs/${res.data.id}`);
    });
  };

  const setFailure = (i: number, patch: Partial<FailureRow>) =>
    set("failures", f.failures.map((x, k) => (k === i ? { ...x, ...patch } : x)));

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      aria-label="New simulation"
    >
      <Card title="Team and scenario" step="1">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Simulation name" htmlFor="lab-name">
            <input id="lab-name" className={inputCls} style={fieldStyle} maxLength={100} value={f.name} onChange={(e) => set("name", e.target.value)} />
          </Field>
          <Field label="Virtual team" htmlFor="lab-team" hint={f.teamId ? "Slots are filled by position; missing positions get generated athletes." : "Without a team, synthetic athletes are generated from the seed."}>
            <select id="lab-team" className={inputCls} style={fieldStyle} value={f.teamId} onChange={(e) => set("teamId", e.target.value)} data-tip="Virtual team: choose a saved synthetic team, or no team to generate athletes from the seed">
              <option value="">No team (generated squad)</option>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>{t.name} ({t.members.length})</option>
              ))}
            </select>
          </Field>
          <Field label="Scenario" htmlFor="lab-scenario" hint={scenario?.description} className="sm:col-span-2">
            <select
              id="lab-scenario"
              className={inputCls}
              style={fieldStyle}
              value={f.scenario}
              data-tip="Scenario: choose the drill or game the synthetic athletes act out; sets the default length"
              onChange={(e) => {
                const s = catalog.scenarios.find((x) => x.name === e.target.value);
                setF((x) => ({ ...x, scenario: e.target.value, minutes: String(s?.defaultMinutes ?? x.minutes), athletes: s?.fixedSquad ? "" : x.athletes }));
              }}
            >
              {catalog.scenarios.map((s) => (
                <option key={s.name} value={s.name}>{s.title}{s.fixedSquad ? ` (fixed squad of ${s.defaultAthletes})` : ""}</option>
              ))}
            </select>
          </Field>
          {wantPlays && (
            <Field label="Play" htmlFor="lab-play" hint="Each drawn player becomes a synthetic athlete who runs the drawing, rep after rep, with small differences on purpose." className="sm:col-span-2">
              <select id="lab-play" className={inputCls} style={fieldStyle} value={f.playId} onChange={(e) => set("playId", e.target.value)} data-testid="lab-play" data-tip="Play: the drawn play from the playbook that the synthetic athletes run">
                <option value="">{choicePrompt(choices.list)}</option>
                {f.playId && !(choices.list.rows ?? []).some((p) => p.id === f.playId) && (
                  <option value={f.playId}>{chosen.play ? `${chosen.play.document.name} (${chosen.play.document.players.length} players)` : "The chosen play"}</option>
                )}
                {groups.map((c) => (
                  <optgroup key={c.collectionId} label={c.collectionName}>
                    {c.plays.map((p) => (
                      <option key={p.id} value={p.id}>{p.name} ({p.players} players)</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </Field>
          )}
          {wantPlays && (
            <div className="sm:col-span-2 flex flex-col gap-2 min-w-0">
              <PlayChoiceControls choices={choices} idPrefix="lab-play" inputClass={inputCls} inputStyle={fieldStyle} buttonClass={secondaryCls} buttonStyle={{ borderColor: "var(--border)" }} />
              {chosenProblem && (
                <ErrorText>
                  <span data-testid="lab-play-problem">{chosenProblem}</span>
                </ErrorText>
              )}
            </div>
          )}
          <Field label="Length (minutes)" htmlFor="lab-minutes" hint="The scenario ends at the first natural break after this.">
            <input id="lab-minutes" type="number" min={1} max={60} step={1} className={inputCls + " num"} style={fieldStyle} value={f.minutes} onChange={(e) => set("minutes", e.target.value)} />
          </Field>
          {!f.teamId && !scenario?.fixedSquad && (
            <Field label="Athletes" htmlFor="lab-athletes" hint={`Blank = ${scenario?.defaultAthletes ?? ""}.`}>
              <input id="lab-athletes" type="number" min={1} max={60} step={1} className={inputCls + " num"} style={fieldStyle} value={f.athletes} onChange={(e) => set("athletes", e.target.value)} />
            </Field>
          )}
          <Field label="Seed" htmlFor="lab-seed" hint="The same seed and settings give the same telemetry.">
            <div className="flex gap-2">
              <input id="lab-seed" type="number" min={0} step={1} className={inputCls + " num"} style={fieldStyle} value={f.seed} onChange={(e) => set("seed", e.target.value)} />
              <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)" }} onClick={() => set("seed", String(newSeed()))} data-tip="New seed: replace the seed with a random one, so the simulation produces different telemetry">New seed</button>
            </div>
          </Field>
        </div>
      </Card>

      <Card title="Devices" step="2">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Device profile" htmlFor="lab-profile" hint={profile ? `${profile.description} Capabilities: ${Object.entries(profile.capabilities).filter(([, v]) => v).map(([k]) => k).join(", ")}.` : undefined} className="sm:col-span-2">
            <select id="lab-profile" className={inputCls} style={fieldStyle} value={f.profile} onChange={(e) => set("profile", e.target.value)} data-tip="Device profile: choose which kind of simulated device each athlete wears, with its sensors and default impairments">
              {catalog.profiles.map((p) => (
                <option key={p.name} value={p.name}>{p.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Sampling rate" htmlFor="lab-hz">
            <select id="lab-hz" className={inputCls + " num"} style={fieldStyle} value={f.samplingHz} onChange={(e) => set("samplingHz", e.target.value)} data-tip="Sampling rate: choose how many samples per second each simulated device measures">
              {catalog.samplingHz.map((hz) => (
                <option key={hz} value={hz}>{hz} Hz</option>
              ))}
            </select>
          </Field>
          <Field label="Simulation speed" htmlFor="lab-rate" hint={preview ? `This setup allows up to ${Math.floor(maxRate * 10) / 10}×.` : undefined}>
            <select id="lab-rate" className={inputCls + " num"} style={fieldStyle} value={rate} onChange={(e) => set("rate", e.target.value)} data-tip="Simulation speed: choose how many times faster than real time the simulated clock runs; faster speeds are disabled when the setup sends too much data">
              {catalog.rates.map((r) => (
                <option key={r} value={r} disabled={r > maxRate}>{r}×{r > maxRate ? " (too fast for this setup)" : ""}</option>
              ))}
            </select>
          </Field>
        </div>
        <fieldset className="grid gap-3 sm:grid-cols-3">
          <legend className="text-sm font-semibold mb-1">Impairments <span className="font-normal" style={{ color: "var(--text-2)" }}>(blank = the profile&apos;s own)</span></legend>
          <Field label="Packet loss (%)" htmlFor="lab-loss">
            <input id="lab-loss" type="number" min={0} max={50} step="any" className={inputCls + " num"} style={fieldStyle} value={f.packetLossPct} onChange={(e) => set("packetLossPct", e.target.value)} />
          </Field>
          <Field label="Latency (ms)" htmlFor="lab-latency">
            <input id="lab-latency" type="number" min={0} max={5000} step={1} className={inputCls + " num"} style={fieldStyle} value={f.latencyMs} onChange={(e) => set("latencyMs", e.target.value)} />
          </Field>
          <Field label="Random outages per hour" htmlFor="lab-outages">
            <input id="lab-outages" type="number" min={0} max={60} step="any" className={inputCls + " num"} style={fieldStyle} value={f.failuresPerHour} onChange={(e) => set("failuresPerHour", e.target.value)} />
          </Field>
          <Field label="Missing measurements (%)" htmlFor="lab-missing">
            <input id="lab-missing" type="number" min={0} max={50} step="any" className={inputCls + " num"} style={fieldStyle} value={f.missingPct} onChange={(e) => set("missingPct", e.target.value)} />
          </Field>
          <Field label="Position noise (m, SD)" htmlFor="lab-noise">
            <input id="lab-noise" type="number" min={0} max={20} step="any" className={inputCls + " num"} style={fieldStyle} value={f.noiseM} onChange={(e) => set("noiseM", e.target.value)} />
          </Field>
        </fieldset>
      </Card>

      <Card title="Device failures" step="3">
        {f.failures.length === 0 && <p className="text-sm" style={{ color: "var(--text-2)" }}>None planned. You can also disconnect a device while the simulation runs.</p>}
        {f.failures.map((r, i) => {
          const timed = r.kind === "outage" || r.kind === "battery";
          return (
            <fieldset key={i} className="grid gap-2 sm:grid-cols-[2fr_2fr_1fr_1fr_auto] items-end rounded-xl border p-3" style={{ borderColor: "var(--border)" }} data-testid="failure-row">
              <legend className="sr-only">Failure {i + 1}</legend>
              <Field label="Device" htmlFor={`fail-dev-${i}`}>
                <select id={`fail-dev-${i}`} className={inputCls} style={fieldStyle} value={r.device} onChange={(e) => setFailure(i, { device: e.target.value })} data-tip="Device: choose which simulated device this failure happens to">
                  <option value="">Choose…</option>
                  {deviceOptions.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </Field>
              <Field label="Failure" htmlFor={`fail-kind-${i}`}>
                <select id={`fail-kind-${i}`} className={inputCls} style={fieldStyle} value={r.kind} onChange={(e) => setFailure(i, { kind: e.target.value as LabFailureKind })} data-tip="Failure: choose what goes wrong with the device">
                  {catalog.failureKinds.map((k) => (
                    <option key={k.kind} value={k.kind}>{k.description}</option>
                  ))}
                </select>
              </Field>
              <Field label="At (s)" htmlFor={`fail-at-${i}`}>
                <input id={`fail-at-${i}`} type="number" min={0} step="any" disabled={!timed} className={inputCls + " num"} style={fieldStyle} value={timed ? r.atS : ""} onChange={(e) => setFailure(i, { atS: e.target.value })} />
              </Field>
              <Field label="For (s)" htmlFor={`fail-for-${i}`} hint={r.kind === "outage" ? "Blank = for good" : undefined}>
                <input id={`fail-for-${i}`} type="number" min={1} step="any" disabled={r.kind !== "outage"} className={inputCls + " num"} style={fieldStyle} value={r.kind === "outage" ? r.durationS : ""} onChange={(e) => setFailure(i, { durationS: e.target.value })} />
              </Field>
              <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)" }} onClick={() => set("failures", f.failures.filter((_, k) => k !== i))} aria-label={`Remove failure ${i + 1}`} data-tip={`Remove: delete planned failure ${i + 1} from this simulation`}>
                Remove
              </button>
            </fieldset>
          );
        })}
        <div>
          <button
            type="button"
            className={secondaryCls}
            style={{ borderColor: "var(--border)" }}
            disabled={f.failures.length >= 50}
            data-tip={f.failures.length >= 50 ? "Add a failure: not available, at most 50 failures can be planned" : "Add a failure: plan a device failure at a set simulated time"}
            onClick={() => set("failures", [...f.failures, { device: "", kind: "outage", atS: "30", durationS: "20" }])}
          >
            Add a failure
          </button>
        </div>
      </Card>

      <Card title="Start" step="4">
        {preview && !localError && (
          <p className="text-sm" data-testid="lab-preview">
            <b className="num">{preview.devices.length}</b> synthetic athletes, about <b className="num">{fmtSimTime(preview.durationS)}</b> of simulated time
            {Number(rate) > 0 && <> — <span className="num">{fmtSimTime(preview.durationS / Number(rate))}</span> at {rate}×</>}.
          </p>
        )}
        {(localError ?? previewError) && <ErrorText>{localError ?? previewError}</ErrorText>}
        {error && <ErrorText>{error}</ErrorText>}
        <div>
          <button type="submit" disabled={pending} className={primaryCls} style={{ background: "var(--accent)", color: "var(--on-accent)" }} data-tip="Start simulation: create a new synthetic session, start the phantom devices with these settings and open the run">
            {pending ? "Starting…" : "Start simulation"}
          </button>
        </div>
        <p className="text-xs" style={{ color: "var(--text-2)" }}>
          Starts a new synthetic session. The phantom devices send their telemetry through the same ingestion API as any device.
        </p>
      </Card>
    </form>
  );
}
