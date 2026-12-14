"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { playTiming, positionsAt, type PlayDoc, type PlayTiming, type StoredPlay } from "@kinetics/playbook";
import { getJson } from "@/lib/api";
import { clampTime, momentText, stepTime } from "@/lib/play-lanes";
import { endGroup, record, redo as redoStep, replacePresent, startHistory, undo as undoStep, type History } from "@/lib/play-history";
import { createPlay, savePlay } from "@/app/playbook/actions";
import { useCanEdit } from "@/components/account/CoachOnly";
import { useAccount } from "@/components/account/AccountProvider";
import { Segmented, THEMES, type Theme } from "../concepts/shared";

/* P06-M03: the play editor's parts: loading and saving a play, undo, playback, header. */

export type PlayView = "field" | "card";
export const PLAY_VIEWS: { id: PlayView; label: string; tip: string }[] = [
  { id: "field", label: "Field", tip: "Field: draw the play on the field; the lanes under it show who moves when" },
  { id: "card", label: "Card", tip: "Card: every player's alignment and assignment as a table, and a play card to print" },
];

export const playHref = (playId: string, view: PlayView = "field", theme?: Theme) => {
  const q = new URLSearchParams();
  if (view !== "field") q.set("view", view);
  if (theme) q.set("theme", theme);
  const qs = q.toString();
  return `/playbook/plays/${playId}${qs ? `?${qs}` : ""}`;
};

/*
 * #49: number inputs keep what is typed until they lose focus. Every Save (button or keyboard) first
 * commits those typed values into the document, so what is saved is what is shown. A value that is not a
 * number stays visible and stops the save with a message, never a "Saved" for a value that was not kept.
 */
const pendingInputs = new Set<() => string | null>();
const pendingListeners = new Set<() => void>();
const notifyPending = () => pendingListeners.forEach((l) => l());
/** Registers a typed, not yet committed input; returns the unregister function. */
export function registerPendingInput(commit: () => string | null): () => void {
  pendingInputs.add(commit);
  notifyPending();
  return () => {
    pendingInputs.delete(commit);
    notifyPending();
  };
}
/** Commits every typed value; the first problem (a value that is not a number), or null when all were kept. */
export function commitPendingInputs(): string | null {
  let problem: string | null = null;
  for (const c of [...pendingInputs]) problem ??= c();
  return problem;
}
/** How many inputs hold typed values not yet in the document. */
export function usePendingInputs(): number {
  return useSyncExternalStore(
    (l) => {
      pendingListeners.add(l);
      return () => pendingListeners.delete(l);
    },
    () => pendingInputs.size,
    () => 0,
  );
}

/** #50: an unsaved play kept for this browser tab, with the stored version it was based on. */
interface Draft {
  base: StoredPlay;
  doc: PlayDoc;
}
const draftKey = (playId: string) => `kinetics.play-draft.${playId}`;
function readDraft(playId: string): Draft | null {
  try {
    const raw = sessionStorage.getItem(draftKey(playId));
    const d = raw ? (JSON.parse(raw) as Draft) : null;
    return d && d.base?.id === playId && d.doc ? d : null;
  } catch {
    return null;
  }
}
function writeDraft(playId: string, d: Draft | null) {
  try {
    if (d) sessionStorage.setItem(draftKey(playId), JSON.stringify(d));
    else sessionStorage.removeItem(draftKey(playId));
  } catch {
    // Storage unavailable (private mode, quota): the in-page draft and the leave prompt still protect it.
  }
}
const same = (a: PlayDoc | null, b: PlayDoc | null) => JSON.stringify(a) === JSON.stringify(b);

export interface PlayEditor {
  stored: StoredPlay | null;
  doc: PlayDoc | null;
  loadError: string | null;
  dirty: boolean;
  saving: boolean;
  message: { tone: "ok" | "error"; text: string; restored?: boolean } | null;
  conflict: StoredPlay | null;
  change: (fn: (d: PlayDoc) => PlayDoc, merge?: string) => void;
  /** End the current edit gesture (a field lost focus, a drag ended): the next change is a new undo step (#62). */
  endGroup: () => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  save: () => Promise<void>;
  loadSaved: () => void;
  saveCopy: () => Promise<string | null>;
  /** Drop the unsaved changes and show the saved play again (#50); `reload` fetches the latest saved version. */
  discard: (reload?: boolean) => void;
}

export function usePlayEditor(playId: string): PlayEditor {
  const [stored, setStored] = useState<StoredPlay | null>(null);
  const [hist, setHist] = useState<History<PlayDoc> | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<PlayEditor["message"]>(null);
  const [conflict, setConflict] = useState<StoredPlay | null>(null);
  const doc = hist?.present ?? null;

  // The history (with the document) and the stored play are also kept in refs, so a change or a save works
  // from the latest ones, before React renders.
  const histRef = useRef<History<PlayDoc> | null>(null);
  const storedRef = useRef<StoredPlay | null>(null);
  const savingRef = useRef(false);
  const commit = useCallback((h: History<PlayDoc>) => {
    histRef.current = h;
    setHist(h);
  }, []);
  const docNow = useCallback(() => histRef.current?.present ?? null, []);
  /** Show a play: a new document with no undo history (and no open edit gesture: #62). */
  const show = useCallback(
    (s: StoredPlay, d: PlayDoc) => {
      storedRef.current = s;
      setStored(s);
      commit(startHistory(d));
    },
    [commit],
  );

  useEffect(() => {
    const ac = new AbortController();
    getJson<StoredPlay>(`/v1/playbook/plays/${encodeURIComponent(playId)}`, ac.signal).then(
      (s) => {
        // #50: a page left with unsaved changes is kept hidden and shown again on Back; its draft, selection
        // and undo history stay as they were (a save still checks the version it was based on).
        const base = storedRef.current;
        if (base?.id === s.id && docNow() && !same(docNow(), base.document)) return;
        // A draft kept for this tab (the page itself was not kept): restore it on the version it was based on,
        // so a save over a newer version is refused as a conflict, never silently overwriting it.
        const draft = readDraft(playId);
        if (draft && !same(draft.doc, draft.base.document)) {
          show(draft.base, draft.doc);
          setMessage({ tone: "ok", text: "Your unsaved changes to this play from earlier in this tab are restored. Save them, or discard them to see the saved play.", restored: true });
          return;
        }
        show(s, s.document);
      },
      (e) => !ac.signal.aborted && setLoadError(`The play could not be loaded (${String(e)}).`),
    );
    return () => ac.abort();
  }, [playId, show, docNow]);

  const dirty = !!doc && !!stored && !same(doc, stored.document);

  // #50: keep the unsaved draft for this tab, so leaving the editor by any route can come back to it.
  useEffect(() => {
    if (!stored || !doc) return;
    writeDraft(playId, dirty ? { base: stored, doc } : null);
  }, [playId, stored, doc, dirty]);

  // Leaving with unsaved changes asks first.
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  useEffect(() => {
    storedRef.current = stored;
  }, [stored]);
  /** Apply a change. Changes with the same `merge` key in a row (one drag, one typing) are one undo step. */
  const change = useCallback((fn: (d: PlayDoc) => PlayDoc, merge?: string) => {
    const h = histRef.current;
    if (!h) return;
    const next = fn(h.present);
    if (next === h.present) return;
    commit(record(h, next, merge));
    setMessage(null);
  }, [commit]);
  const endEdit = useCallback(() => {
    const h = histRef.current;
    if (h && h.group !== null) commit(endGroup(h));
  }, [commit]);
  const undo = () => {
    const h = histRef.current;
    if (h) commit(undoStep(h));
  };
  const redo = () => {
    const h = histRef.current;
    if (h) commit(redoStep(h));
  };

  const save = async () => {
    if (savingRef.current) return;
    // #49: typed values not yet committed (focus still in a number field) go into the document first.
    const problem = commitPendingInputs();
    if (problem) {
      setMessage({ tone: "error", text: `Not saved. ${problem}` });
      return;
    }
    // The document as it is now (a commit just above changes the ref at once, before React renders).
    const h0 = histRef.current;
    const submitted = h0?.present ?? null;
    const base = storedRef.current;
    if (!h0 || !submitted || !base) return;
    // Audit #63: after committing pending inputs, skip saving if nothing actually changed.
    if (same(submitted, base.document)) return;
    savingRef.current = true;
    setSaving(true);
    // Edits from here on are a new undo step, apart from what is being saved (#48, #62).
    commit(endGroup(h0));
    let r: Awaited<ReturnType<typeof savePlay>>;
    try {
      r = await savePlay(base.id, submitted, base.version);
    } catch {
      r = { ok: false, error: "No answer from the server, so it is not known whether the play was saved. Your changes are still here: save again." };
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
    if (r.ok) {
      storedRef.current = r.data;
      setStored(r.data);
      setConflict(null);
      // #48: edits made while the save was in flight are newer than the response: keep them (and their undo
      // history), unsaved. Only a document still as submitted takes the saved (normalized) form; the steps
      // before it stay, so undo after the next edit returns to exactly what was saved (#62).
      const h = histRef.current!;
      if (same(h.present, submitted)) {
        commit(replacePresent(h, r.data.document));
        setMessage({ tone: "ok", text: `Saved (version ${r.data.version}).` });
      } else {
        setMessage({ tone: "ok", text: `Saved version ${r.data.version}. Changes you made while it was saving are not saved yet.` });
      }
    } else {
      setConflict(r.conflict ?? null);
      setMessage({ tone: "error", text: r.error });
    }
  };
  const loadSaved = () => {
    if (!conflict) return;
    show(conflict, conflict.document);
    setConflict(null);
    setMessage({ tone: "ok", text: `Loaded the saved version ${conflict.version}.` });
  };
  const saveCopy = async () => {
    if (!doc || !stored) return null;
    const r = await createPlay(stored.collectionId, { ...doc, name: `${doc.name} (copy)`.slice(0, 60) });
    if (!r.ok) {
      setMessage({ tone: "error", text: r.error });
      return null;
    }
    return r.data.id;
  };

  const discard = (reload = false) => {
    const base = storedRef.current;
    if (!base) return;
    writeDraft(playId, null);
    show(base, base.document);
    setConflict(null);
    setMessage(null);
    if (reload)
      getJson<StoredPlay>(`/v1/playbook/plays/${encodeURIComponent(playId)}`).then(
        (s) => same(docNow(), storedRef.current?.document ?? null) && show(s, s.document),
        () => setMessage({ tone: "error", text: "The saved play could not be loaded again; showing the version your changes were based on." }),
      );
  };

  return { stored, doc, loadError, dirty, saving, message, conflict, change, endGroup: endEdit, undo, redo, canUndo: (hist?.past.length ?? 0) > 0, canRedo: (hist?.future.length ?? 0) > 0, save, loadSaved, saveCopy, discard };
}

/** Keyboard shortcuts of the editor: Ctrl/⌘+S save, Ctrl/⌘+Z undo, Shift+Ctrl/⌘+Z or Ctrl+Y redo. */
export function useEditorKeys(ed: PlayEditor) {
  const ref = useRef(ed);
  useEffect(() => {
    ref.current = ed;
  });
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      const inField = (e.target as HTMLElement | null)?.closest?.("input, textarea, select");
      if (k === "s") {
        e.preventDefault();
        void ref.current.save();
      } else if (!inField && k === "z") {
        e.preventDefault();
        if (e.shiftKey) ref.current.redo();
        else ref.current.undo();
      } else if (!inField && k === "y") {
        e.preventDefault();
        ref.current.redo();
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
}

export interface Playback {
  timing: PlayTiming;
  /** null: not animating (players at their alignment). */
  t: number | null;
  playing: boolean;
  rate: number;
  setT: (t: number | null) => void;
  play: () => void;
  pause: () => void;
  setRate: (r: number) => void;
  positions: ReturnType<typeof positionsAt> | null;
}

export function usePlayback(doc: PlayDoc | null): Playback {
  const timing = useMemo(() => (doc ? playTiming(doc) : { actions: [], startS: 0, endS: 0 }), [doc]);
  const [rawT, setTState] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const raf = useRef<number | null>(null);
  const last = useRef<number | null>(null);
  const tRef = useRef<number | null>(null);
  // #54: one clock. The time is always inside the play as it is now: an edit that shortens the play (or an
  // undo) brings it to the new end; a play where nothing moves shows the alignment.
  const t = clampTime(rawT, timing);
  const span = timing.endS - timing.startS;
  if (playing && span <= 0) setPlaying(false);
  const setT = (v: number | null) => {
    const c = clampTime(v, timing);
    tRef.current = c;
    setTState(c);
  };

  useEffect(() => {
    if (!playing) return;
    const step = (now: number) => {
      const prev = last.current ?? now;
      last.current = now;
      const cur = clampTime(tRef.current, timing) ?? timing.startS;
      const next = cur + ((now - prev) / 1000) * rate;
      if (next >= timing.endS) {
        tRef.current = timing.endS;
        setTState(timing.endS);
        setPlaying(false);
        return;
      }
      tRef.current = next;
      setTState(next);
      raf.current = requestAnimationFrame(step);
    };
    last.current = null;
    raf.current = requestAnimationFrame(step);
    return () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
    };
  }, [playing, rate, timing]);

  const play = () => {
    if (span <= 0) return;
    if (t === null || t >= timing.endS) setT(timing.startS);
    setPlaying(true);
  };
  const pause = () => setPlaying(false);
  const positions = doc && t !== null ? positionsAt(doc, timing, t) : null;
  return { timing, t, playing, rate, setT, play, pause, setRate, positions };
}

const RATES = [
  { id: "0.5", label: "½×", tip: "Half speed" },
  { id: "1", label: "1×", tip: "Planned speed" },
  { id: "2", label: "2×", tip: "Twice the planned speed" },
];

export function PlaybackBar({ pb, compact }: { pb: Playback; compact?: boolean }) {
  const { timing } = pb;
  const span = timing.endS - timing.startS;
  const none = span <= 0;
  const shown = momentText(pb.t, timing);
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="playback">
      <button
        type="button"
        className="min-h-11 min-w-11 px-4 rounded-full font-semibold"
        style={{ background: "var(--accent)", color: "var(--on-accent)" }}
        onClick={() => (pb.playing ? pb.pause() : pb.play())}
        disabled={none}
        aria-disabled={none || undefined}
        data-testid="play-button"
        data-tip={none ? "Play: nothing moves yet. Give a player a route, block or motion first" : pb.playing ? "Pause the animation" : "Play: animate the planned movement from the first motion to the end"}
      >
        {pb.playing ? "Pause" : "▶ Play"}
      </button>
      <button
        type="button"
        className="min-h-11 px-3 rounded-full text-sm font-semibold"
        style={{ border: "var(--border-w) solid var(--border)", color: "var(--text)" }}
        onClick={() => {
          pb.pause();
          pb.setT(null);
        }}
        data-testid="playback-reset"
        data-tip="Alignment: stop and show everyone where they line up"
      >
        Alignment
      </button>
      <label className="flex items-center gap-2 text-sm flex-1 min-w-[180px]">
        <span className="sr-only">Moment of the play</span>
        {/* #54: the slider spans exactly the play (first motion to end); keys step on a 0.1 s grid that includes the snap. */}
        <input
          type="range"
          min={none ? 0 : timing.startS}
          max={none ? 1 : timing.endS}
          step="any"
          value={pb.t ?? (none ? 0 : timing.startS)}
          onChange={(e) => {
            pb.pause();
            pb.setT(Number(e.target.value));
          }}
          onKeyDown={(e) => {
            const next = stepTime(pb.t, e.key, timing);
            if (next === pb.t && !["Home", "End", "PageUp", "PageDown", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
            e.preventDefault();
            pb.pause();
            pb.setT(next);
          }}
          className="flex-1 min-h-11"
          disabled={none}
          aria-valuetext={pb.t === null ? "alignment" : `${shown}${shown.startsWith("snap") ? "" : " from the snap"}`}
          data-testid="playback-slider"
          data-t={pb.t === null ? "" : String(pb.t)}
          data-tip="Moment: drag, or use the arrow keys (0.1 s; Page Up and Down 1 s; Home and End the first and last moment), to see where everyone is at that moment (0 is the snap)"
        />
        <span className="num text-sm min-w-20 text-right" aria-live="off" data-testid="playback-time">
          {shown}
        </span>
      </label>
      {!compact && <Segmented label="Animation speed" options={RATES} value={String(pb.rate)} onChange={(v) => pb.setRate(Number(v))} />}
    </div>
  );
}

export function PlaybookHeader(p: { ed: PlayEditor; view: PlayView; setView: (v: PlayView) => void; theme: Theme; setTheme: (t: Theme) => void }) {
  const { ed } = p;
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-2.5 pb-2">
      <LeaveLink ed={ed} href="/" className="min-h-11 inline-flex items-center font-bold text-[17px] no-underline" style={{ color: "var(--text)" }} tip="Kinetics: go to the start page">
        Kinetics
      </LeaveLink>
      <LeaveLink
        ed={ed}
        href={ed.stored ? `/playbook/${ed.stored.collectionId}?theme=${p.theme}` : "/playbook"}
        className="min-h-11 inline-flex items-center text-[15px] no-underline"
        style={{ color: "var(--text-2)" }}
        tip="Playbook: back to the plays of this collection"
      >
        Playbook
      </LeaveLink>
      <h1 className="text-[17px] font-semibold" data-testid="play-title">
        {ed.doc?.name ?? "Loading play…"}
      </h1>
      <Segmented label="View" options={PLAY_VIEWS} value={p.view} onChange={p.setView} />
      <span className="flex-1" />
      <SaveControls ed={ed} />
      <Segmented label="Theme" options={THEMES} value={p.theme} onChange={p.setTheme} />
    </header>
  );
}

/** The text of the leave prompt (#50); OK leaves and discards, Cancel stays with everything as it was. */
export const LEAVE_PROMPT = "This play has unsaved changes. Leave and discard them?\n\nChoose Cancel to stay on the play and save it first.";

/**
 * A link out of the editor (#50). With unsaved changes (or a typed value not yet kept) it asks first:
 * Cancel keeps the play, selection and undo history as they are; OK discards the changes and leaves.
 */
function LeaveLink(p: { ed: PlayEditor; href: string; className: string; style: CSSProperties; tip: string; children: ReactNode }) {
  const pending = usePendingInputs();
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!p.ed.dirty && pending === 0) return;
    if (!window.confirm(LEAVE_PROMPT)) {
      e.preventDefault();
      return;
    }
    p.ed.discard();
  };
  return (
    <Link href={p.href} className={p.className} style={p.style} data-tip={p.tip} onClick={onClick}>
      {p.children}
    </Link>
  );
}

export function SaveControls({ ed }: { ed: PlayEditor }) {
  const canEdit = useCanEdit();
  // #49: a typed value not yet in the document is an unsaved change too.
  const pending = usePendingInputs();
  // While the account is still loading the role is unknown: say nothing rather than "view only" to a coach
  // (as CoachOnly does). The notice flashed on every load and sat next to the real controls in CI.
  const { status } = useAccount();
  if (status === "loading") return null;
  if (!canEdit) {
    return (
      <span className="text-sm muted" data-testid="save-state">
        ⓘ View only: your role cannot save plays. Changes you try here are not kept.
      </span>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        className="min-h-11 px-3 rounded-full text-sm font-semibold"
        style={{ border: "var(--border-w) solid var(--border)", color: ed.canUndo ? "var(--text)" : "var(--text-2)" }}
        onClick={ed.undo}
        aria-disabled={!ed.canUndo || undefined}
        data-testid="undo"
        data-tip="Undo the last change (Ctrl+Z or ⌘Z)"
      >
        Undo
      </button>
      <button
        type="button"
        className="min-h-11 px-3 rounded-full text-sm font-semibold"
        style={{ border: "var(--border-w) solid var(--border)", color: ed.canRedo ? "var(--text)" : "var(--text-2)" }}
        onClick={ed.redo}
        aria-disabled={!ed.canRedo || undefined}
        data-testid="redo"
        data-tip="Redo the change you undid (Shift+Ctrl+Z or ⇧⌘Z)"
      >
        Redo
      </button>
      <span className="text-sm" aria-live="polite" data-testid="save-state">
        {ed.saving ? "Saving…" : ed.dirty || pending > 0 ? <span style={{ color: "var(--attn)" }}>● Unsaved changes</span> : ed.stored ? <span className="muted">✓ Saved</span> : null}
      </span>
      <button
        type="button"
        className="min-h-11 px-4 rounded-full text-sm font-semibold"
        style={ed.dirty || pending > 0 ? { background: "var(--accent)", color: "var(--on-accent)" } : { border: "var(--border-w) solid var(--border)", color: "var(--text-2)" }}
        onClick={() => void ed.save()}
        aria-disabled={(!ed.dirty && pending === 0) || undefined}
        data-testid="save"
        data-tip="Save the play (Ctrl+S or ⌘S)"
      >
        Save
      </button>
    </span>
  );
}

export function EditorMessage({ ed, onCopy }: { ed: PlayEditor; onCopy: (id: string) => void }) {
  if (!ed.message) return null;
  return (
    <div
      role={ed.message.tone === "error" ? "alert" : "status"}
      className="mx-4 mb-2 px-3 py-2 rounded-lg text-sm flex flex-wrap items-center gap-2"
      style={ed.message.tone === "error" ? { background: "var(--warn-bg)", color: "var(--warn-fg)" } : { background: "var(--subtle)" }}
      data-testid="editor-message"
    >
      <span>{ed.message.tone === "error" ? "⚠ " : "✓ "}{ed.message.text}</span>
      {ed.message.restored && ed.dirty && (
        <button type="button" className="min-h-11 px-3 rounded-full font-semibold" style={{ border: "var(--border-w) solid currentColor" }} onClick={() => ed.discard(true)} data-testid="discard-draft" data-tip="Discard: drop these unsaved changes and show the saved play">
          Discard them
        </button>
      )}
      {ed.conflict && (
        <>
          <button type="button" className="min-h-11 px-3 rounded-full font-semibold" style={{ border: "var(--border-w) solid currentColor" }} onClick={ed.loadSaved} data-tip="Load the saved version: your unsaved changes are dropped">
            Load the saved version
          </button>
          <button
            type="button"
            className="min-h-11 px-3 rounded-full font-semibold"
            style={{ border: "var(--border-w) solid currentColor" }}
            onClick={async () => {
              const id = await ed.saveCopy();
              if (id) onCopy(id);
            }}
            data-tip="Save mine as a copy: a new play in the same collection, the saved one stays as it is"
          >
            Save mine as a copy
          </button>
        </>
      )}
    </div>
  );
}

export const btn = (on = false) =>
  on
    ? { background: "var(--accent)", color: "var(--on-accent)", border: "var(--border-w) solid var(--accent)" }
    : { color: "var(--text)", border: "var(--border-w) solid var(--border)" };
