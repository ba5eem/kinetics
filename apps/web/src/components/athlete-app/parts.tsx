"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { DEMO, DEMO_ROSTER, JOIN_REQUEST_TEXT, STOP_TEXT, clock, normalizeServer, scenarioCode, typedCodeProblem, type FlowAction, type FlowState } from "@/lib/athlete-flow";

/* P08-M02: pieces shared by the three athlete-app concepts. Design previews in a simulated phone, not the iOS app. */

export type Dispatch = (a: FlowAction) => void;
export interface ScreenProps {
  st: FlowState;
  dispatch: Dispatch;
}

export const fmtCount = (n: number) => n.toLocaleString("en-US");

/**
 * #196: a font size for a line of digits that fits the phone's width. The phone's scroll area is a size container,
 * so `100cqw` is its inner width; `gutter` is the horizontal padding (and borders) between it and the text. The
 * width of the text is estimated per character (digits 0.66 em, separators 0.34 em, plus letter spacing), slightly
 * wider than the fonts used, so the text never runs past the edge.
 */
export function fitNum(text: string, maxPx: number, gutterPx: number, trackingEm = 0): string {
  const em = [...text].reduce((w, ch) => w + (/[0-9]/.test(ch) ? 0.66 : 0.34) + trackingEm, 0);
  return `min(${maxPx}px, calc((100cqw - ${gutterPx}px) / ${em.toFixed(2)}))`;
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * #197: a modal dialog inside the simulated phone. While it is open everything else on the page is inert (no
 * pointer, no keyboard, hidden from assistive technology), Tab and Shift+Tab cycle among the dialog's own controls,
 * `initial` gets focus, Escape calls `onEscape` (when given), and focus returns to what had it before (when that is
 * still on the page) once the dialog closes.
 */
export function useModal(dialog: RefObject<HTMLElement | null>, initial: RefObject<HTMLElement | null>, onEscape?: () => void) {
  const escape = useRef(onEscape);
  useEffect(() => {
    escape.current = onEscape;
  });
  useEffect(() => {
    const box = dialog.current;
    if (!box) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const made: Element[] = [];
    for (let el: Element = box; el.parentElement && el !== document.body; el = el.parentElement) {
      for (const sib of Array.from(el.parentElement.children)) {
        if (sib === el || sib.hasAttribute("inert") || sib.tagName === "SCRIPT" || sib.tagName === "STYLE") continue;
        sib.setAttribute("inert", "");
        made.push(sib);
      }
    }
    initial.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        escape.current?.();
        return;
      }
      if (e.key !== "Tab") return;
      const items = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const inside = box.contains(document.activeElement);
      if (e.shiftKey && (!inside || document.activeElement === first)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (!inside || document.activeElement === last)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      for (const el of made) el.removeAttribute("inert");
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [dialog, initial]);
}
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
      {/* A size container (#196): text sized with fitNum fits its width. */}
      <div ref={scroller} className="flex-1 min-h-0 overflow-y-auto flex flex-col [container-type:inline-size]" data-testid="aa-scroll">{p.children}</div>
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
    <dl className={`grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 [overflow-wrap:anywhere] ${p.compact ? "gap-y-0.5 text-sm" : "gap-y-1 text-[15px]"}`}>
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

export const ROSTER = DEMO_ROSTER;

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

/**
 * Typing: the server address (remembered after the first join) and the code. #192: the code must have the shape of
 * a Kinetics code, and the preview accepts only the chosen scenario's code and its one simulated server, so Continue
 * (button or Enter) never moves on with anything else. The address typed is never contacted.
 */
export function CodeForm(p: ScreenProps) {
  const [server, setServer] = useState<string>(DEMO.server);
  const [code, setCode] = useState(scenarioCode(p.st.code));
  const [tried, setTried] = useState(false);
  const problem = typedCodeProblem(p.st.code, code, server);
  const field = "min-h-14 w-full min-w-0 px-4 rounded-[var(--radius-card)] text-lg num";
  const fieldStyle = { background: "var(--surface)", border: "var(--border-w) solid var(--border)", color: "var(--text)" };
  const ok = problem === null;
  return (
    <form
      className="flex flex-col gap-3"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (ok) p.dispatch({ t: "codeRead", typed: { code, server } });
      }}
    >
      <label className="flex flex-col gap-1 text-[15px] font-semibold">
        School&apos;s Kinetics server (simulated)
        <input className={field} style={fieldStyle} value={server} onChange={(e) => setServer(e.target.value)} autoCapitalize="none" autoCorrect="off" inputMode="url" aria-invalid={tried && normalizeServer(server) !== DEMO.server ? true : undefined} data-tip="The address of your school's Kinetics server, from your coach (this preview has one simulated server and contacts none)" data-testid="aa-server" />
      </label>
      <label className="flex flex-col gap-1 text-[15px] font-semibold">
        Code from your coach
        <input className={`${field} tracking-[0.2em] uppercase`} style={fieldStyle} value={code} onChange={(e) => setCode(e.target.value)} autoCapitalize="characters" autoCorrect="off" aria-invalid={tried && !ok && normalizeServer(server) === DEMO.server ? true : undefined} aria-describedby="aa-code-rules" data-tip="The 6- or 8-character code your coach shows or reads out" data-testid="aa-code" />
      </label>
      <p id="aa-code-rules" className="text-sm muted">6 or 8 letters and numbers; no 0, O, 1, I or L.</p>
      {tried && problem && (
        <p role="alert" className="text-[15px]" style={{ color: "var(--warn-fg)" }} data-testid="aa-code-problem">
          <span aria-hidden="true">! </span>
          {problem}
        </p>
      )}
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
  const box = useRef<HTMLDivElement>(null);
  // #197: modal; like the system alert it stands for, it closes only with an explicit answer (Escape does nothing,
  // so dismissing it never grants or refuses location by itself).
  useModal(box, first);
  const btn = "min-h-11 w-full text-[17px]";
  return (
    <div className="absolute inset-0 z-10 grid place-items-center px-8" style={{ background: "rgba(0,0,0,0.45)" }}>
      <div ref={box} role="alertdialog" aria-modal="true" aria-labelledby="aa-ios-title" aria-describedby="aa-ios-body" className="w-full rounded-2xl overflow-hidden text-center" style={{ background: "#f2f2f7", color: "#000" }} data-testid="aa-ios-prompt">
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
          <span aria-hidden="true">! </span>No connection. The readings stay on this phone, which uploads them when it can, until the pass runs out at{" "}
          {DEMO.credentialUntil}. Anything still here then is deleted, not uploaded.
        </p>
      )}
    </div>
  );
}

/**
 * What happened, once tracking is off (#195, #191). Session time is not recording time: only seconds with a GPS
 * position are recorded (one reading each). Every reading recorded is accounted for once: uploaded, deleted on the
 * phone, or not sent before the pass ran out.
 */
export function Summary(p: { st: FlowState }) {
  const { st } = p;
  const reason = p.st.step.s === "done" ? p.st.step.reason : "stoppedByPerson";
  return (
    <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-[15px]" data-testid="aa-summary">
      <dt>Session time</dt>
      <dd className="num text-right" data-testid="aa-summary-elapsed">{clock(st.elapsed)}</dd>
      <dt>Recorded</dt>
      <dd className="num text-right" data-testid="aa-summary-recorded">
        {st.recorded === 0 ? "Nothing (no GPS position)" : `${readings(st.recorded)} · ${clock(st.recorded)} with GPS`}
      </dd>
      <dt>Uploaded</dt>
      <dd className="num text-right" data-testid="aa-summary-sent">{readings(st.sent)}</dd>
      {st.discarded > 0 && (
        <>
          <dt>Deleted without upload</dt>
          <dd className="num text-right" data-testid="aa-summary-deleted">{readings(st.discarded)}</dd>
        </>
      )}
      {(st.lapsed > 0 || st.passExpired) && (
        <>
          <dt>Not sent before the pass ran out (deleted)</dt>
          <dd className="num text-right" data-testid="aa-summary-lapsed">{readings(st.lapsed)}</dd>
        </>
      )}
      <dt>Why it stopped</dt>
      <dd className="text-right">{STOP_TEXT[reason].title}</dd>
      {st.passExpired && reason !== "credentialExpired" && (
        <>
          <dt>Uploading ended</dt>
          <dd className="text-right">The pass ran out</dd>
        </>
      )}
    </dl>
  );
}

/**
 * #193: a step that needs the school's server found no connection. Nothing was looked up or sent; the person can
 * try again once connected, or stop.
 */
export function NoConnection(p: ScreenProps & { op: "lookup" | "claim"; tries: number }) {
  return (
    <div className="flex flex-col gap-3" data-testid="aa-no-connection">
      <p role="alert" className="text-[17px]">
        <span aria-hidden="true">! </span>
        {p.op === "lookup"
          ? "This phone cannot reach the school's server, so the code was not checked. Nothing is shown and nothing was shared."
          : "This phone cannot reach the school's server, so the join was not sent. Nothing was shared."}
      </p>
      <p className="text-[15px]">Connect to Wi-Fi or mobile data, then try again.</p>
      {p.tries > 0 && (
        <p className="text-[15px] num" aria-live="polite" data-testid="aa-still-offline">
          Still no connection ({p.tries} {p.tries === 1 ? "try" : "tries"}).
        </p>
      )}
      <Btn onClick={() => p.dispatch({ t: "retry" })} tip="Try again: check the connection and ask the school's server again" testid="aa-retry">Try again</Btn>
      <Btn kind="secondary" onClick={() => p.dispatch({ t: "decline" })} tip="Do not join: nothing is shared">Don&apos;t join</Btn>
    </div>
  );
}

/** #193: while a session-code join waits, an offline phone cannot hear the coach's answer. */
export function WaitingConnection(p: { st: FlowState }) {
  if (p.st.online) return null;
  return (
    <p role="status" className="text-[15px] rounded-[var(--radius-card)] px-3 py-2" style={{ background: "var(--warn-bg)", color: "var(--warn-fg)" }} data-testid="aa-waiting-offline">
      <span aria-hidden="true">! </span>No connection. Your coach&apos;s answer reaches this phone when it is back online; you cannot start until then.
    </p>
  );
}

/**
 * #189: the Lock Screen once the session is over: no receipt, no name, nothing more than that tracking is off.
 * The receipt shows after Unlock.
 */
export function EndedActivity() {
  return (
    <div className="rounded-[22px] p-4 flex flex-col gap-1" style={{ background: "rgba(255,255,255,0.12)", color: "#f3f4f6" }} data-testid="aa-activity">
      <span className="text-[13px] font-semibold">KINETICS</span>
      <span className="text-[22px] font-bold" data-testid="aa-activity-ended">✓ Tracking is off</span>
      <span className="text-[15px]">Unlock to see what was recorded and uploaded.</span>
    </div>
  );
}

/** A two-step confirmation sheet at the bottom of the phone. */
export function ConfirmSheet(p: { title: string; body: string; confirm: string; onConfirm: () => void; onCancel: () => void }) {
  const first = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  // #197: modal; Escape is "Keep recording", and focus goes back to Stop when the sheet closes that way.
  useModal(box, first, p.onCancel);
  return (
    <div className="absolute inset-0 z-10 flex flex-col justify-end" style={{ background: "rgba(0,0,0,0.45)" }}>
      <div ref={box} role="alertdialog" aria-modal="true" aria-labelledby="aa-sheet-title" className="rounded-t-[28px] p-5 pb-8 flex flex-col gap-3" style={{ background: "var(--surface)", borderTop: "var(--border-w) solid var(--border)" }}>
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
