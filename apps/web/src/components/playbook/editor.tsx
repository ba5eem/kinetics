"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { playTiming, positionsAt, type PlayDoc, type PlayTiming, type StoredPlay } from "@kinetics/playbook";
import { getJson } from "@/lib/api";
import { fmtPlayTime } from "@/lib/playbook-edit";
import { createPlay, savePlay } from "@/app/playbook/actions";
import { Segmented, THEMES, type Theme } from "../concepts/shared";

/* P06-M03: what the three playbook concepts share: loading and saving a play, undo, playback, header. */

export type PlaybookConceptId = "whiteboard" | "card" | "timeline";
export const PLAYBOOK_CONCEPTS: { id: PlaybookConceptId; letter: string; name: string; question: string }[] = [
  { id: "whiteboard", letter: "A", name: "Whiteboard", question: "Draw it the way you would on a whiteboard." },
  { id: "card", letter: "B", name: "Play card", question: "Build it from assignments, as a card the team can read." },
  { id: "timeline", letter: "C", name: "Timeline", question: "Plan when each player moves, not only where." },
];

export const playHref = (playId: string, concept: PlaybookConceptId, theme: Theme) => `/playbook/plays/${playId}/${concept}?theme=${theme}`;

export interface PlayEditor {
  stored: StoredPlay | null;
  doc: PlayDoc | null;
  loadError: string | null;
  dirty: boolean;
  saving: boolean;
  message: { tone: "ok" | "error"; text: string } | null;
  conflict: StoredPlay | null;
  change: (fn: (d: PlayDoc) => PlayDoc, merge?: string) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  save: () => Promise<void>;
  loadSaved: () => void;
  saveCopy: () => Promise<string | null>;
}

const MAX_UNDO = 100;

export function usePlayEditor(playId: string): PlayEditor {
  const [stored, setStored] = useState<StoredPlay | null>(null);
  const [doc, setDoc] = useState<PlayDoc | null>(null);
  const [past, setPast] = useState<PlayDoc[]>([]);
  const [future, setFuture] = useState<PlayDoc[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<PlayEditor["message"]>(null);
  const [conflict, setConflict] = useState<StoredPlay | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    getJson<StoredPlay>(`/v1/playbook/plays/${encodeURIComponent(playId)}`, ac.signal).then(
      (s) => {
        setStored(s);
        setDoc(s.document);
        setPast([]);
        setFuture([]);
      },
      (e) => !ac.signal.aborted && setLoadError(`The play could not be loaded (${String(e)}).`),
    );
    return () => ac.abort();
  }, [playId]);

  const dirty = !!doc && !!stored && JSON.stringify(doc) !== JSON.stringify(stored.document);

  // Leaving with unsaved changes asks first.
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  // The document is also kept in a ref so that a change is computed from the latest one, outside a state updater.
  const docRef = useRef<PlayDoc | null>(null);
  const mergeRef = useRef<string | null>(null);
  useEffect(() => {
    docRef.current = doc;
  }, [doc]);
  /** Apply a change. Changes with the same `merge` key in a row (one drag) are one undo step. */
  const change = useCallback((fn: (d: PlayDoc) => PlayDoc, merge?: string) => {
    const cur = docRef.current;
    if (!cur) return;
    const next = fn(cur);
    if (next === cur) return;
    if (!merge || merge !== mergeRef.current) setPast((p) => [...p.slice(-MAX_UNDO + 1), cur]);
    mergeRef.current = merge ?? null;
    setFuture([]);
    docRef.current = next;
    setDoc(next);
    setMessage(null);
  }, []);
  const undo = () => {
    if (!past.length || !doc) return;
    mergeRef.current = null;
    setFuture((f) => [doc, ...f]);
    setDoc(past[past.length - 1]!);
    setPast((p) => p.slice(0, -1));
  };
  const redo = () => {
    if (!future.length || !doc) return;
    mergeRef.current = null;
    setPast((p) => [...p, doc]);
    setDoc(future[0]!);
    setFuture((f) => f.slice(1));
  };

  const save = async () => {
    if (!doc || !stored || saving) return;
    setSaving(true);
    const r = await savePlay(stored.id, doc, stored.version);
    setSaving(false);
    if (r.ok) {
      setStored(r.data);
      setDoc(r.data.document);
      setConflict(null);
      setMessage({ tone: "ok", text: `Saved (version ${r.data.version}).` });
    } else {
      setConflict(r.conflict ?? null);
      setMessage({ tone: "error", text: r.error });
    }
  };
  const loadSaved = () => {
    if (!conflict) return;
    setStored(conflict);
    setDoc(conflict.document);
    setPast([]);
    setFuture([]);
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

  return { stored, doc, loadError, dirty, saving, message, conflict, change, undo, redo, canUndo: past.length > 0, canRedo: future.length > 0, save, loadSaved, saveCopy };
}

/** Keyboard shortcuts every concept has: Ctrl/⌘+S save, Ctrl/⌘+Z undo, Shift+Ctrl/⌘+Z or Ctrl+Y redo. */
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
  const [t, setTState] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const raf = useRef<number | null>(null);
  const last = useRef<number | null>(null);
  const tRef = useRef<number | null>(null);
  const setT = (v: number | null) => {
    tRef.current = v;
    setTState(v);
  };

  useEffect(() => {
    if (!playing) return;
    const step = (now: number) => {
      const prev = last.current ?? now;
      last.current = now;
      const cur = tRef.current ?? timing.startS;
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
    if (tRef.current === null || tRef.current >= timing.endS) setT(timing.startS);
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
        <input
          type="range"
          min={timing.startS}
          max={Math.max(timing.endS, timing.startS + 0.1)}
          step={0.1}
          value={pb.t ?? timing.startS}
          onChange={(e) => {
            pb.pause();
            pb.setT(Number(e.target.value));
          }}
          className="flex-1 min-h-11"
          disabled={none}
          aria-valuetext={pb.t === null ? "alignment" : `${fmtPlayTime(pb.t)} from the snap`}
          data-testid="playback-slider"
          data-tip="Moment: drag to see where everyone is at that moment (0 is the snap)"
        />
        <span className="num text-sm w-20 text-right" aria-live="off" data-testid="playback-time">
          {pb.t === null ? "alignment" : Math.abs(pb.t) < 0.05 ? "snap" : fmtPlayTime(pb.t)}
        </span>
      </label>
      {!compact && <Segmented label="Animation speed" options={RATES} value={String(pb.rate)} onChange={(v) => pb.setRate(Number(v))} />}
    </div>
  );
}

export function PlaybookHeader(p: {
  ed: PlayEditor;
  concept: PlaybookConceptId;
  theme: Theme;
  setTheme: (t: Theme) => void;
}) {
  const c = PLAYBOOK_CONCEPTS.find((x) => x.id === p.concept)!;
  const { ed } = p;
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-2.5 pb-2">
      <Link href="/" className="min-h-11 inline-flex items-center font-bold text-[17px] no-underline" style={{ color: "var(--text)" }} data-tip="Kinetics: go to the start page">
        Kinetics
      </Link>
      <Link
        href={ed.stored ? `/playbook/${ed.stored.collectionId}?theme=${p.theme}` : "/playbook"}
        className="min-h-11 inline-flex items-center text-[15px] no-underline"
        style={{ color: "var(--text-2)" }}
        data-tip="Playbook: back to the plays of this collection"
      >
        Playbook
      </Link>
      <h1 className="text-[17px] font-semibold" data-testid="play-title">
        {ed.doc?.name ?? "Loading play…"}
      </h1>
      <span className="text-xs font-bold tracking-wider rounded-full px-2.5 py-1" style={{ border: "var(--border-w) solid var(--border)" }} data-testid="concept-label">
        CONCEPT {c.letter} · {c.name.toUpperCase()} · PREVIEW
      </span>
      <span className="flex-1" />
      <SaveControls ed={ed} />
      <Segmented label="Theme" options={THEMES} value={p.theme} onChange={p.setTheme} />
    </header>
  );
}

export function SaveControls({ ed }: { ed: PlayEditor }) {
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
        {ed.saving ? "Saving…" : ed.dirty ? <span style={{ color: "var(--attn)" }}>● Unsaved changes</span> : ed.stored ? <span className="muted">✓ Saved</span> : null}
      </span>
      <button
        type="button"
        className="min-h-11 px-4 rounded-full text-sm font-semibold"
        style={ed.dirty ? { background: "var(--accent)", color: "var(--on-accent)" } : { border: "var(--border-w) solid var(--border)", color: "var(--text-2)" }}
        onClick={() => void ed.save()}
        aria-disabled={!ed.dirty || undefined}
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

/** Links between the three previews of the same play (footer; not part of any design). */
export function PlaybookConceptNav({ playId, concept, theme }: { playId: string; concept: PlaybookConceptId; theme: Theme }) {
  return (
    <nav aria-label="Playbook design previews" className="flex flex-wrap items-center gap-1 text-sm px-4 py-4">
      <span className="muted text-xs mr-1">Playbook design previews (same play, same saved data):</span>
      {PLAYBOOK_CONCEPTS.map((x) => (
        <Link
          key={x.id}
          href={playHref(playId, x.id, theme)}
          aria-current={x.id === concept ? "page" : undefined}
          data-tip={x.id === concept ? `${x.letter} ${x.name}: the preview you are viewing` : `${x.letter} ${x.name}: open this play in the ${x.name} preview (save first: unsaved changes stay here)`}
          className="min-h-11 inline-flex items-center px-3 rounded-full no-underline font-semibold"
          style={x.id === concept ? { background: "var(--accent)", color: "var(--on-accent)" } : { color: "var(--text)", border: "var(--border-w) solid var(--border)" }}
          data-testid={`concept-link-${x.id}`}
        >
          {x.letter} {x.name}
        </Link>
      ))}
    </nav>
  );
}

export const btn = (on = false) =>
  on
    ? { background: "var(--accent)", color: "var(--on-accent)", border: "var(--border-w) solid var(--accent)" }
    : { color: "var(--text)", border: "var(--border-w) solid var(--border)" };
