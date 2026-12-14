"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { DEMO, JOIN_REQUEST_TEXT, STOP_TEXT, clock, type FlowAction, type FlowState } from "@/lib/athlete-flow";

/* P08-M02: pieces shared by the three athlete-app concepts. Design previews in a simulated phone, not the iOS app. */

export type Dispatch = (a: FlowAction) => void;
export interface ScreenProps {
  st: FlowState;
  dispatch: Dispatch;
}

export const fmtCount = (n: number) => n.toLocaleString("en-US");
export const readings = (n: number) => `${fmtCount(n)} reading${n === 1 ? "" : "s"}`;

/** A full-width button: at least 56 px tall, the primary action of a phone screen. */
export function Btn(p: {
  kind?: "primary" | "secondary" | "quiet" | "danger";
  onClick: () => void;
  tip: string;
  children: ReactNode;
  testid?: string;
  big?: boolean;
  disabled?: boolean;
}) {
  const kind = p.kind ?? "primary";
  const style: CSSProperties =
    kind === "primary"
      ? { background: "var(--accent)", color: "var(--on-accent)" }
      : kind === "danger"
        ? { background: "var(--down)", color: "var(--page)" }
        : kind === "secondary"
          ? { border: "var(--border-w) solid var(--border)", color: "var(--text)", background: "var(--surface)" }
          : { color: "var(--text)", textDecoration: "underline", textUnderlineOffset: 3 };
  return (
    <button
      type="button"
      onClick={() => !p.disabled && p.onClick()}
      aria-disabled={p.disabled || undefined}
      data-tip={p.tip}
      data-testid={p.testid}
      className={`w-full ${p.big ? "min-h-16 text-lg" : "min-h-14 text-base"} px-4 rounded-[var(--radius-card)] font-semibold`}
      style={{ ...style, ...(p.disabled ? { opacity: 1, background: "var(--subtle)", color: "var(--text-2)", cursor: "not-allowed" } : null) }}
    >
      {p.children}
    </button>
  );
}

/**
 * The simulated phone: 390 × 844 points, the size of a current 6.1-inch iPhone. #187: each new step (`stepKey`)
 * opens at the top of the phone's screen, as a new iOS screen does, and, when focus was in the phone (or lost with
 * the button that was pressed), it moves to the new screen's heading without scrolling past it. Scrolling within a
 * step is left alone.
 */
export function Phone(p: { children: ReactNode; recording: boolean; label: string; lock?: boolean; stepKey?: string }) {
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const shownKey = useRef(p.stepKey);
  useLayoutEffect(() => {
    if (shownKey.current === p.stepKey) return;
    shownKey.current = p.stepKey;
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = 0;
    const active = document.activeElement;
    const focusWasHere = !active || active === document.body || root.current?.contains(active);
    const heading = el.querySelector<HTMLElement>("h1, h2");
    if (focusWasHere && heading) {
      if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
    }
  }, [p.stepKey]);
  return (
    <div
      ref={root}
      role="region"
      aria-label={p.label}
      className="relative shrink-0 w-[390px] max-w-full h-[844px] max-h-[calc(100dvh-24px)] rounded-[44px] overflow-hidden flex flex-col"
      style={{ border: "10px solid #05070a", background: "var(--page)", boxShadow: "0 0 0 1px var(--border)" }}
      data-testid="aa-phone"
    >
      <StatusBar recording={p.recording} lock={p.lock} />
      <div ref={scroller} className="flex-1 min-h-0 overflow-y-auto flex flex-col" data-testid="aa-scroll">{p.children}</div>
    </div>
  );
}

function StatusBar(p: { recording: boolean; lock?: boolean }) {
  return (
    <div className="h-11 shrink-0 flex items-center justify-between px-7 text-[15px] font-semibold num" aria-hidden="true" style={{ color: "var(--text)" }}>
      {p.recording && p.lock ? (
        <span className="rounded-full px-2 py-0.5" style={{ background: "#1d6ff2", color: "#fff" }}>➤ 4:02</span>
      ) : (
        <span>4:02{p.recording && <span style={{ color: "#3b82f6" }}> ➤</span>}</span>
      )}
      <span className="text-xs font-bold tracking-wider" style={{ color: "var(--text-2)" }}>SIMULATED</span>
    </div>
  );
}

/** The demo session's card text: organization, session, team. Synthetic. */
export function SessionFacts(p: { compact?: boolean }) {
  return (
    <dl className={`grid grid-cols-[auto_1fr] gap-x-3 ${p.compact ? "gap-y-0.5 text-sm" : "gap-y-1 text-[15px]"}`}>
      <dt className="muted">From</dt>
      <dd>{DEMO.organization}</dd>
      {DEMO.team && (
        <>
          <dt className="muted">Team</dt>
          <dd data-testid="aa-team">{DEMO.team}</dd>
        </>
      )}
      <dt className="muted">Session</dt>
      <dd>{DEMO.session}</dd>
      <dt className="muted">Server</dt>
      <dd className="num break-all">{DEMO.server}</dd>
    </dl>
  );
}

/** Before a session-code join is sent: what the coach receives, and that tracking starts only after Start (#198). */
export function JoinRequestNote(p: { className?: string }) {
  return (
    <p className={p.className ?? "text-sm"} data-testid="aa-join-request-note">
      {JOIN_REQUEST_TEXT.review}
    </p>
  );
}

export const ROSTER = [
  { id: "a11", label: DEMO.athlete, marker: DEMO.marker },
  { id: "a4", label: "Alex Kim", marker: "4" },
  { id: "a22", label: "Jordan Lee", marker: "22" },
] as const;

/** Session code: the person picks their own name; an invitation already names them. */
export function RosterPick(p: { value: string; onChange: (id: string) => void }) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-[15px] mb-1">Choose your name. Your coach will check it before you join.</legend>
      {ROSTER.map((r) => (
        <label
          key={r.id}
          className="flex items-center gap-3 min-h-14 px-4 rounded-[var(--radius-card)]"
          style={{ border: `${p.value === r.id ? "2px" : "var(--border-w)"} solid ${p.value === r.id ? "var(--accent)" : "var(--border)"}`, background: "var(--surface)" }}
          data-tip={`Choose ${r.label}: this phone will be recorded as theirs`}
        >
          <input type="radio" name="aa-roster" className="size-5" checked={p.value === r.id} onChange={() => p.onChange(r.id)} />
          <span className="flex-1">{r.label}</span>
          <span className="num muted">#{r.marker}</span>
          {p.value === r.id && <span aria-hidden="true">✓</span>}
        </label>
      ))}
    </fieldset>
  );
}

/** The server's disclosure, word for word (the version is sent back when joining). */
export function DisclosureText(p: { small?: boolean }) {
  return (
    <>
      <ul className={`list-disc pl-5 flex flex-col gap-2 ${p.small ? "text-sm" : "text-[15px]"}`} data-testid="aa-disclosure">
        {DEMO.disclosure.items.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
      <p className="text-xs num muted">Version {DEMO.disclosure.version} · from {DEMO.server}</p>
    </>
  );
}

export function SafetyNote() {
  return (
    <p className="text-[15px] rounded-[var(--radius-card)] px-3 py-2" style={{ background: "var(--warn-bg)", color: "var(--warn-fg)" }}>
      <span aria-hidden="true">! </span>Outdoor, non-contact training only. Do not carry a phone in tackling or contact drills.
    </p>
  );
}

/** A simulated camera: the preview cannot use a camera, so a button stands in for the code coming into view. */
export function ScanView(p: ScreenProps & { tall?: boolean }) {
  return (
    <div className="flex flex-col gap-3">
      <div
        className={`relative rounded-[var(--radius-card)] grid place-items-center ${p.tall ? "h-80" : "h-64"}`}
        style={{ background: "#0a0c0f", color: "#e5e7eb" }}
        aria-label="Simulated camera view"
        role="img"
      >
        <div className="size-40 relative" aria-hidden="true">
          {["top-0 left-0 border-t-4 border-l-4", "top-0 right-0 border-t-4 border-r-4", "bottom-0 left-0 border-b-4 border-l-4", "bottom-0 right-0 border-b-4 border-r-4"].map((c) => (
            <span key={c} className={`absolute size-8 ${c}`} style={{ borderColor: "#e5e7eb" }} />
          ))}
        </div>
        <span className="absolute bottom-2 text-xs font-bold tracking-wider">SIMULATED CAMERA</span>
      </div>
      <p className="text-[15px]">Point the camera at the QR code on your coach&apos;s screen. Kinetics only accepts codes from a school&apos;s Kinetics server.</p>
      <Btn onClick={() => p.dispatch({ t: "codeRead" })} tip="Preview: act as if the coach's QR code came into view (no camera is used)" testid="aa-simulate-scan">
        Simulate: QR code in view
      </Btn>
      <Btn kind="secondary" onClick={() => p.dispatch({ t: "type" })} tip="Type the code instead of scanning it">
        Type the code instead
      </Btn>
    </div>
  );
}

export function codeFor(st: FlowState) {
  return st.code === "session" ? DEMO.sessionCode : st.code === "wrong" ? "7KQM-4XPF" : DEMO.inviteCode;
}

/** Typing: the server address (remembered after the first join) and the code. */
export function CodeForm(p: ScreenProps) {
  const [server, setServer] = useState<string>(DEMO.server);
  const [code, setCode] = useState(codeFor(p.st));
  const ok = server.trim() !== "" && code.replace(/[\s-]/g, "").length >= 6;
  const field = "min-h-14 w-full px-4 rounded-[var(--radius-card)] text-lg num";
  const fieldStyle = { background: "var(--surface)", border: "var(--border-w) solid var(--border)", color: "var(--text)" };
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) p.dispatch({ t: "codeRead" });
      }}
    >
      <label className="flex flex-col gap-1 text-[15px] font-semibold">
        School&apos;s Kinetics server
        <input className={field} style={fieldStyle} value={server} onChange={(e) => setServer(e.target.value)} autoCapitalize="none" autoCorrect="off" inputMode="url" data-tip="The address of your school's Kinetics server, from your coach" />
      </label>
      <label className="flex flex-col gap-1 text-[15px] font-semibold">
        Code from your coach
        <input className={`${field} tracking-[0.2em] uppercase`} style={fieldStyle} value={code} onChange={(e) => setCode(e.target.value)} autoCapitalize="characters" autoCorrect="off" data-tip="The 6- or 8-character code your coach shows or reads out" data-testid="aa-code" />
      </label>
      <p className="text-sm muted">Letters and numbers only; no 0, O, 1, I or L.</p>
      <button
        type="submit"
        className="w-full min-h-14 px-4 rounded-[var(--radius-card)] font-semibold"
        style={ok ? { background: "var(--accent)", color: "var(--on-accent)" } : { background: "var(--subtle)", color: "var(--text-2)" }}
        aria-disabled={!ok || undefined}
        data-tip="Check the code: shows who and what it is for; nothing is shared yet"
        data-testid="aa-code-continue"
      >
        Continue
      </button>
    </form>
  );
}

export const CODE_PROBLEM: Record<"wrong" | "expired" | "used", { title: string; body: string }> = {
  wrong: { title: "That code was not found", body: "Check the letters with your coach, or scan their QR code." },
  expired: { title: "That code has expired", body: "Codes work for a short time. Ask your coach for a new one." },
  used: { title: "That invitation was already used", body: "Each invitation works on one phone, once. If that was not you, tell your coach now." },
};

/**
 * The iOS location prompt, simulated so the preview can show every answer. The words in quotes are the reason
 * the app would give (NSLocationWhenInUseUsageDescription); the rest is the system's.
 */
export function IosLocationPrompt(p: { onAnswer: (a: "precise" | "approximate" | "denied") => void }) {
  const [precise, setPrecise] = useState(true);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  const btn = "min-h-11 w-full text-[17px]";
  return (
    <div className="absolute inset-0 z-10 grid place-items-center px-8" style={{ background: "rgba(0,0,0,0.45)" }}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="aa-ios-title" aria-describedby="aa-ios-body" className="w-full rounded-2xl overflow-hidden text-center" style={{ background: "#f2f2f7", color: "#000" }} data-testid="aa-ios-prompt">
        <p className="text-[11px] font-bold tracking-wider pt-2" style={{ color: "#6b6b70" }}>SIMULATED iOS PROMPT</p>
        <div className="px-4 pt-2 pb-3 flex flex-col gap-1">
          <h3 id="aa-ios-title" className="font-semibold text-[17px]">Allow “Kinetics” to use your location?</h3>
          <p id="aa-ios-body" className="text-[13px]">
            Kinetics records where you move only while you are recording a training session your coach started.
          </p>
          <button type="button" className="min-h-11 mt-1 rounded-xl text-[15px] font-semibold" style={{ background: precise ? "#d1fae5" : "#e5e5ea", color: "#000" }} onClick={() => setPrecise(!precise)} aria-pressed={precise} data-tip="Precise location: on gives a position within metres; off gives only an area of kilometres">
            Precise: {precise ? "On" : "Off"}
          </button>
        </div>
        {[
          { label: "Allow Once", a: precise ? "precise" : "approximate", tip: "Allow for this use of the app only" },
          { label: "Allow While Using App", a: precise ? "precise" : "approximate", tip: "Allow while the app is in use (including a recording it started)" },
          { label: "Don’t Allow", a: "denied", tip: "Refuse location: the app cannot record" },
        ].map((b, i) => (
          <button
            key={b.label}
            ref={i === 0 ? first : undefined}
            type="button"
            className={btn}
            style={{ borderTop: "1px solid #c6c6c8", color: "#0a60d8" }}
            onClick={() => p.onAnswer(b.a as "precise" | "approximate" | "denied")}
            data-tip={`Simulated answer: ${b.tip}`}
          >
            {b.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** How location could not be used, and the way to fix it in Settings. */
export function PermissionProblem(p: ScreenProps & { stage: "approximate" | "denied" }) {
  return (
    <div className="flex flex-col gap-3" role="alert">
      <h2 className="text-xl font-bold">
        <span aria-hidden="true">! </span>
        {p.stage === "denied" ? "Location is off for Kinetics" : "Precise location is off"}
      </h2>
      <p className="text-[15px]">
        {p.stage === "denied"
          ? "Kinetics cannot record without your location. Nothing has been shared."
          : "An approximate location is only accurate to a few kilometres, so it cannot show movement on a field. Nothing has been shared."}
      </p>
      <ol className="list-decimal pl-5 text-[15px] flex flex-col gap-1">
        <li>Open Settings → Apps → Kinetics → Location.</li>
        {p.stage === "denied" && <li>Choose “While Using the App”.</li>}
        <li>Turn on “Precise Location”.</li>
      </ol>
      <Btn onClick={() => p.dispatch({ t: "fixedInSettings" })} tip="Preview: act as if you opened Settings and allowed precise location" testid="aa-fix-settings">
        Open Settings (simulated: allow)
      </Btn>
      <Btn kind="secondary" onClick={() => p.dispatch({ t: "decline" })} tip="Do not join: nothing is shared">
        Don&apos;t join
      </Btn>
    </div>
  );
}

/** Status lines while recording: each has a glyph and words; colour is never the only signal. */
export function StatusRows(p: { st: FlowState; dense?: boolean }) {
  const { st } = p;
  const rows: { k: string; glyph: string; v: string; tone: "ok" | "warn" | "muted" }[] = [
    st.gps ? { k: "Location", glyph: "✓", v: "Precise · about once a second", tone: "ok" } : { k: "Location", glyph: "!", v: "Searching for GPS · not recording", tone: "warn" },
    st.strap ? { k: "Heart rate", glyph: "✓", v: "Chest strap connected", tone: "ok" } : { k: "Heart rate", glyph: "–", v: "No strap · not measured", tone: "muted" },
    st.online ? { k: "Coach's server", glyph: "✓", v: "Reached", tone: "ok" } : { k: "Coach's server", glyph: "!", v: "Not reachable · keeping readings", tone: "warn" },
    { k: "Waiting to upload", glyph: st.queued ? "!" : "✓", v: st.queued ? readings(st.queued) : "Nothing", tone: st.queued ? "warn" : "ok" },
  ];
  const color = { ok: "var(--up)", warn: "var(--warn-fg)", muted: "var(--text-2)" };
  return (
    <dl className="flex flex-col" data-testid="aa-status">
      {rows.map((r) => (
        <div key={r.k} className={`flex items-center gap-3 ${p.dense ? "min-h-10" : "min-h-12"}`} style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
          <span aria-hidden="true" className="w-5 text-center font-bold" style={{ color: color[r.tone] }}>
            {r.glyph}
          </span>
          <dt className="flex-1 text-[15px]">{r.k}</dt>
          <dd className="text-[15px] text-right" style={{ color: r.tone === "warn" ? "var(--warn-fg)" : "var(--text)" }}>
            {r.v}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Upload progress after recording stopped. */
export function UploadBar(p: { st: FlowState }) {
  const { st } = p;
  const pct = st.recorded === 0 ? 100 : Math.round((st.sent / st.recorded) * 100);
  return (
    <div className="flex flex-col gap-2">
      <div
        role="progressbar"
        aria-label="Uploaded"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-valuetext={`${pct}% uploaded, ${readings(st.queued)} left`}
        className="h-4 rounded-full overflow-hidden"
        style={{ background: "var(--subtle)", border: "var(--border-w) solid var(--border)" }}
      >
        <div className="h-full" style={{ width: `${pct}%`, background: "var(--accent)" }} />
      </div>
      <p className="text-[15px] num" aria-live="polite">
        {pct}% uploaded · {readings(st.queued)} left
      </p>
      {!st.online && (
        <p className="text-[15px]" style={{ color: "var(--warn-fg)" }}>
          <span aria-hidden="true">! </span>No connection. The readings stay on this phone, which uploads them when it can, until {DEMO.credentialUntil}.
        </p>
      )}
    </div>
  );
}

/** What happened, once tracking is off. */
export function Summary(p: { st: FlowState }) {
  const { st } = p;
  const reason = p.st.step.s === "done" ? p.st.step.reason : "stoppedByPerson";
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-[15px]" data-testid="aa-summary">
      <dt>Recorded</dt>
      <dd className="num text-right">{clock(st.elapsed)}</dd>
      <dt>Uploaded</dt>
      <dd className="num text-right">{readings(st.sent)}</dd>
      {st.discarded > 0 && (
        <>
          <dt>Deleted without upload</dt>
          <dd className="num text-right">{readings(st.discarded)}</dd>
        </>
      )}
      <dt>Why it stopped</dt>
      <dd className="text-right">{STOP_TEXT[reason].title}</dd>
    </dl>
  );
}

/** A two-step confirmation sheet at the bottom of the phone. */
export function ConfirmSheet(p: { title: string; body: string; confirm: string; onConfirm: () => void; onCancel: () => void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  return (
    <div className="absolute inset-0 z-10 flex flex-col justify-end" style={{ background: "rgba(0,0,0,0.45)" }}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="aa-sheet-title" className="rounded-t-[28px] p-5 pb-8 flex flex-col gap-3" style={{ background: "var(--surface)", borderTop: "var(--border-w) solid var(--border)" }}>
        <h3 id="aa-sheet-title" className="text-xl font-bold">{p.title}</h3>
        <p className="text-[15px]">{p.body}</p>
        <button ref={first} type="button" className="min-h-14 rounded-[var(--radius-card)] font-semibold" style={{ border: "var(--border-w) solid var(--border)", color: "var(--text)" }} onClick={p.onCancel} data-tip="Keep recording">
          Keep recording
        </button>
        <Btn kind="danger" onClick={p.onConfirm} tip="Stop recording now; readings not yet uploaded are uploaded next" testid="aa-confirm-stop">
          {p.confirm}
        </Btn>
      </div>
    </div>
  );
}

/**
 * The Lock Screen with the app's Live Activity, simulated. The activity shows state, time and upload status only:
 * no location and no heart rate, because a Lock Screen can be read by anyone nearby.
 */
export function LockScreen(p: { children: ReactNode; onUnlock: () => void }) {
  return (
    <div className="flex-1 flex flex-col items-center gap-4 px-4 pb-8" style={{ background: "#0b1220", color: "#f3f4f6" }} data-testid="aa-lock">
      <p className="text-[11px] font-bold tracking-wider pt-2">SIMULATED LOCK SCREEN</p>
      <p className="text-sm">Tuesday 13 December</p>
      <p className="text-[84px] leading-none font-bold num">4:02</p>
      <div className="w-full mt-auto flex flex-col gap-3">
        <h2 className="sr-only">Lock Screen Live Activity</h2>
        {p.children}
        <button type="button" className="min-h-11 rounded-full text-[15px] font-semibold" style={{ background: "rgba(255,255,255,0.14)", color: "#f3f4f6" }} onClick={p.onUnlock} data-tip="Preview: unlock the phone and return to the app" data-testid="aa-unlock">
          Unlock (preview)
        </button>
      </div>
    </div>
  );
}
