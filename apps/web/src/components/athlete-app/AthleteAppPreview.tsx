"use client";

import Link from "next/link";
import { useCallback, useEffect, useReducer, useState, type ComponentType, type ReactNode } from "react";
import { CODE_CASES, REQUEST_TIMEOUT_S, clock, flowReducer, initialFlow, statusAnnouncement, type FlowAction } from "@/lib/athlete-flow";
import { Segmented, useTheme } from "../concepts/shared";
import { TeamHeader } from "../team/parts";
import { Glance, GlanceActivity } from "./Glance";
import { Guided, GuidedActivity } from "./Guided";
import { Pass, PassActivity } from "./Pass";
import { Refined, RefinedActivity } from "./Refined";
import { APP_CONCEPTS, type AppConceptId } from "./catalog";
import { EndedActivity, LockScreen, Phone, type ScreenProps } from "./parts";

/* P08-M02: one concept of the athlete app in a simulated iPhone, with preview controls that play the coach and the world. */

const SCREENS: Record<AppConceptId, { Screen: ComponentType<ScreenProps>; Activity: ComponentType<ScreenProps> }> = {
  refined: { Screen: Refined, Activity: RefinedActivity },
  guided: { Screen: Guided, Activity: GuidedActivity },
  pass: { Screen: Pass, Activity: PassActivity },
  glance: { Screen: Glance, Activity: GlanceActivity },
};

const ctl = "min-h-11 px-3 rounded-full text-sm font-semibold";
function Ctl(p: { onClick: () => void; tip: string; children: ReactNode; off?: string | null; testid?: string }) {
  const off = !!p.off;
  return (
    <button
      type="button"
      className={ctl}
      style={off ? { color: "var(--text-2)", border: "var(--border-w) dashed var(--border)", cursor: "not-allowed" } : { color: "var(--text)", border: "var(--border-w) solid var(--border)", background: "var(--surface)" }}
      aria-disabled={off || undefined}
      data-tip={off ? `Not available now: ${p.off}` : p.tip}
      onClick={() => !off && p.onClick()}
      data-testid={p.testid}
    >
      {p.children}
    </button>
  );
}

export function AthleteAppPreview({ concept }: { concept: AppConceptId }) {
  const [theme, setTheme] = useTheme();
  const [st, rawDispatch] = useReducer(flowReducer, undefined, () => initialFlow());
  const [run, setRun] = useState(0);
  const [lock, setLock] = useState(false);
  const dispatch = useCallback((a: FlowAction) => {
    if (a.t === "restart" || a.t === "setCode") {
      setRun((r) => r + 1);
      setLock(false);
    }
    rawDispatch(a);
  }, []);
  const s = st.step.s;
  const live = s === "recording" || s === "stopped";
  // #199: the preview clock also advances while waiting so the 10-minute approval timeout is reachable.
  const timed = live || s === "waiting";

  useEffect(() => {
    if (!timed) return;
    const t = setInterval(() => rawDispatch({ t: "tick", seconds: 1 }), 1000);
    return () => clearInterval(t);
  }, [timed]);
  // The phone is locked while recording or uploading. #189: locking is the person's, independent of the recording:
  // a stop, removal, expiry or the end of the upload while locked leaves the phone locked (the Lock Screen then says
  // only that tracking is off); the receipt shows after Unlock.
  const locked = lock && (live || s === "done");

  const me = APP_CONCEPTS.find((c) => c.id === concept)!;
  const { Screen, Activity } = SCREENS[concept];
  const notWaiting =
    s !== "waiting" ? "only while the phone waits for approval (session code)" : st.coachDecision ? "the coach has answered; the phone hears it when it reconnects" : null;
  const notWaitingAny = s === "waiting" ? null : "only while the phone waits for approval (session code)";
  const notRecording = s === "recording" ? null : "only while recording";
  const notPass = s === "joined" || s === "recording" || s === "stopped" ? null : "only while the phone holds a pass (joined, recording or uploading)";

  return (
    <div className="concept min-h-full flex-1" data-theme={theme} data-testid="athlete-app-preview" data-concept={concept}>
      {/* #200: dedicated polite live region for meaningful status transitions only (no per-second timer or queue counts). */}
      <p className="sr-only" aria-live="polite" aria-atomic="true" data-testid="aa-live-status">
        {statusAnnouncement(st)}
      </p>
      <TeamHeader title="Athlete app" sub="design concepts · preview" synthetic theme={theme} setTheme={setTheme} />
      <nav aria-label="Concepts" className="px-4 pb-3 flex flex-wrap gap-2">
        {APP_CONCEPTS.map((c) => (
          <Link
            key={c.id}
            href={`/athlete-app/${c.id}?theme=${theme}`}
            aria-current={c.id === concept ? "page" : undefined}
            className="min-h-11 px-4 inline-flex items-center rounded-full text-sm font-semibold no-underline"
            style={c.id === concept ? { background: "var(--accent)", color: "var(--on-accent)" } : { color: "var(--text)", border: "var(--border-w) solid var(--border)" }}
            data-tip={`Concept ${c.letter} · ${c.name}: ${c.idea}`}
          >
            {c.letter} · {c.name}
          </Link>
        ))}
      </nav>
      <div className="px-4 pb-8 flex flex-wrap gap-6 items-start">
        <Phone recording={s === "recording"} lock={locked} stepKey={`${locked ? "lock:" : ""}${s}${st.step.s === "permissions" ? `:${st.step.stage}` : ""}`} label={`Concept ${me.letter}, ${me.name}: simulated iPhone screen`} key={`${concept}-${run}`}>
          {locked ? (
            <LockScreen onUnlock={() => setLock(false)}>
              {s === "done" ? <EndedActivity /> : <Activity st={st} dispatch={dispatch} />}
            </LockScreen>
          ) : (
            // Keyed by the join attempt (#188): a new attempt starts with no name chosen, no agreement and the first disclosure card.
            <Screen key={st.attempt} st={st} dispatch={dispatch} />
          )}
        </Phone>

        <aside aria-label="Preview controls" className="flex-1 min-w-72 max-w-xl flex flex-col gap-4" data-testid="aa-controls">
          <section className="card p-4 flex flex-col gap-2">
            <h2 className="font-semibold">
              Concept {me.letter} · {me.name}
            </h2>
            <p className="text-sm">{me.idea}</p>
            <p className="text-sm muted">
              A design preview of the iPhone app, in the browser. It uses no camera, location or network and sends nothing. The school, session and names are
              synthetic. The iOS prompt and Lock Screen are drawn to show the flow; on an iPhone they belong to the system.
            </p>
          </section>

          <section className="card p-4 flex flex-col gap-3" aria-labelledby="aa-scenario">
            <h2 id="aa-scenario" className="font-semibold">Scenario</h2>
            <div className="flex flex-col gap-1">
              <span className="text-xs label muted">The coach&apos;s code (restarts the preview)</span>
              <Segmented label="The coach's code" options={CODE_CASES} value={st.code} onChange={(code) => dispatch({ t: "setCode", code })} />
            </div>
            <div className="flex flex-wrap gap-4">
              <div className="flex flex-col gap-1">
                <span className="text-xs label muted">Network</span>
                <Segmented
                  label="Network"
                  options={[
                    { id: "on", label: "Online", tip: "The school's server can be reached" },
                    { id: "off", label: "Offline", tip: "No connection: readings wait on the phone" },
                  ]}
                  value={st.online ? "on" : "off"}
                  onChange={(v) => dispatch({ t: "setOnline", on: v === "on" })}
                />
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-xs label muted">GPS</span>
                <Segmented
                  label="GPS"
                  options={[
                    { id: "fix", label: "Position", tip: "The phone has a usable GPS position" },
                    { id: "search", label: "Searching", tip: "No usable position yet (or lost): nothing is recorded" },
                  ]}
                  value={st.gps ? "fix" : "search"}
                  onChange={(v) => dispatch({ t: "setGps", on: v === "fix" })}
                />
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-xs label muted">Heart-rate strap</span>
                <Segmented
                  label="Heart-rate strap"
                  options={[
                    { id: "none", label: "None", tip: "No strap: heart rate is not measured (shown as unavailable, never 0)" },
                    { id: "on", label: "Connected", tip: "A paired chest strap (pairing is designed in P08-M05)" },
                  ]}
                  value={st.strap ? "on" : "none"}
                  onChange={(v) => dispatch({ t: "setStrap", on: v === "on" })}
                />
              </div>
            </div>
          </section>

          <section className="card p-4 flex flex-col gap-3" aria-labelledby="aa-events">
            <h2 id="aa-events" className="font-semibold">Coach and world</h2>
            <div className="flex flex-wrap gap-2">
              <Ctl onClick={() => dispatch({ t: "coachApproves" })} off={notWaiting} tip="The coach sees the same number and approves this phone" testid="aa-coach-approve">Coach approves</Ctl>
              <Ctl onClick={() => dispatch({ t: "coachDeclines" })} off={notWaiting} tip="The coach declines this phone">Coach declines</Ctl>
              <Ctl onClick={() => dispatch({ t: "requestExpires" })} off={notWaitingAny} tip="Ten minutes pass without coach approval: the pending request expires" testid="aa-request-expires">Request times out</Ctl>
              <Ctl onClick={() => dispatch({ t: "stop", reason: "sessionEnded" })} off={notRecording} tip="The coach ends the session: recording stops; what is left uploads" testid="aa-coach-end">Coach ends session</Ctl>
              <Ctl onClick={() => dispatch({ t: "stop", reason: "credentialRefused" })} off={notRecording} tip="The coach removes this phone: the server refuses its readings" testid="aa-coach-remove">Coach removes phone</Ctl>
              <Ctl onClick={() => dispatch({ t: "stop", reason: "permissionWithdrawn" })} off={notRecording} tip="Location is turned off for Kinetics in Settings">Location turned off</Ctl>
              <Ctl onClick={() => dispatch({ t: "passExpires" })} off={notPass} tip="The phone's pass runs out (the time the coach set): recording and uploading end; what is still on the phone is deleted" testid="aa-pass-expires">Pass runs out</Ctl>
            </div>
            <div className="flex flex-wrap gap-2">
              <Ctl onClick={() => setLock(!locked)} off={live || locked ? null : "only while recording or uploading"} tip={locked ? "Unlock the phone" : "Lock the phone: shows the Lock Screen Live Activity"} testid="aa-lock-toggle">
                {locked ? "Unlock phone" : "Lock phone"}
              </Ctl>
              <Ctl onClick={() => rawDispatch({ t: "tick", seconds: 60 })} off={timed ? null : "only while waiting for approval, recording or uploading"} tip="Move the clock on by one minute" testid="aa-plus-minute">+1 minute</Ctl>
              <Ctl onClick={() => dispatch({ t: "restart" })} tip="Start the preview again from the first screen" testid="aa-restart">Restart</Ctl>
            </div>
            <p className="text-sm muted">
              Uploading what is left after the coach ends the session needs a server change: today the server refuses readings once a session has ended. It is
              proposed for P08-M04.
            </p>
          </section>

          <section className="card p-4 flex flex-col gap-1 text-sm" aria-label="Preview state">
            <p className="num">
              Screen: <b data-testid="aa-step">{s}</b> · recorded {st.recorded} · uploaded {st.sent} · on phone {st.queued}
              {s === "waiting" ? ` · waiting ${clock(st.waitElapsed)} / ${clock(REQUEST_TIMEOUT_S)}` : ""}
              {st.discarded ? ` · deleted ${st.discarded}` : ""}
              {st.lapsed ? ` · not sent before the pass ran out ${st.lapsed}` : ""}
              {st.coachDecision ? ` · coach ${st.coachDecision} (phone offline)` : ""}
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
